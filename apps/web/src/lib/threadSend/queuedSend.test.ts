import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
  type EnvironmentContextRecord,
  type ResponseContextRecord,
  type ThreadContextRecord,
  type ServerProvider,
} from "@t3tools/contracts";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { createModelSelection } from "@t3tools/shared/model";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { executeQueuedSend, type QueuedSendCommands } from "./executeQueuedSend";
import { terminalContextReference } from "../composerContextRecords";
import { formatInlineContextReference } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import type { TerminalContextDraft } from "../terminalContext";
import {
  planQueuedSend,
  queuedSendInstanceId,
  queuedSendTitle,
  type QueuedSendSnapshot,
} from "./queuedSend";

const env = EnvironmentId.make("env-1");
const threadId = ThreadId.make("thread-1");
const projectId = ProjectId.make("project-1");
const threadRef = scopeThreadRef(env, threadId);
const draftId = DraftId.make("draft-1");
const codex = ProviderInstanceId.make("codex");

const provider: ServerProvider = {
  instanceId: codex,
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models: [
    { slug: "gpt-5.5", name: "gpt-5.5", isCustom: false, capabilities: {} },
    { slug: "gpt-5.4", name: "gpt-5.4", isCustom: false, capabilities: {} },
  ],
  slashCommands: [],
  skills: [],
} as ServerProvider;

function shell(overrides: Partial<EnvironmentThreadShell> = {}): EnvironmentThreadShell {
  return {
    environmentId: env,
    id: threadId,
    projectId,
    title: "Thread",
    modelSelection: createModelSelection(codex, "gpt-5.5"),
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    latestTurn: null,
    createdAt: "2026-09-13T10:00:00.000Z",
    updatedAt: "2026-09-13T10:00:00.000Z",
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    session: null,
    latestUserMessageAt: "2026-09-13T10:00:00.000Z",
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    pullRequests: [],
    ...overrides,
  } as EnvironmentThreadShell;
}

function serverSnapshot(overrides: Partial<QueuedSendSnapshot> = {}): QueuedSendSnapshot {
  return {
    environmentId: env,
    threadId,
    draftId: null,
    draft: useComposerDraftStore.getState().getComposerDraft(threadRef),
    draftSession: null,
    shell: shell(),
    project: { id: projectId, workspaceRoot: "/repo", defaultModelSelection: null },
    providers: [provider],
    settings: DEFAULT_UNIFIED_SETTINGS,
    environmentConnected: true,
    currentGitBranch: null,
    loadBalancingEnabled: false,
    draftWorkPending: false,
    randomHex: () => "abcd",
    ...overrides,
  };
}

function draftSnapshot(overrides: Partial<QueuedSendSnapshot> = {}): QueuedSendSnapshot {
  const store = useComposerDraftStore.getState();
  return serverSnapshot({
    draftId,
    draft: store.getComposerDraft(draftId),
    draftSession: store.getDraftSession(draftId),
    shell: null,
    ...overrides,
  });
}

function recordingCommands(options: { failStart?: boolean } = {}) {
  const calls: Array<{ command: string; value: unknown }> = [];
  const ok = (command: string) => async (value: unknown) => {
    calls.push({ command, value });
    return AsyncResult.success(undefined);
  };
  const commands: QueuedSendCommands = {
    updateThreadMetadata: ok("updateThreadMetadata"),
    setThreadRuntimeMode: ok("setThreadRuntimeMode"),
    setThreadInteractionMode: ok("setThreadInteractionMode"),
    startThreadTurn: async (value) => {
      calls.push({ command: "startThreadTurn", value });
      return options.failStart
        ? AsyncResult.failure(Cause.fail(new Error("provider exploded")))
        : AsyncResult.success(undefined);
    },
  } as QueuedSendCommands;
  return { calls, commands };
}

const ids = {
  messageId: MessageId.make("message-1"),
  now: () => "2026-09-13T12:00:00.000Z",
  newThreadId: () => ThreadId.make("thread-rotated"),
};

