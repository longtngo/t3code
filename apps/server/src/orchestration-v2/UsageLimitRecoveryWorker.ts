import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type { OrchestrationV2DomainEvent, ThreadId } from "@t3tools/contracts";
import * as DueHint from "../scheduling/DueHint.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import { CreditSpendGuard } from "../provider/Services/CreditSpendGuard.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import { routineSpan } from "@t3tools/shared/observability";
import { limitRecoveryCommand } from "./usageLimitRecovery.ts";

/** Sweeps in a row a resume waits out an unknown fresh read before it is sent anyway. */
export const MAX_INCONCLUSIVE_SKIPS = 3;

// Events that can make a thread a candidate or change its command; streaming items cannot.
const affectsLimitRecovery = (event: OrchestrationV2DomainEvent) =>
  event.type.startsWith("thread.") ||
  event.type === "run.created" ||
  event.type === "run.updated" ||
  event.type === "runtime-request.updated" ||
  event.type.startsWith("provider-session.") ||
  (event.type === "turn-item.updated" && event.payload.type === "error");

export const makeSweep = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const creditSpendGuard = yield* CreditSpendGuard;
  // Credit guard refusing: skip rather than send a turn the start gate would fail as a
  // non-limit error (ending recovery); the next 5 s sweep retries. Blocked threads check only
  // published usage; when it allows, the full gate runs once more before the send. An
  // inconclusive fresh read waits up to MAX_INCONCLUSIVE_SKIPS sweeps, then fails open.
  const refusedThreads = new Set<ThreadId>();
  const inconclusiveSkips = new Map<ThreadId, number>();
  const resumeRefused = Effect.fn("UsageLimitRecoveryWorker.resumeRefused")(function* (
    threadId: ThreadId,
  ) {
    const shell = yield* threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
    if (shell === null) return false;
    const cached = yield* creditSpendGuard.cachedRefusalFor(shell.providerInstanceId);
    const check =
      cached === null
        ? yield* creditSpendGuard.resumeCheck(shell.providerInstanceId)
        : { refusal: cached, inconclusive: false };
    if (check.refusal === null && check.inconclusive) {
      const skips = (inconclusiveSkips.get(threadId) ?? 0) + 1;
      if (skips <= MAX_INCONCLUSIVE_SKIPS) {
        inconclusiveSkips.set(threadId, skips);
        yield* Effect.logInfo("orchestration-v2.limit-recovery.credit-unverified", {
          threadId,
          skips,
        });
        return true;
      }
    }
    inconclusiveSkips.delete(threadId);
    if (check.refusal === null) {
      refusedThreads.delete(threadId);
      return false;
    }
    // Once per blocked spell, not every sweep.
    if (!refusedThreads.has(threadId)) {
      refusedThreads.add(threadId);
      yield* Effect.logInfo("orchestration-v2.limit-recovery.credit-refused", {
        threadId,
        reason: check.refusal,
      });
    }
    return true;
  });
  const due = DueHint.make();
  yield* forkParked(
    Stream.runForEach(orchestrator.streamReactorEvents("withTurnItems"), (event) =>
      affectsLimitRecovery(event) ? due.invalidate : Effect.void,
    ),
  );
  yield* forkParked(Stream.runForEach(settings.streamChanges, () => due.invalidate));
  return Effect.fn("UsageLimitRecoveryWorker.sweep", { attributes: routineSpan })(function* () {
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    if (yield* due.isIdle(nowMs)) return;
    const readVersion = yield* due.version;
    const preferences = yield* settings.getSettings;
    const candidates = yield* projections.getLimitRecoveryCandidates({
      now,
      autoResume: preferences.autoResumeLimitedThreads,
      snooze: preferences.snoozeLimitedThreads,
    });
    let acted = false;
    for (const threadId of refusedThreads) {
      if (!candidates.some((thread) => thread.id === threadId)) refusedThreads.delete(threadId);
    }
    for (const threadId of inconclusiveSkips.keys()) {
      if (!candidates.some((thread) => thread.id === threadId)) inconclusiveSkips.delete(threadId);
    }
    for (const thread of candidates) {
      const command = limitRecoveryCommand(
        thread,
        preferences.autoResumeLimitedThreads,
        nowMs,
        preferences.snoozeLimitedThreads,
      );
      if (command === null) continue;
      // FORK: a credit-guard skip counts as acting, so the next tick retries it.
      acted = true;
      if (command.type === "message.dispatch" && (yield* resumeRefused(thread.id))) continue;
      yield* Effect.gen(function* () {
        if (command.type === "thread.metadata.update" && command.limitRecovery != null) {
          yield* orchestrator.autoArmLimitRecovery({
            commandId: command.commandId,
            threadId: command.threadId,
            limitRecovery: command.limitRecovery,
          });
        } else {
          yield* threads.dispatch(command);
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.limit-recovery.dispatch-failed", {
            threadId: thread.id,
            cause,
          }),
        ),
      );
    }
    // A sweep that acted, or failed to, re-checks on the next tick.
    if (acted) return;
    const wakeAt = yield* projections.getLimitRecoveryWakeAt(now);
    yield* due.record(readVersion, wakeAt ?? Infinity, nowMs);
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sweep = yield* makeSweep;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("usage-limit-recovery", sweep());
  }),
);
