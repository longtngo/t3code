import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  type IdleCompactionMode,
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { HttpClient } from "effect/http";

import * as BackgroundPolicy from "../../background/BackgroundPolicy.ts";
import * as ServerConfig from "../../config.ts";
import * as ClaudeAdapter from "../../orchestration-v2/Adapters/ClaudeAdapter.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { ProviderAdapterRuntimePolicy } from "@t3tools/provider-core/server/ProviderAdapter";
import * as ServerSettings from "../../serverSettings.ts";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as ResetCreditCoordinator from "../resetCreditCoordinator.ts";
import * as ModelManifest from "../ModelManifest.ts";
import * as ProviderHostLive from "../ProviderHostLive.ts";
import * as ProviderInstallationGate from "../ProviderInstallationGate.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import { ClaudeDriver } from "./ClaudeDriver.ts";

// FORK: the environment-wide idle compaction mode must reach the driver-built
// adapter that answers Claude Code's resume question.
describe("ClaudeDriver idle compaction wiring", () => {
  const driverLayer = (idleCompaction: IdleCompactionMode) =>
    ProviderHostLive.layer.pipe(Layer.provideMerge(driverDeps(idleCompaction)));
  const driverDeps = (idleCompaction: IdleCompactionMode) =>
    ServerConfig.layerTest(process.cwd(), { prefix: "t3-claude-driver-idle-compaction-" }).pipe(
      Layer.provideMerge(NodeServices.layer),
      Layer.provideMerge(IdAllocator.layer),
      Layer.provideMerge(NodeCrypto.layer),
      Layer.provideMerge(McpProviderSessions.layer),
      Layer.provideMerge(ProviderLatestVersions.layer),
      Layer.provideMerge(Layer.mock(ServerSecretStore.ServerSecretStore)({})),
      Layer.provideMerge(
        Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
          getEnvironmentId: Effect.succeed(
            EnvironmentId.make("00000000-0000-4000-8000-000000000001"),
          ),
        }),
      ),
      Layer.provideMerge(ServerSettings.layerTest({ idleCompaction })),
      Layer.provideMerge(
        Layer.mock(BackgroundPolicy.BackgroundPolicy)({
          shouldRunScopeWork: () => Effect.succeed(false),
        }),
      ),
      Layer.provideMerge(
        Layer.succeed(
          ProviderEventLoggers.ProviderEventLoggers,
          ProviderEventLoggers.NoOpProviderEventLoggers,
        ),
      ),
      Layer.provideMerge(
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make(() => Effect.die("This test makes no HTTP request")),
        ),
      ),
      Layer.provideMerge(ModelManifest.layerTest),
      Layer.provideMerge(ResetCreditCoordinator.layerTest),
      Layer.provideMerge(ProviderInstallationGate.layer),
    );

  // The answer the driver-built adapter gives a resume question, or "asked".
  const resumeAnswer = Effect.fnUntraced(function* () {
    let options: ClaudeAdapter.ClaudeAgentSdkQueryOptions | undefined;
    const instanceId = ProviderInstanceId.make("claude-offer");
    const instance = yield* ClaudeDriver.create({
      instanceId,
      displayName: undefined,
      accentColor: undefined,
      enabled: true,
      environment: [],
      config: ClaudeDriver.defaultConfig(),
    }).pipe(
      Effect.provideService(ClaudeAdapter.ClaudeAgentSdkQueryRunner, {
        allocateSessionId: Effect.succeed("native-claude-offer"),
        open: (input) =>
          Effect.sync(() => {
            options = input.options;
            return {
              messages: Stream.never,
              offer: () => Effect.void,
              setModel: () => Effect.void,
              hasListeningServer: Effect.succeed(false),
              setPermissionMode: () => Effect.void,
              applyFlagSettings: () => Effect.void,
              renameSession: () => Effect.void,
              interrupt: Effect.void,
              stopTask: () => Effect.void,
              backgroundTasks: () => Effect.succeed(false),
              mcpServerStatus: Effect.succeed([]),
              readMcpResource: () => Effect.die("unexpected MCP resource read"),
              callMcpTool: () => Effect.die("unexpected MCP tool call"),
              mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
              mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
              reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
              listPermissionRules: Effect.die("unexpected permission rules read"),
              close: Effect.void,
            };
          }),
        forkSession: () => Effect.die("unused forkSession"),
        subagentLaunchToolUseId: () => Effect.succeed(null),
        subagentModel: () => Effect.succeed(null),
        assertComplete: Effect.void,
      }),
    );
    const threadId = ThreadId.make("thread-claude-offer");
    const modelSelection = { instanceId, model: "claude-sonnet-4-6" };
    const runtimePolicy = ProviderAdapterRuntimePolicy.make({
      runtimeMode: "full-access",
      interactionMode: "default",
      cwd: process.cwd(),
    });
    const runtime = yield* instance.orchestrationAdapter.openSession({
      threadId,
      providerSessionId: ProviderSessionId.make("provider-session-claude-offer"),
      modelSelection,
      runtimePolicy,
    });
    const asked = yield* Deferred.make<"asked">();
    yield* runtime.events.pipe(
      Stream.runForEach((event) =>
        event.type === "runtime_request.updated" ? Deferred.succeed(asked, "asked") : Effect.void,
      ),
      Effect.forkScoped,
    );
    const providerThread = yield* runtime.ensureThread({ threadId, modelSelection, runtimePolicy });
    const now = yield* DateTime.now;
    yield* runtime.startTurn({
      appThread: {
        createdBy: "user",
        creationSource: "web",
        id: threadId,
        projectId: ProjectId.make("project-claude-offer"),
        title: "Claude offer",
        providerInstanceId: instanceId,
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        activeProviderThreadId: providerThread.id,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      },
      threadId,
      runId: RunId.make("run-claude-offer"),
      runOrdinal: 1,
      providerTurnOrdinal: 1,
      attemptId: RunAttemptId.make("attempt-claude-offer"),
      rootNodeId: NodeId.make("node-claude-offer"),
      providerThread,
      message: {
        createdBy: "user",
        creationSource: "web",
        messageId: MessageId.make("message-claude-offer"),
        text: "Go.",
        attachments: [],
      },
      modelSelection,
      runtimePolicy,
    });
    const onUserDialog = options?.onUserDialog;
    if (onUserDialog === undefined) return yield* Effect.die("The query opened no dialog handler");
    // The inner scope's close aborts the dialog, which releases a pending answer.
    const { settled, answer } = yield* Effect.scoped(
      Effect.gen(function* () {
        const signal = yield* Effect.abortSignal;
        const answer = onUserDialog(
          {
            dialogKind: "resume_return",
            payload: { sessionAgeMinutes: 120, estimatedTokens: 400_000 },
          } as never,
          { signal, requestId: "dialog-claude-offer" } as never,
        );
        // An offered question becomes a pending runtime request; an auto-answer settles.
        const settled = yield* Effect.raceFirst(
          Effect.promise(() => answer),
          Deferred.await(asked),
        );
        return { settled, answer };
      }),
    );
    yield* Effect.promise(() => answer.catch(() => undefined));
    return settled;
  });

  it.effect("answers the resume question itself when idle compaction is off", () =>
    Effect.scoped(resumeAnswer().pipe(Effect.provide(driverLayer("off")))).pipe(
      Effect.map((settled) =>
        expect(settled).toEqual({ behavior: "completed", result: "continue" }),
      ),
    ),
  );

  it.effect("asks the user when idle compaction is on return", () =>
    Effect.scoped(resumeAnswer().pipe(Effect.provide(driverLayer("onReturn")))).pipe(
      Effect.map((settled) => expect(settled).toBe("asked")),
    ),
  );
});