const reply = {
  version: 1,
  kind: "response",
  contextId: "ctx-response-1",
  label: "Earlier answer",
  itemId: TurnItemId.make("item-1"),
  citation: {
    version: 1,
    environmentId: env,
    threadId,
    messageId: MessageId.make("message-0"),
    text: "Earlier answer",
    start: 0,
    end: 14,
    prefix: "",
    suffix: "",
  },
} as ResponseContextRecord;
const machine = {
  version: 1,
  kind: "environment",
  contextId: "ctx-environment-1",
  label: "Other machine",
  environmentId: EnvironmentId.make("env-2"),
} as EnvironmentContextRecord;

describe("planQueuedSend", () => {
  beforeEach(() => {
    useComposerDraftStore.setState({
      draftsByThreadKey: {},
      draftThreadsByThreadKey: {},
      logicalProjectDraftThreadKeyByLogicalProjectKey: {},
      stickyModelSelectionByProvider: {},
      stickyActiveProvider: null,
    });
  });

  it("an empty draft plans nothing", () => {
    expect(planQueuedSend(serverSnapshot()).kind).toBe("empty");
    useComposerDraftStore.getState().setPrompt(threadRef, "   ");
    expect(planQueuedSend(serverSnapshot()).kind).toBe("empty");
  });

  it("a draft holding only a thread link sends it as context, as Send does", () => {
    const record = {
      version: 1,
      kind: "thread",
      contextId: "ctx-thread-1",
      label: "Other thread",
      environmentId: env,
      threadId: ThreadId.make("thread-other"),
      title: "Other thread",
    } as ThreadContextRecord;
    useComposerDraftStore.getState().setThreadContexts(threadRef, [record]);
    const plan = planQueuedSend(serverSnapshot());
    expect(plan.kind).toBe("send");
    expect(plan.kind === "send" && plan.messageContext?.records).toEqual([record]);
  });

  it("sends a reply and an environment link as Send does", () => {
    const store = useComposerDraftStore.getState();
    store.setPrompt(threadRef, "why?");
    store.setReplyTo(threadRef, reply);
    store.setEnvironmentContexts(threadRef, [machine]);
    const plan = planQueuedSend(serverSnapshot());
    expect(plan.kind).toBe("send");
    if (plan.kind !== "send") return;
    expect(plan.messageContext?.records.map((record) => record.contextId).toSorted()).toEqual([
      machine.contextId,
      reply.contextId,
    ]);
    expect(plan.outgoingMessageText).toContain(reply.contextId);
  });

  it("sends every thread link, and drops an expired terminal chip from the text as Send does", () => {
    const link = (n: number) =>
      ({
        version: 1,
        kind: "thread",
        contextId: `ctx-thread-${n}`,
        label: `Other thread ${n}`,
        environmentId: env,
        threadId: ThreadId.make(`thread-other-${n}`),
        title: `Other thread ${n}`,
      }) as ThreadContextRecord;
    const expired: TerminalContextDraft = {
      id: "t-1",
      threadId,
      createdAt: "2026-09-13T10:00:00.000Z",
      terminalId: "term-1",
      terminalLabel: "Terminal 1",
      lineStart: 1,
      lineEnd: 2,
      text: "",
    };
    const store = useComposerDraftStore.getState();
    store.setThreadContexts(threadRef, [link(1), link(2)]);
    store.setTerminalContexts(threadRef, [expired]);
    const chip = formatInlineContextReference(terminalContextReference(expired));
    store.setPrompt(threadRef, `look ${chip}`);
    const plan = planQueuedSend(serverSnapshot());
    expect(plan.kind).toBe("send");
    if (plan.kind !== "send") return;
    expect(plan.messageContext?.records).toEqual([link(1), link(2)]);
    expect(plan.outgoingMessageText).toBe("look");
  });

  it("keeps a live terminal chip in the queued text", () => {
    const live: TerminalContextDraft = {
      id: "t-2",
      threadId,
      createdAt: "2026-09-13T10:00:00.000Z",
      terminalId: "term-1",
      terminalLabel: "Terminal 1",
      lineStart: 1,
      lineEnd: 2,
      text: "npm test\nok",
    };
    const store = useComposerDraftStore.getState();
    store.setTerminalContexts(threadRef, [live]);
    const chip = formatInlineContextReference(terminalContextReference(live));
    store.setPrompt(threadRef, `look ${chip}`);
    const plan = planQueuedSend(serverSnapshot());
    expect(plan.kind === "send" && plan.outgoingMessageText).toContain(chip);
  });

  it("a follow-up sends the draft text with the thread's provider and no bootstrap", () => {
    useComposerDraftStore.getState().setPrompt(threadRef, "run the tests");
    const plan = planQueuedSend(serverSnapshot());
    expect(plan).toMatchObject({
      kind: "send",
      isLocalDraftThread: false,
      outgoingMessageText: "run the tests",
      bootstrap: undefined,
      runtimeMode: "full-access",
      interactionMode: "default",
    });
    expect(plan.kind === "send" && plan.modelSelection.model).toBe("gpt-5.5");
  });

  it("refuses what Send handles with UI, and says why", () => {
    const store = useComposerDraftStore.getState();
    store.setPrompt(threadRef, "hello");
    const reason = (snapshot: QueuedSendSnapshot) => {
      const plan = planQueuedSend(snapshot);
      return plan.kind === "refused" ? plan.reason : plan.kind;
    };
    expect(reason(serverSnapshot({ environmentConnected: false }))).toMatch(/not connected/);
    expect(reason(serverSnapshot({ shell: shell({ hasPendingUserInput: true }) }))).toMatch(
      /waiting on an answer/,
    );
    expect(reason(serverSnapshot({ shell: shell({ latestUserMessageAt: null }) }))).toMatch(
      /no messages/,
    );
    expect(reason(serverSnapshot({ draftWorkPending: true }))).toMatch(/unfinished pasted/);
    expect(reason(serverSnapshot({ providers: null }))).toMatch(/not loaded/);
    expect(reason(serverSnapshot({ providers: [] }))).toMatch(/No provider/);
    expect(reason(serverSnapshot({ project: null }))).toMatch(/project/);
    expect(reason(serverSnapshot({ shell: null }))).toMatch(/no longer available/);

    for (const command of ["/usage-limits", "/fork", "/clear", "/side look into it", "/btw hi"]) {
      store.setPrompt(threadRef, command);
      expect(reason(serverSnapshot()), command).toMatch(/command/);
    }
  });

  it("a new-thread draft creates its thread from the draft session", () => {
    const store = useComposerDraftStore.getState();
    store.setProjectDraftThreadId(scopeProjectRef(env, projectId), draftId, {
      threadId,
      branch: "main",
      worktreePath: null,
      createdAt: "2026-09-13T09:00:00.000Z",
      envMode: "local",
      runtimeMode: "approval-required",
      interactionMode: "default",
    });
    store.setPrompt(draftId, "start here");
    const plan = planQueuedSend(draftSnapshot());
    expect(plan).toMatchObject({
      kind: "send",
      isLocalDraftThread: true,
      runtimeMode: "approval-required",
      bootstrap: {
        createThread: {
          projectId,
          title: "start here",
          branch: "main",
          createdAt: "2026-09-13T09:00:00.000Z",
        },
      },
    });
  });
});

