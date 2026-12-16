import { deriveRevertTurnCountByUserMessageId } from "../session-logic";
import { findRevertCheckpoint } from "@t3tools/client-runtime/state/thread-checkpoints";
import { rewindFileRestore } from "@t3tools/client-runtime/state/thread-repositories";
import { rewindToMessage } from "./chat/chatViewSend";
import * as session from "../state/session";
import {
  environmentContextRecord,
  environmentContextReference,
  reviewCommentContextRecord,
  terminalContextRecord,
  threadContextReference,
} from "../lib/composerContextRecords";
import { threadContextRecord } from "@t3tools/shared/composerContextReferences";
import {
  planComposerTurn,
  deriveAvailableRevertTurnCounts,
  deriveThreadPendingBackgroundTasks,
  hasThreadStartCheckpoint,
  snapshotComposerSend,
  resolveProactiveSubagentsOfferRevision,
} from "./ChatView.logic";
import {
  deriveProactiveSubagentsKey,
  reconcileProjectedSubagent,
} from "./chat/threadSubagentsPanel.logic";
import { NodeId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { resolveThreadErrorBanner } from "./ChatView.logic";
import { ProviderDriverKind, type ServerProvider } from "@t3tools/contracts";
import { deriveProviderInstanceEntries } from "../providerInstances";
import { ensureInlineContextReferences } from "../lib/composerContextReferences";
import {
  CheckpointId,
  CheckpointScopeId,
  ContextHandoffId,
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ThreadId,
  RunId,
  TurnItemId,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { AsyncResult, Atom } from "effect/reactivity";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentThreadDetails } from "../state/threads";

import type { Thread } from "../types";
import { useComposerDraftStore } from "../composerDraftStore";
import { makeThreadFixture, makeThreadProjectionFixture } from "../test-fixtures";
import {
  getAntigravitySendBlockReason,
  resolveComposerProviderSelection,
  peekRememberedThreadTimeline,
  rememberReadyThreadTimeline,
  resetHeldThreadTimeline,
  resolveThreadSwitchTimeline,
  createLocalDispatchSnapshot,
  deriveLockedProvider,
  hasServerAcknowledgedLocalDispatch,
  shouldShowComposerIntentBanner,
  waitForRevertedMessage,
  // FORK: offline outbox, Escape/Stop ladder and revert-restore helpers.
  canQueueOfflineTurn,
  shouldAbortSendBeforeOfflineQueue,
  isChatSurfaceFocused,
  nextEscapeAction,
  nextStopAction,
  STOP_ESCALATION_MIN_MS,
  STOP_ESCALATION_WINDOW_MS,
  resolvePendingRevertRestore,
} from "./ChatView.logic";

const environmentId = EnvironmentId.make("environment-local");
const projectId = ProjectId.make("project-1");
const threadId = ThreadId.make("thread-1");
const now = "2026-03-29T00:00:00.000Z";

function makeThread(overrides: Partial<Thread> = {}): Thread {
  return makeThreadFixture({
    id: threadId,
    environmentId,
    projectId,
    title: "Thread",
    modelSelection: {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
    },
    runtimeMode: "full-access",
    interactionMode: "default",
    runtime: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    deletedAt: null,
    latestRun: null,
    branch: null,
    worktreePath: null,
    ...overrides,
  });
}

const completedTurn = {
  runId: RunId.make("turn-1"),
  status: "completed" as const,
  requestedAt: now,
  startedAt: "2026-03-29T00:00:01.000Z",
  completedAt: "2026-03-29T00:00:10.000Z",
  assistantMessageId: null,
};

const readySession = {
  status: "completed" as const,
  providerName: "codex",
  providerInstanceId: ProviderInstanceId.make("codex"),
  activeRunId: null,
  lastError: null,
  updatedAt: "2026-03-29T00:00:10.000Z",
};

describe("shouldShowComposerIntentBanner", () => {
  const base = {
    hasCondition: true,
    isDismissed: false,
    composerHasContent: false,
    wasShownForCurrentCondition: false,
  };

  it("stays hidden during passive browsing (even though the composer autofocuses)", () => {
    expect(shouldShowComposerIntentBanner(base)).toBe(false);
  });

  it("shows once the composer has draft content", () => {
    expect(shouldShowComposerIntentBanner({ ...base, composerHasContent: true })).toBe(true);
  });

  it("stays mounted after the draft clears once shown for the current condition", () => {
    expect(shouldShowComposerIntentBanner({ ...base, wasShownForCurrentCondition: true })).toBe(
      true,
    );
  });

  it("never shows when dismissed or without the condition", () => {
    expect(
      shouldShowComposerIntentBanner({ ...base, composerHasContent: true, isDismissed: true }),
    ).toBe(false);
    expect(
      shouldShowComposerIntentBanner({ ...base, composerHasContent: true, hasCondition: false }),
    ).toBe(false);
  });
});

describe("hasServerAcknowledgedLocalDispatch", () => {
  it("acknowledges a settled newer background turn", () => {
    const localDispatch = createLocalDispatchSnapshot(
      makeThread({ latestRun: completedTurn, runtime: readySession }),
      { submissionIntent: "background" },
    );
    const newerTurn = {
      ...completedTurn,
      runId: RunId.make("turn-2"),
      requestedAt: "2026-03-29T00:01:00.000Z",
      startedAt: "2026-03-29T00:01:01.000Z",
      completedAt: "2026-03-29T00:01:30.000Z",
    };

    expect(
      hasServerAcknowledgedLocalDispatch({
        localDispatch,
        phase: "ready",
        latestRun: newerTurn,
        runtime: { ...readySession, updatedAt: newerTurn.completedAt },
        hasPendingApproval: false,
        hasPendingUserInput: false,
        threadError: null,
      }),
    ).toBe(true);
  });

  it.each([
    ["queued", "message-queued", true],
    ["queued", "message-before-send", false],
    ["preparing", "message-queued", false],
  ] as const)("acknowledges %s with latest message %s: %s", (status, messageId, acknowledged) => {
    const localDispatch = createLocalDispatchSnapshot(
      makeThread({ latestRun: completedTurn, runtime: readySession }),
      { latestUserMessageId: MessageId.make("message-before-send") },
    );
    // The shell hides the silent compaction run, so its runtime reports the queued message's run.
    const queuedRun = {
      ...completedTurn,
      runId: RunId.make("turn-queued"),
      status: "queued" as const,
      requestedAt: "2026-03-29T00:01:00.000Z",
      startedAt: null,
      completedAt: null,
    };

    expect(
      hasServerAcknowledgedLocalDispatch({
        localDispatch,
        phase: "running",
        latestRun: queuedRun,
        latestUserMessageId: MessageId.make(messageId),
        runtime: { ...readySession, status },
        hasPendingApproval: false,
        hasPendingUserInput: false,
        threadError: null,
      }),
    ).toBe(acknowledged);
  });

  it("waits for the matching running turn before acknowledging", () => {
    const localDispatch = createLocalDispatchSnapshot(
      makeThread({ latestRun: completedTurn, runtime: readySession }),
    );
    const runningTurn = {
      ...completedTurn,
      runId: RunId.make("turn-2"),
      status: "running" as const,
      requestedAt: "2026-03-29T00:01:00.000Z",
      startedAt: "2026-03-29T00:01:01.000Z",
      completedAt: null,
    };

    expect(
      hasServerAcknowledgedLocalDispatch({
        localDispatch,
        phase: "running",
        latestRun: runningTurn,
        runtime: {
          ...readySession,
          status: "running",
          activeRunId: RunId.make("turn-other"),
        },
        hasPendingApproval: false,
        hasPendingUserInput: false,
        threadError: null,
      }),
    ).toBe(false);
    expect(
      hasServerAcknowledgedLocalDispatch({
        localDispatch,
        phase: "running",
        latestRun: runningTurn,
        runtime: {
          ...readySession,
          status: "running",
          activeRunId: runningTurn.runId,
        },
        hasPendingApproval: false,
        hasPendingUserInput: false,
        threadError: null,
      }),
    ).toBe(true);
  });

  it("acknowledges a steering message projected onto the current running run", () => {
    const runningRun = {
      ...completedTurn,
      status: "running" as const,
      completedAt: null,
    };
    const runningRuntime = {
      ...readySession,
      status: "running" as const,
      activeRunId: runningRun.runId,
    };
    const localDispatch = createLocalDispatchSnapshot(
      makeThread({ latestRun: runningRun, runtime: runningRuntime }),
      { latestUserMessageId: MessageId.make("message-before-steer") },
    );

    expect(
      hasServerAcknowledgedLocalDispatch({
        localDispatch,
        phase: "running",
        latestRun: runningRun,
        latestUserMessageId: MessageId.make("message-steer"),
        runtime: runningRuntime,
        hasPendingApproval: false,
        hasPendingUserInput: false,
        threadError: null,
      }),
    ).toBe(true);
  });
});

describe("resolveThreadSwitchTimeline", () => {
  afterEach(() => {
    resetHeldThreadTimeline();
  });

  const held = { threadKey: "env-1:thread-a", entries: ["a1", "a2"] };

  it("paints a remembered destination instead of the last-viewed thread", () => {
    rememberReadyThreadTimeline(held);
    rememberReadyThreadTimeline({ threadKey: "env-1:thread-b", entries: ["b1", "b2"] });
    expect(peekRememberedThreadTimeline<string[]>("env-1:thread-a")).toEqual(["a1", "a2"]);
    expect(
      resolveThreadSwitchTimeline({
        loading: true,
        activeThreadKey: "env-1:thread-a",
        nextEntries: [],
      }),
    ).toEqual(["a1", "a2"]);
  });
});

describe("resolveComposerProviderSelection", () => {
  const catalogModels: ServerProvider["models"] = [
    { slug: "gemini-pro", name: "Gemini Pro", isCustom: false, capabilities: null },
  ];

  function entry(driver: string, instanceId = driver, overrides: Partial<ServerProvider> = {}) {
    return deriveProviderInstanceEntries([
      {
        driver: ProviderDriverKind.make(driver),
        instanceId: ProviderInstanceId.make(instanceId),
        enabled: true,
        installed: true,
        status: "ready",
        auth: { status: "authenticated" },
        version: null,
        checkedAt: now,
        models: [],
        slashCommands: [],
        skills: [],
        ...overrides,
      },
    ])[0]!;
  }

  function importedThread(instanceId: ProviderInstanceId) {
    return makeThread({
      modelSelection: { instanceId, model: "default" },
      itemCount: 1,
    });
  }

  it.each([["claudeAgent", "claude_work"]])(
    "keeps imported %s history selectable through its custom instance",
    (driver, instanceId) => {
      const importedEntry = entry(driver, instanceId);
      const entries = [entry(driver === "codex" ? "claudeAgent" : "codex"), importedEntry];
      const thread = importedThread(importedEntry.instanceId);
      const lockedProvider = deriveLockedProvider({
        thread,
        selectedProvider: entries[0]!.instanceId,
        threadProvider: thread.modelSelection.instanceId,
        providers: entries.map((entry) => entry.snapshot),
      });

      expect(thread.runtime).toBeNull();
      expect(lockedProvider).toBe(driver);
      expect(
        resolveComposerProviderSelection({
          entries,
          candidateInstanceIds: [thread.modelSelection.instanceId],
          lockedProvider,
          lockedInstanceId: thread.modelSelection.instanceId,
        }).selectedProviderEntry?.instanceId,
      ).toBe(importedEntry.instanceId);
    },
  );

  it("keeps the session driver authoritative over instance and draft selections", () => {
    const selected = entry("claudeAgent", "claude_work");
    const sessionEntry = entry("ollama", "local_models");
    const thread = importedThread(selected.instanceId);

    expect(
      deriveLockedProvider({
        thread: {
          ...thread,
          runtime: {
            ...readySession,
            providerName: sessionEntry.driverKind,
            providerInstanceId: sessionEntry.instanceId,
          },
        },
        selectedProvider: selected.instanceId,
        threadProvider: thread.modelSelection.instanceId,
        providers: [selected.snapshot, sessionEntry.snapshot],
      }),
    ).toBe(sessionEntry.driverKind);
  });

  it("keeps a signed-out selection instead of silently switching providers", () => {
    const signedOutEntry = entry("antigravity", "google_work", {
      status: "error",
      auth: { status: "unauthenticated" },
      models: catalogModels,
    });
    const selection = resolveComposerProviderSelection({
      entries: [entry("codex"), signedOutEntry],
      candidateInstanceIds: [signedOutEntry.instanceId],
      lockedProvider: null,
      lockedInstanceId: null,
    });

    expect(selection.selectedProviderEntry?.instanceId).toBe(signedOutEntry.instanceId);
    expect(
      getAntigravitySendBlockReason(selection.selectedProviderEntry?.snapshot, "gemini-pro"),
    ).toBe("Sign in to Antigravity in provider settings before sending.");
  });

  it("does not continue an existing Antigravity thread in another profile after deletion", () => {
    const missingInstanceId = ProviderInstanceId.make("google_work");
    const selection = resolveComposerProviderSelection({
      entries: [entry("antigravity")],
      candidateInstanceIds: [missingInstanceId],
      lockedProvider: ProviderDriverKind.make("antigravity"),
      lockedInstanceId: missingInstanceId,
    });

    expect(selection.selectedProviderEntry).toBeUndefined();
    expect(selection.unavailableProviderInstanceId).toBe(missingInstanceId);
  });
});

describe("waitForRevertedMessage", () => {
  const threadRef = { environmentId: EnvironmentId.make("env-1"), threadId: ThreadId.make("t") };
  const messageId = MessageId.make("message-2");
  const requestId = CommandId.make("rollback-1");

  function projectionAtom() {
    const base = makeThreadProjectionFixture();
    const providerThreadId = ProviderThreadId.make("provider-thread");
    const projection = {
      ...base,
      thread: { ...base.thread, activeProviderThreadId: providerThreadId },
      providerThreads: [
        {
          id: providerThreadId,
          driver: "codex",
          providerInstanceId: base.thread.providerInstanceId,
          providerSessionId: ProviderSessionId.make("provider-session"),
          appThreadId: base.thread.id,
          ownerNodeId: null,
          nativeThreadRef: null,
          nativeConversationHeadRef: null,
          status: "idle",
          firstRunOrdinal: 1,
          lastRunOrdinal: 4,
          handoffIds: [],
          forkedFrom: null,
          createdAt: base.updatedAt,
          updatedAt: base.updatedAt,
        },
      ],
      runs: [1, 2, 3, 4].map((ordinal) => ({
        id: RunId.make(`run-${ordinal}`),
        threadId: base.thread.id,
        ordinal,
        providerInstanceId: base.thread.providerInstanceId,
        modelSelection: base.thread.modelSelection,
        providerThreadId,
        userMessageId: MessageId.make(`message-${ordinal}`),
        rootNodeId: null,
        activeAttemptId: null,
        status: "completed",
        requestedAt: base.updatedAt,
        startedAt: base.updatedAt,
        completedAt: base.updatedAt,
        checkpointId: null,
        contextHandoffId: null,
      })),
      messages: [
        {
          id: messageId,
          threadId: base.thread.id,
          runId: RunId.make("run-2"),
          nodeId: null,
          role: "user",
          text: "second",
          attachments: [],
          streaming: false,
          createdAt: base.updatedAt,
          updatedAt: base.updatedAt,
        },
      ],
    } as unknown as ReturnType<typeof makeThreadProjectionFixture>;
    const state = Atom.make({ data: Option.some(projection) });
    vi.spyOn(environmentThreadDetails, "stateAtom").mockReturnValue(state as never);
    return { state, projection };
  }

  afterEach(() => vi.restoreAllMocks());

  it("restores the rewound message's mentions, terminal excerpts and review comments beside the existing draft", async () => {
    const { state, projection } = projectionAtom();
    vi.spyOn(session, "readPreparedConnection").mockReturnValue({
      httpBaseUrl: "http://localhost",
    } as never);
    useComposerDraftStore.setState({ draftsByThreadKey: {}, draftThreadsByThreadKey: {} });
    const thread = (id: string, title: string) =>
      threadContextRecord(
        { environmentId: threadRef.environmentId, threadId: ThreadId.make(id) },
        title,
      );
    const drafted = thread("drafted-thread", "Drafted thread");
    const mentioned = thread("referenced-thread", "Other thread");
    const machine = environmentContextRecord(EnvironmentId.make("env-2"), "Build box");
    const excerpt = terminalContextRecord({
      id: "excerpt",
      threadId: threadRef.threadId,
      createdAt: "2026-03-29T00:00:00.000Z",
      terminalId: "default",
      terminalLabel: "Terminal 1",
      lineStart: 2,
      lineEnd: 3,
      text: "build failed\nmissing dependency",
    });
    const review = reviewCommentContextRecord({
      id: "review",
      sectionId: "working-tree",
      sectionTitle: "Working tree",
      filePath: "notes.txt",
      startIndex: 1,
      endIndex: 1,
      rangeLabel: "L2",
      text: "Verify the release date.",
      diff: "+New release note",
    });
    useComposerDraftStore.getState().addThreadContexts(threadRef, [drafted]);
    const draftPrompt = useComposerDraftStore.getState().getComposerDraft(threadRef)!.prompt;
    const sentPrompt = ensureInlineContextReferences("Review", [
      threadContextReference(mentioned),
      environmentContextReference(machine),
      { kind: "terminal", contextId: excerpt.contextId, label: excerpt.label },
      { kind: "review-comment", contextId: review.contextId, label: review.label },
    ]).trim();

    const result = await rewindToMessage({
      message: {
        id: messageId,
        role: "user",
        runId: projection.messages[0]!.runId,
        streaming: false,
        createdAt: "2026-03-29T00:00:10.000Z",
        updatedAt: "2026-03-29T00:00:10.000Z",
        text: sentPrompt,
        context: { version: 1, records: [mentioned, machine, excerpt, review] },
      },
      environmentId: threadRef.environmentId,
      routeThreadRef: threadRef,
      threadId: threadRef.threadId,
      turnCount: 1,
      restoreFiles: false,
      checkpoint: undefined,
      draftTarget: threadRef,
      composerHasPendingAttachments: false,
      createAssetUrl: async () => {
        throw new Error("No attachment expected");
      },
      revertThreadCheckpoint: async () => {
        appAtomRegistry.set(state, {
          data: Option.some({
            ...projection,
            providerThreads: projection.providerThreads.map((providerThread) => ({
              ...providerThread,
              lastRunOrdinal: 1,
            })),
            runs: projection.runs.map((run) =>
              run.ordinal > 1 ? { ...run, status: "rolled_back" as const } : run,
            ),
          }),
        });
        return AsyncResult.success(undefined);
      },
    });

    const prompt = `${draftPrompt}\n\n${sentPrompt}`;
    expect(result).toEqual({ error: null, prompt });
    expect(useComposerDraftStore.getState().getComposerDraft(threadRef)).toMatchObject({
      prompt,
      threadContexts: [drafted, mentioned],
      environmentContexts: [machine],
      terminalContexts: [{ id: "excerpt", terminalId: "default", text: excerpt.text }],
      reviewComments: [{ id: "review", filePath: "notes.txt", text: review.text }],
    });
  });

  it("rejects with the projected reason when the rollback fails for good", async () => {
    const { state, projection } = projectionAtom();
    const waiting = waitForRevertedMessage(threadRef, 1, requestId, async () => {});
    await Promise.resolve();
    appAtomRegistry.set(state, {
      data: Option.some({
        ...projection,
        thread: {
          ...projection.thread,
          rollbackFailure: { requestId, message: "The provider could not roll back." },
        },
      }),
    });

    await expect(waiting).rejects.toThrow("The provider could not roll back.");
  });

  it.each([
    ["same", "streamed", 0],
    ["replacement", "streamed", 0],
    ["replacement", "refetched", 0],
    ["replacement", "streamed", 1],
  ] as const)(
    "waits for the retained rollback suffix when the edited message and run are paged out (%s provider, %s, ordinal %d)",
    async (providerIdentity, projectionSource, turnCount) => {
      vi.useFakeTimers();
      const { state, projection } = projectionAtom();
      const latestRunId = RunId.make("latest-run-9");
      const latestRun = {
        ...projection.runs[3]!,
        id: latestRunId,
        ordinal: 9,
        userMessageId: MessageId.make("latest-message-9"),
        status: "cancelled" as const,
      };
      const bounded = {
        ...projection,
        messages: [],
        providerThreads: projection.providerThreads.map((thread) => ({
          ...thread,
          firstRunOrdinal: turnCount + 1,
          lastRunOrdinal: 9,
        })),
        runs: [
          {
            ...latestRun,
            id: RunId.make("old-rewound-run-3"),
            userMessageId: MessageId.make("old-rewound-message-3"),
            ordinal: 3,
            status: "rolled_back" as const,
          },
          latestRun,
        ],
      };
      const oldProviderThread = bounded.providerThreads[0]!;
      const completedProviderThread = {
        ...oldProviderThread,
        ...(providerIdentity === "replacement"
          ? { id: ProviderThreadId.make("replacement-provider-thread"), firstRunOrdinal: null }
          : {}),
        lastRunOrdinal: turnCount || null,
      };
      appAtomRegistry.set(state, { data: Option.some(bounded) });
      let outcome = "pending";
      const waiting = waitForRevertedMessage(threadRef, turnCount, requestId, async () => {}).then(
        () => {
          outcome = "reverted";
        },
        (error: Error) => {
          outcome = error.message;
        },
      );

      try {
        await vi.advanceTimersByTimeAsync(0);
        expect(outcome).toBe("pending");

        appAtomRegistry.set(state, {
          data: Option.some({
            ...bounded,
            thread: {
              ...bounded.thread,
              activeProviderThreadId:
                projectionSource === "refetched"
                  ? completedProviderThread.id
                  : oldProviderThread.id,
            },
            providerThreads:
              providerIdentity === "replacement"
                ? [oldProviderThread, completedProviderThread]
                : [completedProviderThread],
            runs: bounded.runs.map((run) =>
              run.id === latestRunId ? { ...run, status: "rolled_back" as const } : run,
            ),
          }),
        });
        await vi.advanceTimersByTimeAsync(0);
        expect(outcome).toBe("reverted");
        await waiting;
      } finally {
        vi.clearAllTimers();
        vi.useRealTimers();
      }
    },
  );
});

describe("canQueueOfflineTurn", () => {
  const queueable = {
    hasText: true,
    isServerThread: true,
    isFirstMessage: false,
    attachmentCount: 0,
    contextCount: 0,
    needsWorktree: false,
    hasPendingProgress: false,
    modesMatchThread: true,
  };

  it("queues a plain-text follow-up on an existing server thread", () => {
    expect(canQueueOfflineTurn(queueable)).toBe(true);
  });

  it("refuses an empty message", () => {
    expect(canQueueOfflineTurn({ ...queueable, hasText: false })).toBe(false);
  });

  it("refuses a local draft thread the server has never seen", () => {
    expect(canQueueOfflineTurn({ ...queueable, isServerThread: false })).toBe(false);
  });

  it("refuses the first message, which also derives the thread title", () => {
    expect(canQueueOfflineTurn({ ...queueable, isFirstMessage: true })).toBe(false);
  });

  it("refuses attachments and contexts, which need an upload round-trip", () => {
    expect(canQueueOfflineTurn({ ...queueable, attachmentCount: 1 })).toBe(false);
    expect(canQueueOfflineTurn({ ...queueable, contextCount: 1 })).toBe(false);
  });

  it("refuses a send that must first prepare a worktree", () => {
    expect(canQueueOfflineTurn({ ...queueable, needsWorktree: true })).toBe(false);
  });

  it("refuses while an approval or user-input prompt is pending", () => {
    expect(canQueueOfflineTurn({ ...queueable, hasPendingProgress: true })).toBe(false);
  });

  it("refuses when the composer has a mode change the replay would not apply", () => {
    // The server reads a turn's runtime/interaction mode from the THREAD; a
    // queued replay skips the settings sync, so it would run in the old mode.
    expect(canQueueOfflineTurn({ ...queueable, modesMatchThread: false })).toBe(false);
  });
});

describe("shouldAbortSendBeforeOfflineQueue", () => {
  const sendable = {
    hasActiveThread: true,
    isSendBusy: false,
    isRevertingCheckpoint: false,
    threadDetailLoading: false,
    settingsHydrated: true,
    sendInFlight: false,
    environmentUnavailable: false,
    hasDirectAnnotation: false,
    feedbackUploadInFlight: false,
  };

  it("does not abort a plain send while the environment is unavailable", () => {
    // The regression this pins: an unavailable environment is the offline
    // outbox's whole reason to exist, and the queue branch sits further down
    // the same function. Aborting here makes the outbox unreachable while
    // every canQueueOfflineTurn test above keeps passing.
    expect(shouldAbortSendBeforeOfflineQueue({ ...sendable, environmentUnavailable: true })).toBe(
      false,
    );
  });

  it("aborts a direct annotation while the environment is unavailable", () => {
    // An annotation carries an image and a preview payload, which
    // canQueueOfflineTurn refuses anyway; it stays on the draft instead.
    expect(
      shouldAbortSendBeforeOfflineQueue({
        ...sendable,
        environmentUnavailable: true,
        hasDirectAnnotation: true,
      }),
    ).toBe(true);
  });

  it("does not abort a direct annotation while the environment is available", () => {
    expect(shouldAbortSendBeforeOfflineQueue({ ...sendable, hasDirectAnnotation: true })).toBe(
      false,
    );
  });

  it("aborts on every non-connectivity reason", () => {
    expect(shouldAbortSendBeforeOfflineQueue(sendable)).toBe(false);
    expect(shouldAbortSendBeforeOfflineQueue({ ...sendable, hasActiveThread: false })).toBe(true);
    expect(shouldAbortSendBeforeOfflineQueue({ ...sendable, isSendBusy: true })).toBe(true);
    expect(shouldAbortSendBeforeOfflineQueue({ ...sendable, isRevertingCheckpoint: true })).toBe(
      true,
    );
    expect(shouldAbortSendBeforeOfflineQueue({ ...sendable, threadDetailLoading: true })).toBe(
      true,
    );
    expect(shouldAbortSendBeforeOfflineQueue({ ...sendable, sendInFlight: true })).toBe(true);
    // A Codex feedback upload already running for this thread. Kept in this helper rather than
    // beside the call so every abort reason stays in one tested place.
    expect(shouldAbortSendBeforeOfflineQueue({ ...sendable, feedbackUploadInFlight: true })).toBe(
      true,
    );
  });
});

describe("isChatSurfaceFocused", () => {
  const body = { name: "body" } as unknown as Node;
  const insideComposer = { name: "textarea" } as unknown as Node;
  const insideOverlay = { name: "menu-item" } as unknown as Node;
  const composerRoot = { contains: (node: Node) => node === insideComposer };
  const base = {
    activeElement: insideComposer,
    bodyElement: body,
    composerRoot,
    hasOpenDialog: false,
  };

  it("answers a press typed in the composer", () => {
    expect(isChatSurfaceFocused(base)).toBe(true);
  });

  it("answers a press with focus nowhere, which is where reading the transcript leaves it", () => {
    expect(isChatSurfaceFocused({ ...base, activeElement: body })).toBe(true);
  });

  it("declines a press aimed at an overlay that took focus", () => {
    // A menu, a model picker, a terminal pane: all of them portal or focus
    // outside the composer, and all of them mean Escape by "dismiss this".
    expect(isChatSurfaceFocused({ ...base, activeElement: insideOverlay })).toBe(false);
  });

  it("declines while a dialog is open even if focus has not landed in it", () => {
    // Focus alone would say yes during the open animation, and stopping a turn
    // because a dialog was still arriving is exactly the surprise to avoid.
    expect(isChatSurfaceFocused({ ...base, activeElement: body, hasOpenDialog: true })).toBe(false);
  });

  it("does not treat an unmounted composer as containing the focus", () => {
    expect(
      isChatSurfaceFocused({ ...base, activeElement: insideComposer, composerRoot: null }),
    ).toBe(false);
  });
});

describe("nextEscapeAction", () => {
  const base = {
    isChatSurfaceActive: true,
    alreadyHandled: false,
    isAutoRepeat: false,
    isComposing: false,
    hasRunningTurn: true,
    hasPendingQuestion: false,
    heldMessageCount: 0,
    recallSupported: true,
  } as const;

  it("stops the running turn when nothing is held", () => {
    expect(nextEscapeAction(base)).toBe("stop");
  });

  it("recalls before it stops", () => {
    // The reversible rung first: a message the agent has not seen costs nothing
    // to take back, and killing the turn to undo a send is the bigger hammer.
    expect(nextEscapeAction({ ...base, heldMessageCount: 1 })).toBe("recall");
  });

  it("stops instead of recalling when the provider cannot take a message back", () => {
    // Otherwise Escape would appear to do nothing on those providers, because
    // the recall it chose is one the adapter has no way to perform.
    expect(nextEscapeAction({ ...base, heldMessageCount: 2, recallSupported: false })).toBe("stop");
  });

  it("does nothing on an idle thread with nothing held", () => {
    expect(nextEscapeAction({ ...base, hasRunningTurn: false })).toBe("none");
  });

  it("still recalls on an idle thread that is holding a message", () => {
    // A turn can finish between the send and the press. The message is still
    // waiting to be dispatched, so it is still recallable.
    expect(nextEscapeAction({ ...base, hasRunningTurn: false, heldMessageCount: 1 })).toBe(
      "recall",
    );
  });

  it("yields to an overlay that owns the press", () => {
    // Escape's first job everywhere else is "dismiss this". Stopping a turn
    // while the user is closing a dialog would be a destructive surprise.
    expect(nextEscapeAction({ ...base, isChatSurfaceActive: false })).toBe("none");
  });

  it("yields to a handler that already claimed the press", () => {
    expect(nextEscapeAction({ ...base, alreadyHandled: true })).toBe("none");
  });

  it("ignores auto-repeat, so holding Escape cannot walk the ladder", () => {
    // This is the keyboard's version of the reflexive double-click the stop
    // floor exists to refuse: a held key would otherwise deliver dozens of
    // presses and reach the force-stop without a second decision.
    expect(nextEscapeAction({ ...base, isAutoRepeat: true })).toBe("none");
  });

  it("ignores a press that is cancelling an IME composition", () => {
    expect(nextEscapeAction({ ...base, isComposing: true })).toBe("none");
  });

  it("stays out of the way while the agent is waiting on a question", () => {
    // The composer shows Cancel there, not Stop, and Cancel is deliberately off
    // the escalation ladder. Escape must not arm a rung the UI is not offering.
    expect(nextEscapeAction({ ...base, hasPendingQuestion: true })).toBe("none");
  });

  it("does not recall while a question is pending either", () => {
    // One rule rather than two: while the agent is asking, Escape belongs to
    // the question, not to the queue behind it.
    expect(nextEscapeAction({ ...base, hasPendingQuestion: true, heldMessageCount: 1 })).toBe(
      "none",
    );
  });
});

describe("nextStopAction", () => {
  const ARMED_AT = 1_000_000;

  it("sends a cooperative interrupt on the first press", () => {
    expect(nextStopAction({ threadId: "t1", armed: null, nowMs: ARMED_AT })).toBe("interrupt");
  });

  it("force-stops on a deliberate second press inside the band", () => {
    expect(
      nextStopAction({
        threadId: "t1",
        armed: { threadId: "t1", atMs: ARMED_AT },
        nowMs: ARMED_AT + 2_000,
      }),
    ).toBe("hardStop");
  });

  it("does not carry escalation across threads", () => {
    // Escalation is a judgement about ONE wedged turn. Pressing Stop on thread
    // A must not make the first press on thread B destructive.
    expect(
      nextStopAction({
        threadId: "t2",
        armed: { threadId: "t1", atMs: ARMED_AT },
        nowMs: ARMED_AT + 2_000,
      }),
    ).toBe("interrupt");
  });

  it("ignores a reflexive double-click rather than force-stopping on it", () => {
    // The floor's whole purpose. At this range the user is hammering a button
    // that appeared to do nothing; the armed styling has not even been on
    // screen long enough to read.
    expect(
      nextStopAction({
        threadId: "t1",
        armed: { threadId: "t1", atMs: ARMED_AT },
        nowMs: ARMED_AT + 120,
      }),
    ).toBe("ignore");
  });

  it("expires the arming, so a much later press is cooperative again", () => {
    // Without the ceiling, a Stop pressed once and left alone makes an
    // unrelated press ten minutes later destructive.
    expect(
      nextStopAction({
        threadId: "t1",
        armed: { threadId: "t1", atMs: ARMED_AT },
        nowMs: ARMED_AT + 600_000,
      }),
    ).toBe("interrupt");
  });

  it("holds the band exactly at both edges", () => {
    // Pin the boundaries: an off-by-one resurrects the reflex case or clips the deliberate one. The
    // constants are pinned by value first, since every assertion is CONSTANT +/- n and would stay
    // green if the window widened past the decay `nextStopAction` relies on.
    expect(STOP_ESCALATION_MIN_MS).toBe(500);
    expect(STOP_ESCALATION_WINDOW_MS).toBe(10_000);

    const at = (offset: number) =>
      nextStopAction({
        threadId: "t1",
        armed: { threadId: "t1", atMs: ARMED_AT },
        nowMs: ARMED_AT + offset,
      });
    expect(at(STOP_ESCALATION_MIN_MS - 1)).toBe("ignore");
    expect(at(STOP_ESCALATION_MIN_MS)).toBe("hardStop");
    expect(at(STOP_ESCALATION_WINDOW_MS)).toBe("hardStop");
    expect(at(STOP_ESCALATION_WINDOW_MS + 1)).toBe("interrupt");
  });

  it("falls back to the cooperative press when the clock jumps backwards", () => {
    // Fail safe, but still USABLE: treating a negative elapsed as "ignore" would
    // wedge Stop entirely until the clock caught up.
    expect(
      nextStopAction({
        threadId: "t1",
        armed: { threadId: "t1", atMs: ARMED_AT },
        nowMs: ARMED_AT - 60_000,
      }),
    ).toBe("interrupt");
  });
});

describe("resolvePendingRevertRestore", () => {
  const pending = {
    messageId: MessageId.make("msg-1"),
    text: "take this back",
    attachmentCount: 0,
    threadKey: "thread-1",
    targetTurnCount: 1,
    requestedAt: "2026-09-05T10:00:00.000Z",
  };
  const base = {
    pending,
    activeThreadKey: "thread-1",
    hasMessage: false,
    maxCheckpointTurnCount: 1,
    isThreadLoading: false,
    hasRevertFailure: false,
  };

  it("waits while the message is still in the thread", () => {
    expect(
      resolvePendingRevertRestore({ ...base, hasMessage: true, maxCheckpointTurnCount: 2 }),
    ).toBe("wait");
  });

  it("waits when the message is gone but a discarded checkpoint remains", () => {
    // A re-window or a reconnect empties the message list without a revert landing.
    expect(resolvePendingRevertRestore({ ...base, maxCheckpointTurnCount: 2 })).toBe("wait");
  });

  it("restores once the message is gone and the checkpoints match the target", () => {
    expect(resolvePendingRevertRestore(base)).toBe("restore");
  });

  it("restores when reverting to turn 0 empties the thread", () => {
    expect(
      resolvePendingRevertRestore({
        ...base,
        pending: { ...pending, targetTurnCount: 0 },
        maxCheckpointTurnCount: null,
      }),
    ).toBe("restore");
  });

  it("waits while the thread detail is loading", () => {
    // The loading placeholder spreads the shell, so it keeps the thread key while reporting no
    // messages and no checkpoints - the same shape a completed revert to turn 0 produces, which
    // is the one target the checkpoint guard below cannot separate it from.
    expect(
      resolvePendingRevertRestore({
        ...base,
        pending: { ...pending, targetTurnCount: 0 },
        maxCheckpointTurnCount: null,
        isThreadLoading: true,
      }),
    ).toBe("wait");
  });

  it("waits when no checkpoint is loaded but the target is not turn 0", () => {
    expect(resolvePendingRevertRestore({ ...base, maxCheckpointTurnCount: null })).toBe("wait");
  });

  it("waits rather than discarding when no thread is active", () => {
    // A teardown frame is transient; discarding there would lose a restore about to land.
    expect(resolvePendingRevertRestore({ ...base, activeThreadKey: null })).toBe("wait");
  });

  it("discards on a thread switch", () => {
    expect(resolvePendingRevertRestore({ ...base, activeThreadKey: "thread-2" })).toBe("discard");
  });

  it("discards when this revert's target recorded a failure", () => {
    expect(
      resolvePendingRevertRestore({
        ...base,
        hasMessage: true,
        maxCheckpointTurnCount: 2,
        hasRevertFailure: true,
      }),
    ).toBe("discard");
  });

  it("is idle with nothing pending", () => {
    expect(
      resolvePendingRevertRestore({ ...base, pending: null, maxCheckpointTurnCount: null }),
    ).toBe("idle");
  });
});

/*
 * `shouldHardStopAfterGrace` was deleted deliberately: it made the arming RIPEN into a hard stop,
 * the opposite of `nextStopAction`'s EXPIRING arming. Timed auto-escalation must be redesigned
 * against the decay band above, not restored from git.
 */

describe("planComposerTurn", () => {
  const base = {
    messageText: "hello",
    sendQueuesBehindSetup: false,
    isServerThread: false,
    activeMessageCount: 0,
    sendEnvMode: "worktree" as const,
    worktreePath: null,
    activeThreadBranch: "main",
    projectIsGitRepo: true,
    isScratchProject: false,
    resumeCompactionTokens: null,
    keepFullHistory: false,
    phase: "ready" as const,
    dispatchMode: "auto" as const,
    freshContext: false,
  };

  it("prepares a worktree from the selected branch on a new thread", () => {
    expect(planComposerTurn(base)).toMatchObject({
      missingWorktreeBaseBranch: false,
      baseBranchForWorktree: "main",
      shouldQueueBehindActiveRun: false,
    });
  });

  it("refuses a new worktree without a base branch", () => {
    expect(planComposerTurn({ ...base, activeThreadBranch: null })).toMatchObject({
      missingWorktreeBaseBranch: true,
      baseBranchForWorktree: null,
    });
    // A plain folder that tracks repositories has no branch of its own to start from.
    expect(
      planComposerTurn({ ...base, activeThreadBranch: null, projectIsGitRepo: false }),
    ).toMatchObject({ missingWorktreeBaseBranch: false, baseBranchForWorktree: "HEAD" });
    expect(
      planComposerTurn({ ...base, activeThreadBranch: null, projectIsGitRepo: undefined }),
    ).toMatchObject({ missingWorktreeBaseBranch: false, baseBranchForWorktree: undefined });
    expect(
      planComposerTurn({ ...base, activeThreadBranch: null, isScratchProject: true }),
    ).toMatchObject({
      missingWorktreeBaseBranch: false,
      baseBranchForWorktree: null,
    });
  });

  it("queues behind a compaction of a stale session, except for /compact itself", () => {
    const stale = { ...base, resumeCompactionTokens: 120_000 };
    for (const messageText of ["hello", "/compactfoo"]) {
      expect(planComposerTurn({ ...stale, messageText })).toMatchObject({
        compactBeforeSend: true,
        turnDispatchMode: "queue",
        shouldQueueBehindActiveRun: true,
      });
    }
    for (const messageText of ["/COMPACT", "/compact keep the API notes", "/compact\n  tests"]) {
      expect(planComposerTurn({ ...stale, messageText })).toMatchObject({
        compactBeforeSend: false,
        turnDispatchMode: "auto",
        shouldQueueBehindActiveRun: false,
      });
    }
  });

  it("queues behind a running turn only when asked to", () => {
    const running = {
      ...base,
      isServerThread: true,
      activeMessageCount: 3,
      phase: "running" as const,
    };
    expect(planComposerTurn({ ...running, dispatchMode: "queue" }).shouldQueueBehindActiveRun).toBe(
      true,
    );
    expect(
      planComposerTurn({ ...running, phase: "connecting", dispatchMode: "queue" })
        .shouldQueueBehindActiveRun,
    ).toBe(true);
    expect(planComposerTurn({ ...running, dispatchMode: "steer" })).toMatchObject({
      shouldQueueBehindActiveRun: false,
      baseBranchForWorktree: null,
    });
    expect(
      planComposerTurn({ ...running, sendQueuesBehindSetup: true, dispatchMode: "steer" }),
    ).toMatchObject({
      turnDispatchMode: "steer",
      shouldQueueBehindActiveRun: true,
    });
    // A fresh session cannot join the running turn, and a stale one is not compacted first.
    expect(
      planComposerTurn({
        ...running,
        dispatchMode: "steer",
        freshContext: true,
        resumeCompactionTokens: 120_000,
      }),
    ).toMatchObject({
      compactBeforeSend: false,
      turnDispatchMode: "queue",
      shouldQueueBehindActiveRun: true,
    });
  });
});

describe("hasThreadStartCheckpoint", () => {
  function projection(forkTargetThreadId: ThreadId | null) {
    const base = makeThreadProjectionFixture();
    const marker = (targetThreadId: ThreadId) => ({
      visibility: "synthetic",
      sourceThreadId: ThreadId.make("parent"),
      sourceItemId: TurnItemId.make(`turn-item:fork:${targetThreadId}`),
      item: { type: "fork", targetThreadId },
    });
    return {
      ...base,
      checkpoints: [
        {
          id: CheckpointId.make("start"),
          scopeId: CheckpointScopeId.make("root"),
          runId: null,
          ordinalWithinScope: 0,
          appRunOrdinal: null,
          status: "ready",
        },
      ],
      visibleTurnItems: forkTargetThreadId === null ? [] : [marker(forkTargetThreadId)],
    } as unknown as ReturnType<typeof makeThreadProjectionFixture>;
  }

  it("treats the first local run as the thread start once this thread's fork marker is loaded", () => {
    const threadId = makeThreadProjectionFixture().thread.id;
    expect(hasThreadStartCheckpoint(projection(null), false)).toBe(true);
    expect(hasThreadStartCheckpoint(projection(threadId), true)).toBe(true);
    // Without our marker, or with only a parent's inherited marker, older local runs may be paged out.
    expect(hasThreadStartCheckpoint(projection(null), true)).toBe(false);
    expect(hasThreadStartCheckpoint(projection(ThreadId.make("parent")), true)).toBe(false);
    expect(hasThreadStartCheckpoint({ ...projection(threadId), checkpoints: [] }, true)).toBe(
      false,
    );
  });
});

describe("deriveAvailableRevertTurnCounts", () => {
  const providerThreadId = ProviderThreadId.make("provider-thread");
  const otherProviderThreadId = ProviderThreadId.make("other-provider-thread");

  function projection(input: { readonly providerSessionId: ProviderSessionId | null }) {
    const base = makeThreadProjectionFixture();
    const run = (ordinal: number) => ({
      id: RunId.make(`run-${ordinal}`),
      ordinal,
      activeAttemptId: `attempt-${ordinal}`,
    });
    const turn = (ordinal: number, attempt: number, threadId: ProviderThreadId) => ({
      id: `turn-${attempt}-${ordinal}`,
      runAttemptId: `attempt-${attempt}`,
      ordinal,
      providerThreadId: threadId,
    });
    return {
      ...base,
      thread: { ...base.thread, activeProviderThreadId: providerThreadId },
      providerThreads: [
        {
          id: providerThreadId,
          providerInstanceId: base.thread.modelSelection.instanceId,
          providerSessionId: input.providerSessionId,
        },
      ],
      runs: [run(1), run(2), run(3)],
      checkpoints: [1, 2, 3].map((ordinal) => ({
        runId: run(ordinal).id,
        appRunOrdinal: ordinal,
        status: "ready",
      })),
      attempts: [1, 2, 3].map((ordinal) => ({ id: `attempt-${ordinal}`, providerTurnId: null })),
      // Run 2's latest turn moved to another provider thread, so its checkpoint cannot restore
      // this conversation.
      providerTurns: [
        turn(1, 1, providerThreadId),
        turn(1, 2, providerThreadId),
        turn(2, 2, otherProviderThreadId),
        turn(1, 3, providerThreadId),
      ],
    } as unknown as ReturnType<typeof makeThreadProjectionFixture>;
  }

  it.each([
    [false, "inline"],
    [true, "inline"],
    [true, "injected"],
  ] as const)(
    "offers conversation-only edit after the failed source run (delivered=%s, handoff=%s)",
    (delivered, handoffDelivery) => {
      const base = projection({ providerSessionId: ProviderSessionId.make("session") });
      const [a, b, c] = [base.runs[0]!, base.runs[1]!, base.runs[2]!];
      const handoffId = ContextHandoffId.make("handoff");
      const state: typeof base = {
        ...base,
        providerThreads: base.providerThreads.map((pt) => ({ ...pt, firstRunOrdinal: 2 })),
        runs: [
          { ...a, status: "failed", checkpointId: null, providerThreadId: otherProviderThreadId },
          { ...b, status: "completed", contextHandoffId: handoffId },
          { ...c, status: "completed" },
        ],
        providerTurns: base.providerTurns
          .filter(
            (turn) =>
              turn.runAttemptId !== b.activeAttemptId || turn.providerThreadId === providerThreadId,
          )
          .flatMap((turn) =>
            turn.runAttemptId === a.activeAttemptId
              ? delivered
                ? [{ ...turn, providerThreadId: otherProviderThreadId }]
                : []
              : [turn],
          ),
        checkpoints: [
          {
            ...base.checkpoints[0]!,
            id: CheckpointId.make("before-b"),
            scopeId: CheckpointScopeId.make("root"),
            runId: null,
            ordinalWithinScope: 1,
            appRunOrdinal: null,
            status: "ready",
            conversationOnly: true,
          },
          ...base.checkpoints.slice(1),
        ],
        contextHandoffs: [
          {
            id: handoffId,
            threadId: base.thread.id,
            createdAt: base.updatedAt,
            updatedAt: base.updatedAt,
            createdByProviderInstanceId: null,
            summaryMessageId: null,
            summaryText: "",
            targetRunId: b.id,
            toProviderThreadId: providerThreadId,
            fromProviderThreadIds: [otherProviderThreadId],
            coveredRunOrdinals: { from: 1, to: 1 },
            strategy: "full_thread_summary",
            status: "ready",
            delivery: { nativeThreadId: "native", status: handoffDelivery, itemIds: [] },
          },
        ],
      };
      const targets = deriveRevertTurnCountByUserMessageId({
        timelineEntries: state.runs.map((run) => {
          const id = MessageId.make(run.id);
          return {
            kind: "message",
            id,
            createdAt: now,
            message: {
              id,
              role: "user",
              runId: run.id,
              inputIntent: "turn_start",
              text: run.id,
              streaming: false,
              createdAt: now,
              updatedAt: now,
            },
          };
        }),
        checkpoints: [],
        availableRevertTurnCounts: deriveAvailableRevertTurnCounts(state),
        threadStartCheckpointAvailable: true,
      });
      // Only an inline handoff can be resent after the server rewinds the provider conversation.
      expect(targets.get(MessageId.make(b.id))).toBe(handoffDelivery === "inline" ? 1 : undefined);
      expect(targets.get(MessageId.make(c.id))).toBe(2);
      const checkpoint = findRevertCheckpoint(state, 1);
      expect(checkpoint?.id).toBe("before-b");
      expect(
        rewindFileRestore({
          projection: state,
          checkpoint,
          taskFolder: { projectIsWorktree: false },
        }),
      ).toBeNull();
    },
  );

  it("offers the thread start and runs whose latest turn is on the active provider thread", () => {
    const available = deriveAvailableRevertTurnCounts(
      projection({ providerSessionId: ProviderSessionId.make("session") }),
    );
    expect([...available.values()].toSorted()).toEqual([0, 1, 3]);
  });
});

describe("deriveThreadPendingBackgroundTasks", () => {
  const base = makeThreadProjectionFixture();
  const run = (ordinal: number, status: string) => ({
    id: RunId.make(`run-${ordinal}`),
    ordinal,
    status,
  });
  const item = (ordinal: number, type: string, nativeId: string, input: string) => ({
    id: TurnItemId.make(`item-${nativeId}`),
    type,
    status: "running",
    title: null,
    runId: RunId.make(`run-${ordinal}`),
    nativeItemRef: { nativeId },
    input,
  });
  const projection = (overrides: object) =>
    ({ ...base, ...overrides }) as unknown as ReturnType<typeof makeThreadProjectionFixture>;

  it("uses the server's full background roster when older subagent rows are outside loaded history", () => {
    const pendingBackgroundTasks = [
      { taskId: "older-child-1", kind: "subagent" },
      { taskId: "older-child-2", kind: "subagent" },
      { taskId: "recent-child", kind: "subagent" },
      { taskId: "shell-1", kind: "command", awaited: true },
    ] as const;
    const detail = projection({
      runs: [run(3, "completed")],
      turnItems: [item(3, "subagent", "recent-child", "")],
    });

    expect(
      deriveThreadPendingBackgroundTasks(detail, { pendingBackgroundTasks, runtime: null }),
    ).toEqual(pendingBackgroundTasks);
    expect(
      deriveThreadPendingBackgroundTasks(detail, { pendingBackgroundTasks: [], runtime: null }),
    ).toEqual([]);
  });

  it.each(["queued", "preparing", "running"] as const)(
    "keeps an earlier run's background shell while a %s follow-up run has a foreground command",
    (followUpStatus) => {
      expect(
        deriveThreadPendingBackgroundTasks(
          projection({
            runs: [run(1, "completed"), run(2, followUpStatus)],
            turnItems: [
              item(1, "command_execution", "shell-1", "sleep 600"),
              item(2, "command_execution", "shell-2", "sleep 15"),
            ],
          }),
          {
            pendingBackgroundTasks: [],
            runtime: {
              status: followUpStatus,
              activeRunId: followUpStatus === "queued" ? null : RunId.make("run-2"),
              providerInstanceId: base.thread.providerInstanceId,
              providerName: null,
              lastError: null,
              updatedAt: now,
            },
          },
        ),
      ).toEqual([{ taskId: "shell-1", description: "sleep 600", kind: "command" }]);
    },
  );
});

describe("resolveThreadErrorBanner", () => {
  const base = {
    isServerThread: true,
    localServerError: null,
    localDraftError: null,
    runtimeError: null,
    runtimeErrorSource: null,
  };

  it.each([
    {
      name: "server runtime error",
      input: { ...base, runtimeError: "Turn failed", runtimeErrorSource: "item-1" },
      expected: {
        threadError: "Turn failed",
        sessionDismissal: { error: "Turn failed", source: "item-1" },
      },
    },
    {
      name: "draft error",
      input: {
        ...base,
        isServerThread: false,
        localDraftError: "Worktree failed",
        runtimeError: "Turn failed",
      },
      expected: { threadError: "Worktree failed", sessionDismissal: null },
    },
  ])("$name", ({ input, expected }) => {
    expect(resolveThreadErrorBanner(input)).toEqual(expected);
  });
});

describe("snapshotComposerSend", () => {
  const contents = (prompt: string) => ({
    prompt,
    images: [],
    files: [],
    terminalContexts: [],
    sendableTerminalContexts: [],
    previewAnnotations: [],
    reviewComments: [],
    threadContexts: [],
    environmentContexts: [],
    replyTo: null,
  });

  it("keeps the first line's indentation of a multi-line message", () => {
    const fragment = '    if ready:\n        print("go")';
    expect(snapshotComposerSend(contents(`\n  \n${fragment}\n\n`)).messageText).toBe(fragment);
    expect(snapshotComposerSend(contents("  one line  ")).messageText).toBe("one line");
  });
});

describe("resolveProactiveSubagentsOfferRevision", () => {
  it("refreshes revision only when a new active subagent spawns while closed", () => {
    const base = {
      panelIsOpen: false,
      observedUserActionRevision: 1,
      currentUserActionRevision: 2,
    };
    expect(
      resolveProactiveSubagentsOfferRevision({
        ...base,
        previousSubagentsKey: undefined,
        nextSubagentsKey: "a1",
        activeSubagentsKey: "a1",
      }),
    ).toBe(1);
    expect(
      resolveProactiveSubagentsOfferRevision({
        ...base,
        previousSubagentsKey: "a1,a2",
        nextSubagentsKey: "a1,a2,thread:g1",
        activeSubagentsKey: "a1",
      }),
    ).toBe(1);
    expect(
      resolveProactiveSubagentsOfferRevision({
        ...base,
        panelIsOpen: true,
        previousSubagentsKey: "a1",
        nextSubagentsKey: "a1,a2",
        activeSubagentsKey: "a1,a2",
      }),
    ).toBe(1);
    expect(
      resolveProactiveSubagentsOfferRevision({
        ...base,
        previousSubagentsKey: "a1",
        nextSubagentsKey: "a1,a2",
        activeSubagentsKey: "a1,a2",
      }),
    ).toBe(2);
  });
});

describe("deriveProactiveSubagentsKey", () => {
  it("excludes workflow member threads and idle descendants while tracking active nested children", () => {
    const workflowId = NodeId.make("wf-1");
    const memberId = ThreadId.make("member-1");
    expect(
      deriveProactiveSubagentsKey({
        subagents: [
          {
            id: workflowId,
            childThreadId: null,
            status: "running",
            workflow: {
              name: "Review",
              phases: [],
              agents: [{ index: 0, label: "Auditor", state: "running", childThreadId: memberId }],
            },
          },
        ],
        childSubagentShells: [
          { id: memberId, status: "running", activityRunStatus: "running" },
          { id: ThreadId.make("grandchild-idle"), status: "completed", activityRunStatus: null },
        ],
      }),
    ).toEqual({ key: "wf-1", activeKey: "wf-1" });
    expect(
      deriveProactiveSubagentsKey({
        subagents: [
          { id: workflowId, childThreadId: null, status: "running", workflow: undefined },
        ],
        childSubagentShells: [
          {
            id: ThreadId.make("grandchild-active"),
            status: "running",
            activityRunStatus: "running",
          },
        ],
      }),
    ).toEqual({ key: "thread:grandchild-active,wf-1", activeKey: "thread:grandchild-active,wf-1" });
  });

  it("groups follow-ups with their child's spawn record so they do not look like new subagents", () => {
    const childThreadId = ThreadId.make("child-1");
    const remoteChild = {
      environmentId: EnvironmentId.make("env-remote"),
      threadId: ThreadId.make("remote-thread"),
      label: "Remote",
    };
    const spawned = deriveProactiveSubagentsKey({
      subagents: [
        { id: NodeId.make("task-1"), childThreadId, status: "completed", workflow: undefined },
        {
          id: NodeId.make("remote-1"),
          childThreadId: null,
          remoteChild,
          status: "completed",
          workflow: undefined,
        },
      ],
      childSubagentShells: [],
    });
    const followedUp = deriveProactiveSubagentsKey({
      subagents: [
        { id: NodeId.make("task-1"), childThreadId, status: "completed", workflow: undefined },
        { id: NodeId.make("task-2"), childThreadId, status: "running", workflow: undefined },
        {
          id: NodeId.make("remote-1"),
          childThreadId: null,
          remoteChild,
          status: "completed",
          workflow: undefined,
        },
        {
          id: NodeId.make("remote-2"),
          childThreadId: null,
          remoteChild,
          status: "completed",
          workflow: undefined,
        },
      ],
      childSubagentShells: [],
    });
    expect(spawned.key).toBe("remote-1|remote:env-remote:remote-thread,task-1|thread:child-1");
    expect(followedUp).toEqual({
      key: "remote-1|remote-2|remote:env-remote:remote-thread,task-1|task-2|thread:child-1",
      activeKey: "task-1|task-2|thread:child-1",
    });
  });
});

describe("reconcileProjectedSubagent", () => {
  const settledAgent = {
    id: "agent-1",
    title: "Metrics Reviewer",
    model: "gemini-4-neon",
    status: "completed" as const,
    progress: null,
    result: "All metrics verified",
    error: null,
    startedAt: "2026-03-29T00:00:01.000Z",
    completedAt: "2026-03-29T00:00:10.000Z",
    updatedAt: "2026-03-29T00:00:10.000Z",
  };
  it("keeps same-run results and reconciles queued follow-up runs", () => {
    expect(
      reconcileProjectedSubagent(settledAgent, {
        status: "completed",
        latestRunRequestedAt: DateTime.makeUnsafe("2026-03-29T00:00:00.000Z"),
        latestRunStartedAt: DateTime.makeUnsafe("2026-03-29T00:00:01.000Z"),
        latestRunCompletedAt: DateTime.makeUnsafe("2026-03-29T00:00:10.500Z"),
      }),
    ).toBe(settledAgent);
    const reconciled = reconcileProjectedSubagent(settledAgent, {
      status: "completed",
      latestRunRequestedAt: DateTime.makeUnsafe("2026-03-29T00:00:09.000Z"),
      latestRunStartedAt: DateTime.makeUnsafe("2026-03-29T00:00:12.000Z"),
      latestRunCompletedAt: DateTime.makeUnsafe("2026-03-29T00:00:20.000Z"),
    });
    expect(reconciled?.startedAt).toBe("2026-03-29T00:00:12.000Z");
    expect(reconciled?.completedAt).toBe("2026-03-29T00:00:20.000Z");
    expect(reconciled?.result).toBeNull();
  });
});