describe("queuedSendInstanceId", () => {
  beforeEach(() => {
    useComposerDraftStore.setState({ draftsByThreadKey: {}, draftThreadsByThreadKey: {} });
  });

  it("is the provider instance the send would run on, null when it would not send", () => {
    const personal = ProviderInstanceId.make("codex_personal");
    const providers = [provider, { ...provider, instanceId: personal }];
    const settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: { [personal]: { driver: "codex", enabled: true } },
    } as typeof DEFAULT_UNIFIED_SETTINGS;
    const onPersonal = shell({ modelSelection: createModelSelection(personal, "gpt-5.5") });
    const personalSnapshot = () => serverSnapshot({ providers, settings, shell: onPersonal });
    expect(queuedSendInstanceId(personalSnapshot())).toBeNull();
    useComposerDraftStore.getState().setPrompt(threadRef, "run the tests");
    expect(queuedSendInstanceId(personalSnapshot())).toBe(personal);
    expect(queuedSendInstanceId(serverSnapshot({ providers }))).toBe(codex);
    expect(queuedSendInstanceId(serverSnapshot({ environmentConnected: false }))).toBeNull();
  });
});

describe("executeQueuedSend", () => {
  beforeEach(() => {
    useComposerDraftStore.setState({
      draftsByThreadKey: {},
      draftThreadsByThreadKey: {},
      logicalProjectDraftThreadKeyByLogicalProjectKey: {},
      stickyModelSelectionByProvider: {},
      stickyActiveProvider: null,
    });
  });

  it("starts the turn, clears the draft, and aligns changed thread settings first", async () => {
    const store = useComposerDraftStore.getState();
    store.setPrompt(threadRef, "run the tests");
    store.setRuntimeMode(threadRef, "approval-required");
    const snapshot = serverSnapshot();
    const { calls, commands } = recordingCommands();

    const outcome = await executeQueuedSend(snapshot, planQueuedSend(snapshot), commands, ids);

    expect(outcome).toEqual({ kind: "sent" });
    expect(calls.map((call) => call.command)).toEqual(["setThreadRuntimeMode", "startThreadTurn"]);
    expect(calls[1]?.value).toMatchObject({
      environmentId: env,
      input: {
        threadId,
        message: { messageId: "message-1", role: "user", text: "run the tests", attachments: [] },
        runtimeMode: "approval-required",
      },
    });
    expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt ?? "").toBe("");
  });

  it("a local checkout that moved off the thread's branch moves the thread with it", async () => {
    useComposerDraftStore.getState().setPrompt(threadRef, "run the tests");
    const snapshot = serverSnapshot({
      shell: shell({ branch: "feature/old" }),
      currentGitBranch: "feature/new",
    });
    const worktree = serverSnapshot({
      shell: shell({ branch: "feature/old", worktreePath: "/wt" }),
      currentGitBranch: "feature/new",
    });
    const worktreePlan = planQueuedSend(worktree);
    expect(worktreePlan).toMatchObject({ kind: "send", persistBranch: null });
    const { calls, commands } = recordingCommands();

    await executeQueuedSend(snapshot, planQueuedSend(snapshot), commands, ids);

    expect(calls[0]).toMatchObject({
      command: "updateThreadMetadata",
      value: { input: { threadId, branch: "feature/new" } },
    });
  });

  it("a failed start puts the draft back and reports the error", async () => {
    useComposerDraftStore.getState().setPrompt(threadRef, "run the tests");
    const snapshot = serverSnapshot();
    const { commands } = recordingCommands({ failStart: true });

    const outcome = await executeQueuedSend(snapshot, planQueuedSend(snapshot), commands, ids);

    expect(outcome).toEqual({ kind: "failed", message: "provider exploded" });
    expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt).toBe(
      "run the tests",
    );
  });

  it("a failed start gives a thread link back with the draft", async () => {
    const record = {
      version: 1,
      kind: "thread",
      contextId: "ctx-thread-1",
      label: "Other thread",
      environmentId: env,
      threadId: ThreadId.make("thread-other"),
      title: "Other thread",
    } as ThreadContextRecord;
    useComposerDraftStore.getState().setThreadContexts(threadRef, [record]);
    const snapshot = serverSnapshot();
    const { commands } = recordingCommands({ failStart: true });

    await executeQueuedSend(snapshot, planQueuedSend(snapshot), commands, ids);

    const restored = useComposerDraftStore.getState().getComposerDraft(threadRef);
    expect(restored?.threadContexts).toEqual([record]);
    expect(restored?.prompt).toBe(snapshot.draft?.prompt);
  });

  it("a failed start gives a reply and an environment link back with the draft", async () => {
    const store = useComposerDraftStore.getState();
    store.setPrompt(threadRef, "why?");
    store.setReplyTo(threadRef, reply);
    store.setEnvironmentContexts(threadRef, [machine]);
    const snapshot = serverSnapshot();
    const { commands } = recordingCommands({ failStart: true });

    await executeQueuedSend(snapshot, planQueuedSend(snapshot), commands, ids);

    const restored = useComposerDraftStore.getState().getComposerDraft(threadRef);
    expect(restored?.replyTo).toEqual(reply);
    expect(restored?.environmentContexts).toEqual([machine]);
    expect(restored?.prompt).toBe(snapshot.draft?.prompt);
  });

  it("a failed start keeps a thread link added while it was in flight", async () => {
    const link = (n: number) =>
      ({
        version: 1,
        kind: "thread",
        contextId: `ctx-thread-${n}`,
        label: `Other thread ${n}`,
        environmentId: env,
        threadId: ThreadId.make(`thread-other-${n}`),
        title: `Other thread ${n}`,
      }) as ThreadContextRecord;
    useComposerDraftStore.getState().setPrompt(threadRef, "run the tests");
    const snapshot = serverSnapshot();
    const { commands } = recordingCommands({ failStart: true });
    const start = commands.startThreadTurn;
    // A link pasted with no text (appendReference: false) while the send is out.
    commands.startThreadTurn = async (value) => {
      useComposerDraftStore
        .getState()
        .addThreadContexts(threadRef, [link(2)], { appendReference: false });
      return start(value);
    };

    await executeQueuedSend(snapshot, planQueuedSend(snapshot), commands, ids);

    const current = useComposerDraftStore.getState().getComposerDraft(threadRef);
    expect(current?.threadContexts).toEqual([link(2)]);
    expect(current?.prompt).toBe("");
  });

  it("a sent draft is marked promoted so its row leaves Not started", async () => {
    const store = useComposerDraftStore.getState();
    store.setProjectDraftThreadId(scopeProjectRef(env, projectId), draftId, {
      threadId,
      createdAt: "2026-09-13T09:00:00.000Z",
      envMode: "local",
    });
    store.setPrompt(draftId, "start here");
    const snapshot = draftSnapshot();
    const { calls, commands } = recordingCommands();

    const outcome = await executeQueuedSend(snapshot, planQueuedSend(snapshot), commands, ids);

    expect(outcome).toEqual({ kind: "sent" });
    expect(calls.map((call) => call.command)).toEqual(["startThreadTurn"]);
    expect(useComposerDraftStore.getState().getDraftSession(draftId)?.promotedTo).toEqual(
      threadRef,
    );
  });

  it("an empty or refused plan dispatches nothing", async () => {
    const { calls, commands } = recordingCommands();
    expect(await executeQueuedSend(serverSnapshot(), { kind: "empty" }, commands, ids)).toEqual({
      kind: "empty",
    });
    expect(calls).toEqual([]);
  });
});

describe("queuedSendTitle", () => {
  const titled = (draft: object) =>
    queuedSendTitle(
      serverSnapshot({
        shell: null,
        draft: {
          prompt: "",
          images: [],
          files: [],
          terminalContexts: [],
          reviewComments: [],
          previewAnnotations: [],
          ...draft,
        } as never,
      }),
    );
  const chip: TerminalContextDraft = {
    id: "t-1",
    threadId,
    createdAt: "2026-09-13T10:00:00.000Z",
    terminalId: "term-1",
    terminalLabel: "Terminal 1",
    lineStart: 1,
    lineEnd: 2,
    text: "npm test",
  };

  it("names a draft with no text by its first attachment or chip, as the composer does", () => {
    expect([
      titled({ images: [{ name: "shot.png" }], files: [{ name: "notes.txt" }] }),
      titled({ files: [{ name: "notes.txt" }] }),
      titled({ terminalContexts: [chip] }),
      titled({
        reviewComments: [
          { sectionId: "files", diff: "", filePath: "src/app.ts", rangeLabel: "+3 to +5" },
        ],
      }),
      titled({ prompt: "fix it", images: [{ name: "shot.png" }] }),
      titled({}),
    ]).toEqual([
      "Image: shot.png",
      "File: notes.txt",
      "Terminal 1 lines 1-2",
      "Review: app.ts L3 to L5",
      "fix it",
      "New thread",
    ]);
  });

  it("names a thread the server has by its title", () => {
    expect(queuedSendTitle(serverSnapshot())).toBe("Thread");
  });
});
