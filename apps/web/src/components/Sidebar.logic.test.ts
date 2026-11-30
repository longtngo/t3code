import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { isThreadWorking as isSidebarThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import * as DateTime from "effect/DateTime";
import { deriveActiveWorkStartedAt } from "../session-logic.ts";
import { describe, expect, it } from "vite-plus/test";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import {
  countSidebarThreads,
  ADD_PROJECT_SCOPE_ITEM_VALUE,
  filterSidebarProjectScopeItems,
  filterSidebarV2VisibleThreads,
  shouldCreateNewThreadInCurrentProject,
  resolveScopedNewThreadProjectRef,
  deleteSelectedThreadEntries,
  getFallbackThreadIdAfterDelete,
  hasUnseenCompletion,
  orderItemsByPreferredIds,
  pinOrderKeyBetween,
  resolveSidebarSweepKeys,
  resolveSidebarRowStatus,
  resolveSidebarThreadStatus,
  resolveThreadStatusPill,
  resolveWindowTitleThreadStatus,
  resolveWorkingStartedAt,
  searchSidebarThreads,
  shouldRecedeSidebarThread,
  sortInboxThreadsByReturn,
  resolveSidebarDropTarget,
  planSidebarThreadDrop,
  resolveSidebarReorderableThreadKeys,
  sortPinnedThreadsForSidebar,
  sortScopedProjectsForSidebar,
  sortSidebarV2ProjectGroups,
  shouldNavigateAfterThreadPark,
  type SidebarListItem,
  type SidebarListMarker,
  type SidebarSection,
  resolveSidebarDropVerb,
  withQueuedRow,
  isSidebarDragCandidate,
  routeSidebarDragEnd,
  sidebarDragListItems,
  sidebarDragLostItsRow,
  type SidebarDragOrigin,
  type SidebarThreadDropPlan,
  applySidebarThreadDrop,
  sidebarListItemId,
  sidebarMarkerId,
  sortThreadsForSidebar,
  toggleSidebarDraftQueue,
  groupSidebarThreadsByProject,
  resolveSidebarFolderDot,
  sidebarFolderExpansionKeys,
  withoutRemovedCheckout,
} from "./Sidebar.logic";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  activeThreadSortKey,
  sortActiveThreadsByOrderKey,
  sortPinnedThreadsByOrderKey,
} from "@t3tools/client-runtime/state/thread-sort";
import { resolveProjectExpanded } from "../uiStateStore";
import { threadSearchMatchKey } from "@t3tools/client-runtime/state/thread-search";
import { sortSettledThreads } from "@t3tools/client-runtime/state/thread-sort";
import { EnvironmentId, ProjectId, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";

import {
  DEFAULT_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  type Project,
  type SidebarThreadSummary,
  type Thread,
} from "../types";
import { makeThreadFixture, type ThreadFixtureOverrides } from "../test-fixtures";
import {
  completeSidebarRouteReveal,
  pendingSidebarRouteReveal,
  resolveSidebarRouteReveal,
} from "./sidebar/routeReveal";

const localEnvironmentId = EnvironmentId.make("environment-local");

describe("countSidebarThreads", () => {
  it("counts custom section members, so a sidebar whose threads are all filed is not empty", () => {
    expect(
      countSidebarThreads({
        lists: [[], [], []],
        customThreads: new Map([["focus", ["t1", "t2"]]]),
      }),
    ).toBe(2);
    expect(countSidebarThreads({ lists: [["a"], []], customThreads: new Map() })).toBe(1);
    expect(countSidebarThreads({ lists: [[]], customThreads: new Map([["focus", []]]) })).toBe(0);
  });
});

describe("deleteSelectedThreadEntries", () => {
  const entries = [{ threadKey: "one" }, { threadKey: "two" }, { threadKey: "three" }] as const;
  const success = AsyncResult.success(undefined);
  const failure = AsyncResult.failure(Cause.fail(new Error("Delete failed")));
  const interrupted = AsyncResult.failure(Cause.interrupt());

  it("waits for each delete and excludes only earlier successes from worktree checks", async () => {
    let resolveDelete!: (result: typeof success) => void;
    const pendingDelete = new Promise<typeof success>((resolve) => {
      resolveDelete = resolve;
    });
    const worktreeChecks: { threadKey: string; deletedThreadKeys: string[] }[] = [];
    const deletion = deleteSelectedThreadEntries({
      entries,
      delete: async ({ threadKey }, deletedThreadKeys) => {
        worktreeChecks.push({ threadKey, deletedThreadKeys: [...deletedThreadKeys] });
        return threadKey === "one" ? pendingDelete : success;
      },
    });

    expect(worktreeChecks).toEqual([{ threadKey: "one", deletedThreadKeys: [] }]);
    resolveDelete(success);
    const outcome = await deletion;

    expect(worktreeChecks).toEqual([
      { threadKey: "one", deletedThreadKeys: [] },
      { threadKey: "two", deletedThreadKeys: ["one"] },
      { threadKey: "three", deletedThreadKeys: ["one", "two"] },
    ]);
    expect(outcome).toEqual({
      deletedThreadKeys: new Set(["one", "two", "three"]),
      firstFailure: null,
    });
  });

  it("continues after ordinary failures and keeps the first failure", async () => {
    const laterFailure = AsyncResult.failure(Cause.fail(new Error("Later failure")));
    const deletedKeysAtLastEntry: string[][] = [];
    const outcome = await deleteSelectedThreadEntries({
      entries: [...entries, { threadKey: "four" }],
      delete: async ({ threadKey }, deletedThreadKeys) => {
        if (threadKey === "one") return failure;
        if (threadKey === "three") return laterFailure;
        if (threadKey === "four") deletedKeysAtLastEntry.push([...deletedThreadKeys]);
        return success;
      },
    });

    expect(deletedKeysAtLastEntry).toEqual([["two"]]);
    expect(outcome).toEqual({
      deletedThreadKeys: new Set(["two", "four"]),
      firstFailure: failure,
    });
  });

  it.each([
    { firstResult: success, deletedThreadKeys: new Set(["one"]), firstFailure: null },
    { firstResult: failure, deletedThreadKeys: new Set<string>(), firstFailure: failure },
  ])("stops on interruption and preserves earlier results %#", async (testCase) => {
    const attemptedThreadKeys: string[] = [];
    const outcome = await deleteSelectedThreadEntries({
      entries,
      delete: async ({ threadKey }) => {
        attemptedThreadKeys.push(threadKey);
        return threadKey === "one" ? testCase.firstResult : interrupted;
      },
    });

    expect(attemptedThreadKeys).toEqual(["one", "two"]);
    expect(outcome).toEqual({
      deletedThreadKeys: testCase.deletedThreadKeys,
      firstFailure: testCase.firstFailure,
    });
  });
});

function makeLatestRun(overrides?: {
  completedAt?: string | null;
  startedAt?: string | null;
}): NonNullable<Thread["latestRun"]> {
  return {
    runId: "turn-1" as never,
    status: "completed",
    assistantMessageId: null,
    requestedAt: "2026-03-09T10:00:00.000Z",
    startedAt:
      overrides?.startedAt !== undefined ? overrides.startedAt : "2026-03-09T10:00:00.000Z",
    completedAt:
      overrides?.completedAt !== undefined ? overrides.completedAt : "2026-03-09T10:05:00.000Z",
  };
}

describe("withoutRemovedCheckout", () => {
  const worktree = { branch: "t3/task", worktreePath: "/worktrees/task" };
  const local = { branch: "main", worktreePath: null };
  const removed = { branch: null, worktreePath: null };
  const tracking = { trackedFolders: [{ path: "/work/wrapper/api" }] };

  it.each([
    {
      why: "status still loading",
      thread: worktree,
      isRepo: undefined,
      project: null,
      to: worktree,
    },
    { why: "a live checkout", thread: worktree, isRepo: true, project: null, to: worktree },
    { why: "a removed worktree", thread: worktree, isRepo: false, project: null, to: removed },
    {
      why: "a removed worktree of a project tracking nothing",
      thread: worktree,
      isRepo: false,
      project: { trackedFolders: [] },
      to: removed,
    },
    {
      why: "a plain task folder of a project with tracked folders",
      thread: worktree,
      isRepo: false,
      project: tracking,
      to: worktree,
    },
    {
      why: "a local thread whose project folder is not a repository",
      thread: local,
      isRepo: false,
      project: tracking,
      to: removed,
    },
  ])("$why", ({ thread, isRepo, project, to }) => {
    expect(withoutRemovedCheckout(thread, { isRepo }, project)).toEqual(to);
  });
});

describe("orderItemsByPreferredIds", () => {
  it("resolves legacy preference aliases without materializing project state", () => {
    const ordered = orderItemsByPreferredIds({
      items: [
        { id: "physical-a", cwd: "/work/a" },
        { id: "physical-b", cwd: "/work/b" },
        { id: "physical-c", cwd: "/work/c" },
      ],
      preferredIds: ["legacy:/work/c", "legacy:/work/a"],
      getId: (project) => project.id,
      getPreferenceIds: (project) => [project.id, `legacy:${project.cwd}`],
    });

    expect(ordered.map((project) => project.id)).toEqual([
      "physical-c",
      "physical-a",
      "physical-b",
    ]);
  });
});

describe("resolveSidebarThreadStatus", () => {
  const runtime = {
    status: "running" as const,
    activeRunId: null,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: "Codex",
    lastError: null,
    updatedAt: "2026-03-09T10:00:00.000Z",
  };

  const idle = { hasPendingApprovals: false, hasPendingUserInput: false, runtime: null };

  it("prioritizes awaiting input over a running runtime, below approval", () => {
    expect(
      resolveSidebarThreadStatus({
        ...idle,
        hasPendingUserInput: true,
        runtime,
        blockedOnThreadWait: true,
      }),
    ).toBe("input");
    expect(
      resolveSidebarThreadStatus({
        ...idle,
        hasPendingApprovals: true,
        hasPendingUserInput: true,
        blockedOnThreadWait: true,
        runtime,
      }),
    ).toBe("approval");
  });

  it("shows a waiting guest message as a Request, below the agent's own requests", () => {
    expect(resolveSidebarThreadStatus({ ...idle, pendingGuestMessageCount: 1, runtime })).toBe(
      "request",
    );
    expect(
      resolveSidebarThreadStatus({
        ...idle,
        hasPendingUserInput: true,
        pendingGuestMessageCount: 1,
      }),
    ).toBe("input");
  });

  it("keeps usage-limit stops Limited and visible until the thread recovers", () => {
    const limited = {
      ...runtime,
      status: "failed" as const,
      lastError: "Plan limit reached",
      lastErrorClass: "usage_limit" as const,
    };
    expect(resolveSidebarThreadStatus({ ...idle, runtime: limited })).toBe("limited");
    expect(
      resolveSidebarThreadStatus({ ...idle, runtime: { ...limited, status: "running" } }),
    ).toBe("working");
    expect(
      resolveSidebarThreadStatus({ ...idle, runtime: { ...limited, status: "completed" } }),
    ).toBe("ready");
    expect(
      shouldRecedeSidebarThread({
        status: "limited",
        isUnread: false,
        isWoke: false,
        isActive: false,
        isSelected: false,
      }),
    ).toBe(false);
  });

  it("reports worktree setup as preparing, and failed only while the latest run failed", () => {
    expect(
      resolveSidebarThreadStatus({
        ...idle,
        runtime: { ...runtime, status: "preparing" as const },
      }),
    ).toBe("preparing");
    expect(
      resolveSidebarThreadStatus({
        ...idle,
        runtime: { ...runtime, status: "failed" as const, lastError: "boom" },
      }),
    ).toBe("failed");
    expect(
      resolveSidebarThreadStatus({
        ...idle,
        runtime: { ...runtime, status: "completed" as const, lastError: "persisted" },
      }),
    ).toBe("ready");
    expect(
      resolveSidebarThreadStatus({
        ...idle,
        runtime: { ...runtime, status: "idle" as const, lastError: "persisted" },
      }),
    ).toBe("waiting");
  });

  it("titles the window with live work and requests only", () => {
    const cases = [
      [{ ...idle, hasPendingApprovals: true, runtime }, "Needs approval"],
      [{ ...idle, hasPendingUserInput: true }, "Needs your input"],
      [{ ...idle, runtime: { ...runtime, status: "preparing" as const } }, "Working"],
      [{ ...idle, runtime }, "Working"],
      [{ ...idle, runtime, pendingGuestMessageCount: 1 }, "Working"],
      [{ ...idle, runtime, blockedOnThreadWait: true }, "Working"],
      [{ ...idle, runtime: { ...runtime, status: "idle" as const } }, null],
      [{ ...idle, runtime: { ...runtime, status: "failed" as const } }, null],
      [{ ...idle, runtime: { ...runtime, status: "completed" as const } }, null],
      [idle, null],
    ] as const;
    for (const [thread, title] of cases) {
      expect(resolveWindowTitleThreadStatus(thread)).toBe(title);
    }
  });
});

describe("resolveSidebarRowStatus", () => {
  const failedRuntime = {
    status: "failed" as const,
    activeRunId: null,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: "Codex",
    lastError: "Provider turn failed.",
    updatedAt: "2026-03-09T10:05:00.000Z",
  };
  const failed = {
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    interactionMode: "default" as const,
    runtime: failedRuntime,
    latestRun: { ...makeLatestRun(), status: "failed" as const },
  };

  it("settles a failure the user opened to ready, without showing Done", () => {
    expect(resolveSidebarRowStatus({ ...failed, lastVisitedAt: undefined })).toBe("failed");

    const opened = { ...failed, lastVisitedAt: "2026-03-09T10:06:00.000Z" };
    expect(resolveSidebarRowStatus(opened)).toBe("ready");
    expect(hasUnseenCompletion(opened)).toBe(false);
    // A runtime failure without a failed run has no date, so a visit cannot settle it.
    expect(resolveSidebarRowStatus({ ...opened, latestRun: null })).toBe("failed");
  });

  it("does not show a stopped run as an unseen completion", () => {
    for (const status of ["interrupted", "cancelled"] as const) {
      const stopped = {
        ...failed,
        runtime: { ...failedRuntime, status, lastError: null },
        latestRun: { ...makeLatestRun(), status },
        lastVisitedAt: "2026-03-09T10:01:00.000Z",
      };
      expect(hasUnseenCompletion(stopped)).toBe(false);
      expect(resolveThreadStatusPill({ thread: stopped })).toBeNull();
    }
  });
});

describe("searchSidebarThreads", () => {
  const searchThread = (id: string, title: string, latestUserMessageAt: string) => ({
    environmentId: localEnvironmentId,
    id: ThreadId.make(id),
    title,
    branch: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: latestUserMessageAt,
    latestUserMessageAt,
    opens: null,
  });
  const threads = [
    searchThread("thread-1", "Fix workspace search", "2026-10-20T00:00:00.000Z"),
    searchThread("thread-2", "Review providers", "2026-10-22T00:00:00.000Z"),
    searchThread("thread-3", "WORKTREE cleanup", "2026-09-01T00:00:00.000Z"),
    searchThread("thread-4", "Homework notes", "2026-10-22T00:00:00.000Z"),
  ];
  const now = Date.parse("2026-10-23T00:00:00.000Z");
  const contentKeys = (...ids: ReadonlyArray<string>) =>
    new Set(
      ids.map((id) =>
        threadSearchMatchKey({ environmentId: localEnvironmentId, threadId: ThreadId.make(id) }),
      ),
    );

  it("ranks word matches by recent use, then lists message matches once", () => {
    expect(searchSidebarThreads(threads, "work", contentKeys("thread-1", "thread-2"), now)).toEqual(
      {
        titleMatches: [threads[0], threads[2], threads[3]],
        contentMatches: [threads[1]],
      },
    );
  });
});

describe("resolveSidebarDropTarget", () => {
  const thread = (key: string, section: SidebarSection): SidebarListItem => ({
    kind: "thread",
    key,
    section,
  });
  const marker = (marker: SidebarListMarker): SidebarListItem => ({ kind: "marker", marker });
  // Pinned p1 p2 | Active a1 a2 | Snoozed z1 | Settled s1
  const items: readonly SidebarListItem[] = [
    marker("pinned-header"),
    thread("p1", "pinned"),
    thread("p2", "pinned"),
    marker("pinned-divider"),
    thread("a1", "active"),
    thread("a2", "active"),
    marker("snoozed-header"),
    thread("z1", "snoozed"),
    marker("settled-header"),
    thread("s1", "settled"),
  ];
  const resolve = (activeKey: string, overId: string) =>
    resolveSidebarDropTarget(items, activeKey, overId);

  it("resolves a Queue row as if it sat above the shelves", () => {
    const queued = withQueuedRow(items, "q", "active");
    // Moving up lands before the row under the pointer; moving down lands after the header.
    expect(resolveSidebarDropTarget(queued, "q", "a2")).toEqual({
      section: "active",
      pinnedOrder: ["p1", "p2"],
      activeOrder: ["a1", "q", "a2"],
    });
    expect(resolveSidebarDropTarget(queued, "q", "p2")).toEqual({
      section: "pinned",
      pinnedOrder: ["p1", "q", "p2"],
      activeOrder: ["a1", "a2"],
    });
    expect(resolveSidebarDropTarget(queued, "q", sidebarMarkerId("settled-header"))?.section).toBe(
      "settled",
    );
    // Its own slot keeps it in Active: a drop there only unqueues.
    expect(resolveSidebarDropTarget(queued, "q", "q")?.section).toBe("active");
  });

  it("puts a Queue row at the end of a list without shelves", () => {
    const shelfless = items.slice(0, 6);
    expect(withQueuedRow(shelfless, "q", "pinned").at(-1)).toEqual(thread("q", "pinned"));
    expect(resolveSidebarDropTarget(withQueuedRow(shelfless, "q", "pinned"), "q", "a1")).toEqual({
      section: "active",
      pinnedOrder: ["p1", "p2"],
      activeOrder: ["q", "a1", "a2"],
    });
  });

  it("keeps marker-like scoped thread keys draggable", () => {
    const key = "marker:pinned-header";
    const list: SidebarListItem[] = [
      marker("pinned-header"),
      thread(key, "pinned"),
      thread("env:other", "pinned"),
      marker("pinned-divider"),
    ];
    expect(new Set(list.map(sidebarListItemId)).size).toBe(list.length);
    expect(resolveSidebarDropTarget(list, key, "env:other")).toEqual({
      section: "pinned",
      pinnedOrder: ["env:other", key],
      activeOrder: [],
    });
  });

  it("reads the section off the markers above the gap", () => {
    expect(resolve("p1", "a2")).toEqual({
      section: "active",
      pinnedOrder: ["p2"],
      activeOrder: ["a1", "a2", "p1"],
    });
    expect(resolve("a1", "s1")).toEqual({
      section: "settled",
      pinnedOrder: ["p1", "p2"],
      activeOrder: ["a2"],
    });
    expect(resolve("s1", "a1")).toEqual({
      section: "active",
      pinnedOrder: ["p1", "p2"],
      activeOrder: ["s1", "a1", "a2"],
    });
  });

  it("uses arrayMove placement, so a marker hovered from below lands above it", () => {
    // Dragging a1 up onto the divider: the divider shifts down, a1 becomes
    // the last pinned row.
    expect(resolve("a1", sidebarMarkerId("pinned-divider"))).toEqual({
      section: "pinned",
      pinnedOrder: ["p1", "p2", "a1"],
      activeOrder: ["a2"],
    });
    // Dragging p2 down onto the divider: the divider shifts up, p2 is the
    // first inbox row — an unpin.
    expect(resolve("p2", sidebarMarkerId("pinned-divider"))).toEqual({
      section: "active",
      pinnedOrder: ["p1"],
      activeOrder: ["p2", "a1", "a2"],
    });
    // Same on the Settled header: from above it settles; from below the
    // gap lands in whatever is above the header — here the snoozed shelf,
    // which is never a target.
    expect(resolve("a2", sidebarMarkerId("settled-header"))?.section).toBe("settled");
    expect(resolve("s1", sidebarMarkerId("settled-header"))).toBeNull();
  });

  it("reorders inside the pinned block with the dragged row at the over slot", () => {
    expect(resolve("p1", "p2")).toEqual({
      section: "pinned",
      pinnedOrder: ["p2", "p1"],
      activeOrder: ["a1", "a2"],
    });
    expect(resolve("a2", "p1")).toEqual({
      section: "pinned",
      pinnedOrder: ["a2", "p1", "p2"],
      activeOrder: ["a1"],
    });
  });

  it("lands first in Pinned when hovering its permanent header", () => {
    expect(resolve("a2", sidebarMarkerId("pinned-header"))).toEqual({
      section: "pinned",
      pinnedOrder: ["a2", "p1", "p2"],
      activeOrder: ["a1"],
    });
  });

  it("reorders active rows in either direction without changing sections", () => {
    for (const [from, to] of [
      ["a1", "a2"],
      ["a2", "a1"],
    ] as const) {
      expect(resolve(from, to)).toEqual({
        section: "active",
        pinnedOrder: ["p1", "p2"],
        activeOrder: ["a2", "a1"],
      });
    }
  });

  it("never lands in the snoozed shelf", () => {
    expect(resolve("a1", "z1")).toBeNull();
    expect(resolve("a1", sidebarMarkerId("snoozed-header"))).toBeNull();
  });

  it("lands on a placeholder when the section is otherwise empty", () => {
    const withPlaceholder: readonly SidebarListItem[] = [
      marker("pinned-header"),
      marker("pinned-divider"),
      thread("a1", "active"),
      marker("settled-header"),
      marker("settled-placeholder"),
    ];
    expect(
      resolveSidebarDropTarget(withPlaceholder, "a1", sidebarMarkerId("settled-placeholder")),
    ).toEqual({ section: "settled", pinnedOrder: [], activeOrder: [] });
  });

  it("lands in empty Pinned using its header without an extra placeholder", () => {
    const emptyPinned: readonly SidebarListItem[] = [
      marker("pinned-header"),
      marker("pinned-divider"),
      thread("a1", "active"),
    ];
    expect(resolveSidebarDropTarget(emptyPinned, "a1", sidebarMarkerId("pinned-header"))).toEqual({
      section: "pinned",
      pinnedOrder: ["a1"],
      activeOrder: [],
    });
    expect(resolveSidebarDropTarget(emptyPinned, "a1", sidebarMarkerId("pinned-divider"))).toEqual({
      section: "pinned",
      pinnedOrder: ["a1"],
      activeOrder: [],
    });
  });

  it("rejects ids that are not in the list", () => {
    expect(resolve("a1", "nope")).toBeNull();
    expect(resolve("nope", "a1")).toBeNull();
    expect(resolve(sidebarMarkerId("pinned-divider"), "a1")).toBeNull();
  });
});

describe("planSidebarThreadDrop", () => {
  const pinnedKeysById = new Map<string, string | null>([
    ["p1", "f"],
    ["p2", "m"],
    ["p3", "t"],
  ]);
  const activeKeysById = new Map<string, string | null>([
    ["a1", "f"],
    ["a2", "m"],
    ["a3", "t"],
  ]);
  const plan = (
    overrides: Partial<Omit<Parameters<typeof planSidebarThreadDrop>[0], "target">> & {
      activeKey: string;
      activeSection: "pinned" | "active" | "snoozed" | "settled";
      target: Omit<Parameters<typeof planSidebarThreadDrop>[0]["target"], "activeOrder"> & {
        activeOrder?: readonly string[];
      };
    },
  ) =>
    planSidebarThreadDrop({
      pinnedOrder: ["p1", "p2", "p3"],
      pinnedKeysById,
      activeOrder: ["a1", "a2", "a3"],
      activeKeysById,
      ...overrides,
      target: { activeOrder: [], ...overrides.target },
    });

  it("allows old-server pinned reordering while rejecting settlement", () => {
    expect(
      plan({
        activeKey: "p1",
        activeSection: "pinned",
        supportsSettlement: false,
        target: { section: "pinned", pinnedOrder: ["p2", "p1", "p3"] },
      }).kind,
    ).toBe("reorder-pinned");
    expect(
      plan({
        activeKey: "p1",
        activeSection: "pinned",
        supportsSettlement: false,
        target: { section: "settled", pinnedOrder: ["p2", "p3"] },
      }),
    ).toEqual({ kind: "none" });
  });

  it.each(["pinned", "active"] as const)("reserves hidden %s slots during a drop", (section) => {
    const order = section === "pinned" ? ["p2", "p1", "p3"] : ["a2", "a1", "a3"];
    const keys = new Map(section === "pinned" ? pinnedKeysById : activeKeysById);
    const moved = section === "pinned" ? "p1" : "a1";
    const reserved = pinOrderKeyBetween(keys.get(order[0]!)!, keys.get(order[2]!)!)!;
    keys.set("snoozed", reserved);
    const result = plan({
      activeKey: moved,
      activeSection: section,
      pinnedKeysById: section === "pinned" ? keys : pinnedKeysById,
      activeKeysById: section === "active" ? keys : activeKeysById,
      target: {
        section,
        pinnedOrder: section === "pinned" ? order : [],
        activeOrder: section === "active" ? order : [],
      },
    });
    if (result.kind !== "reorder-pinned" && result.kind !== "move-active")
      throw new Error("Expected reorder");
    expect(result.assignments).toHaveLength(1);
    expect(result.assignments[0]!.orderKey).not.toBe(reserved);
  });

  it.each([
    { key: "p2", section: "pinned" as const, unpin: true, unsettle: false, unsnooze: false },
    { key: "s1", section: "settled" as const, unpin: false, unsettle: true, unsnooze: false },
    { key: "z1", section: "snoozed" as const, unpin: false, unsettle: false, unsnooze: true },
  ])("moves a $section thread to the chosen Active slot", (source) => {
    const order = ["a1", source.key, "a2", "a3"];
    const result = plan({
      activeKey: source.key,
      activeSection: source.section,
      target: { section: "active", pinnedOrder: [], activeOrder: order },
    });
    expect(result).toEqual({
      kind: "move-active",
      order,
      assignments: [{ id: source.key, orderKey: expect.any(String) }],
      unpin: source.unpin,
      unsettle: source.unsettle,
      unsnooze: source.unsnooze,
    });
    if (result.kind !== "move-active") return;
    const key = result.assignments[0]!.orderKey;
    expect(key > "f" && key < "m").toBe(true);
  });

  it.each([
    { state: "pinned", activePinned: true, activeSettled: false },
    { state: "settled", activePinned: false, activeSettled: true },
    { state: "pinned and settled", activePinned: true, activeSettled: true },
  ])("clears a snoozed thread's $state state before waking it into Active", (hiddenState) => {
    expect(
      plan({
        activeKey: "z1",
        activeSection: "snoozed",
        activePinned: hiddenState.activePinned,
        activeSettled: hiddenState.activeSettled,
        target: {
          section: "active",
          pinnedOrder: ["p1", "p2", "p3"],
          activeOrder: ["a1", "z1", "a2", "a3"],
        },
      }),
    ).toEqual({
      kind: "move-active",
      order: ["a1", "z1", "a2", "a3"],
      assignments: [{ id: "z1", orderKey: expect.any(String) }],
      unpin: hiddenState.activePinned,
      unsettle: hiddenState.activeSettled,
      unsnooze: true,
    });
  });

  it("saves the first Active reorder, then moves only one key on subsequent drops", () => {
    const rows = ["a1", "a2", "a3"].map((id, index) => ({
      id,
      createdAt: new Date(Date.UTC(2026, 8, 4, 12 - index)).toISOString(),
      activeOrderKey: null as string | null,
    }));
    const firstOrder = ["a2", "a3", "a1"];
    const first = plan({
      activeKey: "a1",
      activeSection: "active",
      target: { section: "active", pinnedOrder: [], activeOrder: firstOrder },
      activeKeysById: new Map(rows.map((row) => [row.id, row.activeOrderKey])),
    });
    expect(first.kind).toBe("move-active");
    if (first.kind !== "move-active") return;
    expect(first.unpin || first.unsettle || first.unsnooze).toBe(false);
    const savedKeys = new Map(first.assignments.map(({ id, orderKey }) => [id, orderKey]));
    const savedRows = rows.map((row) => ({
      ...row,
      activeOrderKey: savedKeys.get(row.id) ?? null,
    }));
    expect(sortThreadsForSidebar(savedRows).map((row) => row.id)).toEqual(firstOrder);

    const secondOrder = ["a2", "a1", "a3"];
    const second = plan({
      activeKey: "a1",
      activeSection: "active",
      activeOrder: firstOrder,
      activeKeysById: savedKeys,
      target: { section: "active", pinnedOrder: [], activeOrder: secondOrder },
    });
    expect(second.kind).toBe("move-active");
    if (second.kind !== "move-active") return;
    expect(second.assignments).toEqual([{ id: "a1", orderKey: expect.any(String) }]);
    const finalRows = savedRows.map((row) =>
      row.id === "a1" ? { ...row, activeOrderKey: second.assignments[0]!.orderKey } : row,
    );
    expect(sortThreadsForSidebar(finalRows).map((row) => row.id)).toEqual(secondOrder);
  });

  it("does not write when an Active thread is dropped in its existing slot", () => {
    expect(
      plan({
        activeKey: "a2",
        activeSection: "active",
        target: { section: "active", pinnedOrder: [], activeOrder: ["a1", "a2", "a3"] },
      }),
    ).toEqual({ kind: "none" });
  });

  it("requires Active ordering support only for the threads whose keys must change", () => {
    const input = {
      activeKey: "a3",
      activeSection: "active" as const,
      target: { section: "active" as const, pinnedOrder: [], activeOrder: ["a1", "a3", "a2"] },
      activeReorderableKeys: new Set(["a3"]),
    };
    expect(plan(input).kind).toBe("move-active");
    // A keyless row leaves the plan instead of refusing it, so only the moved row is written.
    const keyed = plan({
      ...input,
      activeKeysById: new Map([
        ["a1", null],
        ["a2", "m"],
        ["a3", "t"],
      ]),
    });
    expect(keyed.kind).toBe("move-active");
    if (keyed.kind === "move-active") {
      expect(keyed.assignments.map(({ id }) => id)).toEqual(["a3"]);
    }
    expect(plan({ ...input, activeReorderableKeys: new Set() })).toEqual({ kind: "none" });
  });

  it("settles anything dropped on Settled except a settled thread", () => {
    const target = { section: "settled", pinnedOrder: ["p1", "p2", "p3"] } as const;
    expect(plan({ activeKey: "a1", activeSection: "active", target })).toEqual({ kind: "settle" });
    expect(plan({ activeKey: "p1", activeSection: "pinned", target })).toEqual({ kind: "settle" });
    expect(plan({ activeKey: "z1", activeSection: "snoozed", target })).toEqual({ kind: "settle" });
    expect(plan({ activeKey: "s1", activeSection: "settled", target })).toEqual({ kind: "none" });
  });

  it("pins a foreign thread with a key between its new neighbors", () => {
    const result = plan({
      activeKey: "a1",
      activeSection: "active",
      target: { section: "pinned", pinnedOrder: ["p1", "a1", "p2", "p3"] },
    });
    expect(result.kind).toBe("pin");
    if (result.kind !== "pin") return;
    expect(result.order).toEqual(["p1", "a1", "p2", "p3"]);
    expect(result.orderKey).toBeDefined();
    expect(result.orderKey! > "f" && result.orderKey! < "m").toBe(true);
    expect(result.extraAssignments).toEqual([]);

    const empty = plan({
      activeKey: "a1",
      activeSection: "active",
      target: { section: "pinned", pinnedOrder: ["a1"] },
      pinnedOrder: [],
      pinnedKeysById: new Map(),
    });
    expect(empty.kind).toBe("pin");
    if (empty.kind !== "pin") return;
    expect(empty.orderKey).toBeDefined();
  });

  it("reorders an already-pinned snoozed thread after pinning wakes it", () => {
    const result = plan({
      activeKey: "z1",
      activeSection: "snoozed",
      activePinned: true,
      target: { section: "pinned", pinnedOrder: ["p1", "z1", "p2", "p3"] },
      pinnedKeysById: new Map([...pinnedKeysById, ["z1", "x"]]),
    });
    expect(result.kind).toBe("pin");
    if (result.kind !== "pin") return;
    expect(result.extraAssignments).toEqual([{ id: "z1", orderKey: result.orderKey }]);
    expect(result.orderKey! > "f" && result.orderKey! < "m").toBe(true);
  });

  it("uses keyed disabled neighbors as anchors without writing to them", () => {
    const insertion = plan({
      activeKey: "a1",
      activeSection: "active",
      target: { section: "pinned", pinnedOrder: ["p1", "a1", "p2", "p3"] },
      reorderableKeys: new Set(["a1"]),
    });
    expect(insertion.kind).toBe("pin");
    if (insertion.kind !== "pin") return;
    expect(insertion.order).toEqual(["p1", "a1", "p2", "p3"]);
    expect(insertion.orderKey! > "f" && insertion.orderKey! < "m").toBe(true);
    expect(insertion.extraAssignments).toEqual([]);

    const reorder = plan({
      activeKey: "p3",
      activeSection: "pinned",
      target: { section: "pinned", pinnedOrder: ["p1", "p3", "p2"] },
      reorderableKeys: new Set(["p3"]),
    });
    expect(reorder.kind).toBe("reorder-pinned");
    if (reorder.kind !== "reorder-pinned") return;
    expect(reorder.assignments).toEqual([{ id: "p3", orderKey: expect.any(String) }]);
    expect(reorder.assignments[0]!.orderKey > "f").toBe(true);
    expect(reorder.assignments[0]!.orderKey < "m").toBe(true);
  });

  it.each([
    {
      activeKey: "a1",
      activeSection: "active" as const,
      order: ["p1", "p3", "a1", "p2"],
    },
    { activeKey: "p1", activeSection: "pinned" as const, order: ["p3", "p1", "p2"] },
  ])("never rewrites a disabled neighbor on a $activeSection drop", (source) => {
    // The keyless, unwritable p2 leaves the plan rather than refusing it.
    const writable = new Set(["p1", "p3", source.activeKey]);
    const result = plan({
      activeKey: source.activeKey,
      activeSection: source.activeSection,
      target: { section: "pinned", pinnedOrder: source.order },
      pinnedOrder: ["p1", "p3", "p2"],
      pinnedKeysById: new Map([
        ["p1", "f"],
        ["p2", null],
        ["p3", "t"],
      ]),
      reorderableKeys: writable,
    });
    expect(result.kind).not.toBe("none");
    const written =
      result.kind === "reorder-pinned"
        ? result.assignments
        : result.kind === "pin"
          ? result.extraAssignments
          : [];
    expect(written.every(({ id }) => writable.has(id))).toBe(true);
    expect(written.some(({ id }) => id === "p2")).toBe(false);
  });

  it("rewrites the section when a foreign thread lands next to a keyless pin", () => {
    const result = plan({
      activeKey: "a1",
      activeSection: "active",
      target: { section: "pinned", pinnedOrder: ["p1", "a1", "p2", "p3"] },
      pinnedKeysById: new Map([
        ["p1", null],
        ["p2", "m"],
        ["p3", "t"],
      ]),
    });
    expect(result.kind).toBe("pin");
    if (result.kind !== "pin") return;
    expect(result.orderKey).toBeDefined();
    expect(result.extraAssignments.map((entry) => entry.id)).toEqual(["p1", "p2", "p3"]);
    const byId = new Map([
      ["a1", result.orderKey!],
      ...result.extraAssignments.map((e) => [e.id, e.orderKey] as const),
    ]);
    const ordered = result.order.map((id) => byId.get(id)!);
    expect([...ordered].sort()).toEqual(ordered);
  });

  it("reorders within the pinned block, and is a no-op when the order is unchanged", () => {
    const down = plan({
      activeKey: "p1",
      activeSection: "pinned",
      target: { section: "pinned", pinnedOrder: ["p2", "p3", "p1"] },
    });
    expect(down.kind).toBe("reorder-pinned");
    if (down.kind !== "reorder-pinned") return;
    expect(down.assignments).toEqual([{ id: "p1", orderKey: expect.any(String) }]);
    expect(down.assignments[0]!.orderKey > "t").toBe(true);

    expect(
      plan({
        activeKey: "p1",
        activeSection: "pinned",
        target: { section: "pinned", pinnedOrder: ["p1", "p2", "p3"] },
      }),
    ).toEqual({ kind: "none" });
  });
});

describe("applySidebarThreadDrop", () => {
  const createdAt = "2026-03-09T08:00:00.000Z";
  const earlier = "2026-03-09T09:00:00.000Z";
  const now = "2026-03-09T12:00:00.000Z";
  const serverNow = "2026-03-09T12:00:01.000Z";
  const wakeAt = "2026-03-10T08:00:00.000Z";
  const thread = (overrides: Partial<SidebarThreadSummary> = {}) => ({
    id: ThreadId.make("dragged"),
    title: "Keep this title",
    createdAt,
    updatedAt: earlier,
    latestUserMessageAt: null,
    latestRun: null,
    pinnedAt: null,
    pinOrderKey: null,
    activeOrderKey: null,
    snoozedAt: null,
    snoozedUntil: null,
    settledAt: null,
    settledOverride: null,
    unsettledAt: null,
    sidebarSectionId: null,
    ...overrides,
  });
  const newer = thread({ id: ThreadId.make("newer"), createdAt: "2026-03-09T11:00:00.000Z" });

  it("previews an un-settle at the same active position as the eventual server row", () => {
    const source = thread({ settledOverride: "settled", settledAt: earlier });
    const preview = applySidebarThreadDrop(source, "active", now);
    const final = {
      ...source,
      settledOverride: "active" as const,
      settledAt: null,
      unsettledAt: serverNow,
    };
    expect(sortThreadsForSidebar([newer, preview]).map((row) => row.id)).toEqual([
      "dragged",
      "newer",
    ]);
    expect(sortThreadsForSidebar([newer, preview]).map((row) => row.id)).toEqual(
      sortThreadsForSidebar([newer, final]).map((row) => row.id),
    );
  });

  it.each([
    { state: "pin", pinnedAt: earlier, pinOrderKey: "m", snoozedAt: null, snoozedUntil: null },
    {
      state: "snooze",
      pinnedAt: null,
      pinOrderKey: null,
      snoozedAt: earlier,
      snoozedUntil: wakeAt,
    },
    {
      state: "snoozed pin",
      pinnedAt: earlier,
      pinOrderKey: "m",
      snoozedAt: earlier,
      snoozedUntil: wakeAt,
    },
  ])("preserves the active sort anchor when clearing a $state", ({ state: _state, ...parked }) => {
    const source = thread({ ...parked, settledOverride: "active", unsettledAt: earlier });
    const preview = applySidebarThreadDrop(source, "active", now);
    const final = {
      ...source,
      pinnedAt: null,
      pinOrderKey: null,
      snoozedAt: null,
      snoozedUntil: null,
      updatedAt: serverNow,
    };
    expect(preview).toEqual({ ...final, updatedAt: source.updatedAt });
    expect(sortThreadsForSidebar([newer, preview]).map((row) => row.id)).toEqual([
      "newer",
      "dragged",
    ]);
    expect(sortThreadsForSidebar([newer, preview]).map((row) => row.id)).toEqual(
      sortThreadsForSidebar([newer, final]).map((row) => row.id),
    );
  });

  it("clears underlying pinning and settlement when waking into Active", () => {
    const source = thread({
      pinnedAt: earlier,
      pinOrderKey: "m",
      snoozedAt: earlier,
      snoozedUntil: wakeAt,
      settledOverride: "settled",
      settledAt: earlier,
    });
    expect(applySidebarThreadDrop(source, "active", now)).toEqual({
      ...source,
      pinnedAt: null,
      pinOrderKey: null,
      snoozedAt: null,
      snoozedUntil: null,
      settledOverride: "active",
      settledAt: null,
      unsettledAt: now,
    });
  });

  it("previews a new settlement at the same position as the eventual server row", () => {
    const source = thread({
      pinnedAt: earlier,
      pinOrderKey: "m",
      snoozedAt: earlier,
      snoozedUntil: wakeAt,
      unsettledAt: earlier,
    });
    const preview = applySidebarThreadDrop(source, "settled", now);
    const final = {
      ...source,
      pinnedAt: null,
      pinOrderKey: null,
      snoozedAt: null,
      snoozedUntil: null,
      settledOverride: "settled" as const,
      settledAt: serverNow,
      unsettledAt: null,
    };
    const existing = { ...newer, settledOverride: "settled" as const, settledAt: newer.createdAt };
    expect(preview).toEqual({ ...final, settledAt: now });
    expect(sortSettledThreads([existing, preview]).map((row) => row.id)).toEqual([
      "dragged",
      "newer",
    ]);
    expect(sortSettledThreads([existing, preview]).map((row) => row.id)).toEqual(
      sortSettledThreads([existing, final]).map((row) => row.id),
    );
  });

  it("retains a snoozed thread's earlier settlement and its position when settling again", () => {
    const source = thread({
      snoozedAt: earlier,
      snoozedUntil: wakeAt,
      settledOverride: "settled",
      settledAt: earlier,
    });
    const preview = applySidebarThreadDrop(source, "settled", now);
    const final = { ...source, snoozedAt: null, snoozedUntil: null };
    const existing = { ...newer, settledOverride: "settled" as const, settledAt: newer.createdAt };
    expect(preview).toEqual(final);
    expect(sortSettledThreads([existing, preview]).map((row) => row.id)).toEqual([
      "newer",
      "dragged",
    ]);
  });

  it("pins a settled thread at its requested slot and projects the re-entry stamp", () => {
    const source = thread({
      snoozedAt: earlier,
      snoozedUntil: wakeAt,
      settledOverride: "settled",
      settledAt: earlier,
    });
    const original = { ...source };
    const preview = applySidebarThreadDrop(source, "pinned", now, "m");
    expect(preview).toEqual({
      ...source,
      pinnedAt: now,
      pinOrderKey: "m",
      snoozedAt: null,
      snoozedUntil: null,
      settledOverride: "active",
      settledAt: null,
      unsettledAt: now,
    });
    expect(
      sortPinnedThreadsForSidebar([
        thread({ id: ThreadId.make("after"), pinnedAt: earlier, pinOrderKey: "t" }),
        preview,
        thread({ id: ThreadId.make("before"), pinnedAt: earlier, pinOrderKey: "f" }),
      ]).map((row) => row.id),
    ).toEqual(["before", "dragged", "after"]);
    expect(source).toEqual(original);
  });

  it("keeps an existing pin's timestamp and key unless the drop supplies a new key", () => {
    const source = thread({
      pinnedAt: earlier,
      pinOrderKey: "t",
      snoozedAt: earlier,
      snoozedUntil: wakeAt,
      settledOverride: "active",
      unsettledAt: earlier,
    });
    const unchangedSlot = applySidebarThreadDrop(source, "pinned", now);
    expect(unchangedSlot).toEqual({ ...source, snoozedAt: null, snoozedUntil: null });
    expect(applySidebarThreadDrop(source, "pinned", now, "m")).toEqual({
      ...unchangedSlot,
      pinOrderKey: "m",
    });
  });

  it("keeps an Active drop at its chosen position after unpinning", () => {
    const source = thread({ pinnedAt: earlier, pinOrderKey: "g", activeOrderKey: "z" });
    const preview = applySidebarThreadDrop(source, "active", now, "m");
    expect(preview).toMatchObject({ pinnedAt: null, pinOrderKey: null, activeOrderKey: "m" });
    expect(
      sortThreadsForSidebar([
        thread({ id: ThreadId.make("after"), activeOrderKey: "t" }),
        preview,
        thread({ id: ThreadId.make("before"), activeOrderKey: "f" }),
      ]).map((row) => row.id),
    ).toEqual(["before", "dragged", "after"]);
  });

  it("clears the manual Active position when settling so reopening returns to the top", () => {
    const source = thread({ activeOrderKey: "z" });
    const settled = applySidebarThreadDrop(source, "settled", now);
    expect(settled.activeOrderKey).toBeNull();
    const reopened = applySidebarThreadDrop(settled, "active", serverNow);
    expect(sortThreadsForSidebar([newer, reopened]).map((row) => row.id)).toEqual([
      "dragged",
      "newer",
    ]);
  });
});

describe("resolveWorkingStartedAt", () => {
  const runtime = {
    status: "running" as const,
    providerName: "codex",
    providerInstanceId: ProviderInstanceId.make("codex"),
    activeRunId: RunId.make("turn-1"),
    lastError: null,
    updatedAt: "2026-03-09T10:02:00.000Z",
  };

  it("does not invent a start from activity updates when the newest run completed", () => {
    expect(
      resolveWorkingStartedAt({
        latestRun: makeLatestRun(),
        runtime,
      }),
    ).toBeNull();
  });

  it.each(["queued", "cancelled"] as const)(
    "shares the detail timer when a newer run is %s",
    (status) => {
      const activityStartedAt = "2026-03-09T10:00:00.000Z";
      const latestRun = {
        ...makeLatestRun(),
        runId: RunId.make("newer-run"),
        status,
        startedAt: null,
        completedAt: status === "queued" ? null : "2026-03-09T10:05:00.000Z",
      };
      for (const updatedAt of ["2026-03-09T10:30:00.000Z", "2026-03-09T10:50:00.000Z"]) {
        const activeRuntime = { ...runtime, updatedAt, activityStartedAt };
        expect(resolveWorkingStartedAt({ latestRun, runtime: activeRuntime })).toBe(
          activityStartedAt,
        );
        expect(deriveActiveWorkStartedAt(latestRun, activeRuntime, updatedAt)).toBe(
          activityStartedAt,
        );
      }
      expect(
        deriveActiveWorkStartedAt(
          latestRun,
          { ...runtime, activityStartedAt: null },
          "2026-03-09T10:50:00.000Z",
        ),
      ).toBeNull();
    },
  );
});

describe("resolveThreadStatusPill", () => {
  const baseThread = {
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    interactionMode: "plan" as const,
    latestRun: null,
    lastVisitedAt: undefined,
    runtime: {
      status: "running" as const,
      providerName: "codex",
      providerInstanceId: ProviderInstanceId.make("codex"),
      activeRunId: "turn-1" as never,
      lastError: null,
      updatedAt: "2026-03-09T10:00:00.000Z",
    },
  };

  it.each([
    ["connecting", "connecting", "Connecting"],
    ["reconnecting", "reconnecting", "Reconnecting"],
    ["offline", "offline", "Offline"],
    ["error", "offline", "Offline"],
    ["unsupported", "offline", "Offline"],
    ["available", "offline", "Offline"],
    ["connected", "working", "Working"],
    [undefined, "working", "Working"],
  ] as const)(
    "presents cached running work with connection phase %s",
    (connectionPhase, status, label) => {
      const thread = { ...baseThread, connectionPhase };
      expect(resolveSidebarThreadStatus(thread)).toBe(status);
      expect(resolveThreadStatusPill({ thread })).toMatchObject({
        label,
        pulse: status === "working",
      });
      expect(thread.runtime.status).toBe("running");
    },
  );

  it("keeps cached requests and terminal outcomes when the connection is lost", () => {
    const thread = { ...baseThread, connectionPhase: "reconnecting" as const };
    expect(
      resolveThreadStatusPill({ thread: { ...thread, hasPendingApprovals: true } })?.label,
    ).toBe("Pending Approval");
    expect(
      resolveThreadStatusPill({ thread: { ...thread, hasPendingUserInput: true } })?.label,
    ).toBe("Awaiting Input");
    for (const status of ["failed", "completed", "cancelled", "interrupted", "idle"] as const) {
      const online = {
        ...baseThread,
        runtime: { ...baseThread.runtime, status, activeRunId: null },
      };
      const disconnected = { ...online, connectionPhase: "reconnecting" as const };
      expect(resolveSidebarThreadStatus(disconnected)).toBe(resolveSidebarThreadStatus(online));
      expect(resolveThreadStatusPill({ thread: disconnected })).toEqual(
        resolveThreadStatusPill({ thread: online }),
      );
    }
  });

  it("shows an active thread wait without a pulse and resumes Working when it ends", () => {
    const blocked = { ...baseThread, blockedOnThreadWait: true };
    expect(resolveSidebarThreadStatus(blocked)).toBe("waiting");
    expect(resolveThreadStatusPill({ thread: blocked })).toMatchObject({
      label: "Waiting",
      pulse: false,
    });

    const resumed = { ...blocked, blockedOnThreadWait: false };
    expect(resolveSidebarThreadStatus(resumed)).toBe("working");
    expect(resolveThreadStatusPill({ thread: resumed })).toMatchObject({
      label: "Working",
      pulse: true,
    });
  });

  it("shows waiting for an idle thread with pending background tasks", () => {
    expect(
      resolveThreadStatusPill({
        thread: {
          ...baseThread,
          pendingBackgroundTasks: [
            { taskId: "bg-1", description: "Watch build", kind: "monitor", awaited: true },
          ],
          runtime: {
            ...baseThread.runtime,
            status: "idle",
            activeRunId: null,
          },
        },
      }),
    ).toMatchObject({
      label: "Waiting",
      colorClass: "text-sidebar-muted-foreground",
      dotClass: "bg-sidebar-muted-foreground",
      pulse: false,
    });
  });

  it("shows plan ready when a settled plan turn has a proposed plan ready for follow-up", () => {
    expect(
      resolveThreadStatusPill({
        thread: {
          ...baseThread,
          hasActionableProposedPlan: true,
          latestRun: makeLatestRun(),
          runtime: {
            ...baseThread.runtime,
            status: "completed",
            activeRunId: null,
          },
        },
      }),
    ).toMatchObject({ label: "Plan Ready", pulse: false });
  });

  it("does not manufacture completed state without a client visit marker", () => {
    expect(
      resolveThreadStatusPill({
        thread: {
          ...baseThread,
          latestRun: makeLatestRun(),
          runtime: {
            ...baseThread.runtime,
            status: "completed",
            activeRunId: null,
          },
        },
      }),
    ).toBeNull();
  });

  it("shows completed when there is an unseen completion and no active blocker", () => {
    expect(
      resolveThreadStatusPill({
        thread: {
          ...baseThread,
          interactionMode: "default",
          latestRun: makeLatestRun(),
          lastVisitedAt: "2026-03-09T10:04:00.000Z",
          runtime: {
            ...baseThread.runtime,
            status: "completed",
            activeRunId: null,
          },
        },
      }),
    ).toMatchObject({ label: "Completed", pulse: false });
  });

  it("shows failed, not completed, when the unseen run failed", () => {
    const failed = {
      ...baseThread,
      interactionMode: "default" as const,
      latestRun: { ...makeLatestRun(), status: "failed" as const },
      lastVisitedAt: "2026-03-09T10:04:00.000Z",
      runtime: {
        ...baseThread.runtime,
        status: "failed" as const,
        activeRunId: null,
        lastError: "Provider turn failed.",
      },
    };
    expect(resolveThreadStatusPill({ thread: failed })).toMatchObject({
      label: "Failed",
      pulse: false,
    });
    // The failure sends the thread to the inbox, so its pill must not say it is still waiting.
    const watching = {
      ...failed,
      pendingBackgroundTasks: [
        {
          taskId: "pr-watch",
          description: "Watching pull request #7",
          kind: "monitor" as const,
          awaited: true as const,
        },
      ],
    };
    expect(isSidebarThreadWorking(watching)).toBe(false);
    expect(resolveThreadStatusPill({ thread: watching })).toMatchObject({ label: "Failed" });
    // A run blocked on another thread is still waiting, as its sidebar row says.
    const blocked = {
      ...watching,
      runtime: { ...failed.runtime, status: "running" as const },
      blockedOnThreadWait: true,
    };
    expect(resolveSidebarThreadStatus(blocked)).toBe("waiting");
    expect(resolveThreadStatusPill({ thread: blocked })).toMatchObject({ label: "Waiting" });
  });

  it("shows failed, not plan ready, when a plan run proposed a plan and then failed", () => {
    expect(
      resolveThreadStatusPill({
        thread: {
          ...baseThread,
          hasActionableProposedPlan: true,
          latestRun: { ...makeLatestRun(), status: "failed" },
          lastVisitedAt: "2026-03-09T10:04:00.000Z",
          runtime: { ...baseThread.runtime, status: "failed", activeRunId: null },
        },
      }),
    ).toMatchObject({ label: "Failed" });
  });

  it("drops the failed pill once the failure has been seen", () => {
    expect(
      resolveThreadStatusPill({
        thread: {
          ...baseThread,
          interactionMode: "default",
          latestRun: { ...makeLatestRun(), status: "failed" },
          lastVisitedAt: "2026-03-09T10:06:00.000Z",
          runtime: { ...baseThread.runtime, status: "failed", activeRunId: null },
        },
      }),
    ).toBeNull();
  });
});

function makeProject(overrides: Partial<Project> = {}): Project {
  const { defaultModelSelection, ...rest } = overrides;
  return {
    id: ProjectId.make("project-1"),
    environmentId: localEnvironmentId,
    title: "Project",
    workspaceRoot: "/tmp/project",
    repositoryIdentity: null,
    defaultModelSelection: {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
      ...defaultModelSelection,
    },
    createdAt: "2026-03-09T10:00:00.000Z",
    updatedAt: "2026-03-09T10:00:00.000Z",
    scripts: [],
    ...rest,
  };
}

function makeThread(overrides: ThreadFixtureOverrides = {}): Thread {
  return makeThreadFixture({
    id: ThreadId.make("thread-1"),
    environmentId: localEnvironmentId,
    projectId: ProjectId.make("project-1"),
    title: "Thread",
    modelSelection: {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
      ...overrides?.modelSelection,
    },
    runtimeMode: DEFAULT_RUNTIME_MODE,
    interactionMode: DEFAULT_INTERACTION_MODE,
    runtime: null,
    messages: [],
    proposedPlans: [],
    createdAt: "2026-03-09T10:00:00.000Z",
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    deletedAt: null,
    updatedAt: "2026-03-09T10:00:00.000Z",
    latestRun: null,
    branch: null,
    worktreePath: null,
    ...overrides,
  });
}

describe("getFallbackThreadIdAfterDelete", () => {
  it("skips other threads being deleted in the same action", () => {
    const fallbackThreadId = getFallbackThreadIdAfterDelete({
      threads: [
        makeThread({
          id: ThreadId.make("thread-active"),
          projectId: ProjectId.make("project-1"),
          createdAt: "2026-03-09T10:05:00.000Z",
          messages: [],
        }),
        makeThread({
          id: ThreadId.make("thread-newest"),
          projectId: ProjectId.make("project-1"),
          createdAt: "2026-03-09T10:10:00.000Z",
          messages: [],
        }),
        makeThread({
          id: ThreadId.make("thread-next"),
          projectId: ProjectId.make("project-1"),
          createdAt: "2026-03-09T10:07:00.000Z",
          messages: [],
        }),
      ],
      deletedThreadId: ThreadId.make("thread-active"),
      deletedThreadIds: new Set([ThreadId.make("thread-active"), ThreadId.make("thread-newest")]),
      sortOrder: "created_at",
      now: "2026-03-09T10:10:00.000Z",
      delegatedUnderParent: new Set(),
    });

    expect(fallbackThreadId).toBe(ThreadId.make("thread-next"));
  });

  it.each([
    [
      "snoozed",
      { snoozedUntil: "2099-01-01T00:00:00.000Z", snoozedAt: "2026-03-09T10:06:00.000Z" },
    ],
    ["delegated", { id: ThreadId.make("thread-delegated") }],
    ["settled", { settledOverride: "settled", settledAt: "2026-03-09T10:06:00.000Z" }],
    [
      "side chat",
      {
        lineage: {
          rootThreadId: ThreadId.make("thread-visible"),
          parentThreadId: ThreadId.make("thread-visible"),
          relationshipToParent: "fork",
          sideChat: true,
        },
      },
    ],
    [
      "subagent",
      {
        lineage: {
          rootThreadId: ThreadId.make("thread-visible"),
          parentThreadId: ThreadId.make("thread-visible"),
          relationshipToParent: "subagent",
        },
      },
    ],
  ] as const)("skips a %s thread the sidebar does not list", (_state, parked) => {
    const fallbackThreadId = getFallbackThreadIdAfterDelete({
      threads: [
        makeThread({
          id: ThreadId.make("thread-visible"),
          createdAt: "2026-03-09T10:01:00.000Z",
          updatedAt: "2026-03-09T10:01:00.000Z",
        }),
        makeThread({
          id: ThreadId.make("thread-parked"),
          createdAt: "2026-03-09T10:02:00.000Z",
          updatedAt: "2026-03-09T10:06:00.000Z",
          ...parked,
        }),
        makeThread({
          id: ThreadId.make("thread-active"),
          createdAt: "2026-03-09T10:03:00.000Z",
          updatedAt: "2026-03-09T10:03:00.000Z",
        }),
      ],
      deletedThreadId: ThreadId.make("thread-active"),
      sortOrder: "created_at",
      now: "2026-03-09T10:10:00.000Z",
      delegatedUnderParent: new Set([
        threadKey({
          environmentId: localEnvironmentId,
          threadId: ThreadId.make("thread-delegated"),
        }),
      ]),
    });

    expect(fallbackThreadId).toBe(ThreadId.make("thread-visible"));
  });
});

describe("sortScopedProjectsForSidebar", () => {
  it("keeps identical project ids in different environments separate", () => {
    const remoteEnvironmentId = EnvironmentId.make("environment-remote");
    const sharedProjectId = ProjectId.make("shared-project");
    const projects = [
      makeProject({
        environmentId: localEnvironmentId,
        id: sharedProjectId,
        title: "Local project",
      }),
      makeProject({
        environmentId: remoteEnvironmentId,
        id: sharedProjectId,
        title: "Remote project",
      }),
    ];
    const threads = [
      makeThread({
        environmentId: localEnvironmentId,
        projectId: sharedProjectId,
        updatedAt: "2026-03-09T10:02:00.000Z",
      }),
      makeThread({
        environmentId: remoteEnvironmentId,
        projectId: sharedProjectId,
        updatedAt: "2026-03-09T10:10:00.000Z",
      }),
    ];

    const sorted = sortScopedProjectsForSidebar(projects, threads, "updated_at");

    expect(sorted.map((project) => project.title)).toEqual(["Remote project", "Local project"]);
  });

  it("does not use archived threads as project activity", () => {
    const projects = [
      makeProject({
        id: ProjectId.make("project-visible"),
        title: "Visible project",
        updatedAt: "2026-03-09T10:01:00.000Z",
      }),
      makeProject({
        id: ProjectId.make("project-archived"),
        title: "Archived-only project",
        updatedAt: "2026-03-09T10:00:00.000Z",
      }),
    ];
    const threads = [
      makeThread({
        id: ThreadId.make("thread-visible"),
        projectId: ProjectId.make("project-visible"),
        updatedAt: "2026-03-09T10:02:00.000Z",
      }),
      makeThread({
        id: ThreadId.make("thread-archived"),
        projectId: ProjectId.make("project-archived"),
        updatedAt: "2026-03-09T10:10:00.000Z",
        archivedAt: "2026-03-09T10:11:00.000Z",
      }),
    ];

    const sorted = sortScopedProjectsForSidebar(projects, threads, "updated_at");

    expect(sorted.map((project) => project.title)).toEqual([
      "Visible project",
      "Archived-only project",
    ]);
  });
});

describe("sortSidebarV2ProjectGroups", () => {
  it("does not let a hidden subagent thread reorder projects", () => {
    const olderProjectId = ProjectId.make("project-older");
    const newerProjectId = ProjectId.make("project-newer");
    const olderRootThreadId = ThreadId.make("thread-older-root");
    const projects = [
      {
        ...makeProject({ id: olderProjectId, title: "A older project" }),
        projectKey: "logical-older",
        memberProjectRefs: [{ environmentId: localEnvironmentId, projectId: olderProjectId }],
      },
      {
        ...makeProject({ id: newerProjectId, title: "Z newer project" }),
        projectKey: "logical-newer",
        memberProjectRefs: [{ environmentId: localEnvironmentId, projectId: newerProjectId }],
      },
    ];
    const threads = [
      makeThread({
        id: olderRootThreadId,
        projectId: olderProjectId,
        updatedAt: "2026-03-09T10:01:00.000Z",
      }),
      makeThread({
        id: ThreadId.make("thread-newer-root"),
        projectId: newerProjectId,
        updatedAt: "2026-03-09T10:05:00.000Z",
      }),
      makeThread({
        id: ThreadId.make("thread-hidden-subagent"),
        projectId: olderProjectId,
        updatedAt: "2026-03-09T10:10:00.000Z",
        lineage: {
          rootThreadId: olderRootThreadId,
          parentThreadId: olderRootThreadId,
          relationshipToParent: "subagent",
        },
      }),
    ];

    expect(
      sortSidebarV2ProjectGroups(projects, threads, "updated_at", new Set()).map(
        (project) => project.projectKey,
      ),
    ).toEqual(["logical-newer", "logical-older"]);
  });
});

describe("pinOrderKeyBetween", () => {
  it("stays strictly ordered under repeated top insertion", () => {
    let head: string | null = null;
    const keys: string[] = [];
    for (let i = 0; i < 100; i += 1) {
      const key: string = pinOrderKeyBetween(null, head)!;
      expect(key).not.toBeNull();
      if (head !== null) expect(key < head).toBe(true);
      keys.push(key);
      head = key;
    }
    expect(new Set(keys).size).toBe(100);
  });

  it("stays strictly ordered under repeated middle insertion", () => {
    let low = pinOrderKeyBetween(null, null)!;
    let high = pinOrderKeyBetween(low, null)!;
    for (let i = 0; i < 100; i += 1) {
      const key: string = pinOrderKeyBetween(low, high)!;
      expect(low < key && key < high).toBe(true);
      if (i % 2 === 0) low = key;
      else high = key;
    }
  });

  it("returns null for corrupt or out-of-order bounds instead of throwing", () => {
    expect(pinOrderKeyBetween("z", "a")).toBeNull();
    expect(pinOrderKeyBetween("A!", null)).toBeNull();
    expect(pinOrderKeyBetween(null, "ma")).toBeNull();
    expect(pinOrderKeyBetween("m", "m")).toBeNull();
  });
});

describe("sortPinnedThreadsForSidebar", () => {
  const pinnable = (input: { id: string; createdAt: string; pinOrderKey?: string | null }) => ({
    id: input.id,
    createdAt: input.createdAt,
    pinOrderKey: input.pinOrderKey ?? null,
  });

  it("sorts keyed threads by key ahead of keyless threads in creation order", () => {
    const sorted = sortPinnedThreadsForSidebar([
      pinnable({ id: "keyless-old", createdAt: "2026-03-09T08:00:00.000Z" }),
      pinnable({ id: "second", createdAt: "2026-03-09T09:00:00.000Z", pinOrderKey: "t" }),
      pinnable({ id: "keyless-new", createdAt: "2026-03-09T12:00:00.000Z" }),
      pinnable({ id: "first", createdAt: "2026-03-09T07:00:00.000Z", pinOrderKey: "g" }),
    ]);

    expect(sorted.map((thread) => thread.id)).toEqual([
      "first",
      "second",
      "keyless-new",
      "keyless-old",
    ]);
  });

  it("breaks equal keys by id so raced writes render identically everywhere", () => {
    const sorted = sortPinnedThreadsForSidebar([
      pinnable({ id: "b", createdAt: "2026-03-09T10:00:00.000Z", pinOrderKey: "m" }),
      pinnable({ id: "a", createdAt: "2026-03-09T11:00:00.000Z", pinOrderKey: "m" }),
    ]);

    expect(sorted.map((thread) => thread.id)).toEqual(["a", "b"]);
  });

  it("names unqueue when a Queue row drops back into its resting section", () => {
    expect(resolveSidebarDropVerb("settled", "settled", true)).toBe("unqueue");
    expect(resolveSidebarDropVerb("settled", "active", true)).toBe("unsettle");
    expect(resolveSidebarDropVerb("active", null, true)).toBeNull();
    expect(resolveSidebarDropVerb("active", "snoozed", true)).toBeNull();
  });
});

describe("dragging a Queue row", () => {
  const thread = (key: string, section: SidebarSection): SidebarListItem => ({
    kind: "thread",
    key,
    section,
  });
  const marker = (marker: SidebarListMarker): SidebarListItem => ({ kind: "marker", marker });
  const items: readonly SidebarListItem[] = [
    marker("pinned-header"),
    thread("p1", "pinned"),
    marker("pinned-divider"),
    thread("a1", "active"),
    marker("settled-header"),
    thread("s1", "settled"),
  ];
  const queuedKeys = new Set(["q", "q2", "d"]);
  const QUEUE = "queue-header";
  const origin = (overrides: Partial<SidebarDragOrigin>): SidebarDragOrigin => ({
    activeKey: "q",
    activeSection: "active",
    fromQueue: true,
    queuedDraft: false,
    ...overrides,
  });
  const route = (drag: SidebarDragOrigin, overId: string | null) =>
    routeSidebarDragEnd({
      drag,
      overId,
      items: sidebarDragListItems(items, drag),
      queuedKeys,
      queueDropId: QUEUE,
      snoozeAllowed: true,
    });
  const candidate = (
    drag: SidebarDragOrigin,
    id: string,
    planKind: SidebarThreadDropPlan["kind"] = "none",
  ) =>
    isSidebarDragCandidate({
      id,
      drag,
      items: sidebarDragListItems(items, drag),
      queuedKeys,
      queueDropId: QUEUE,
      planKind: () => planKind,
    });

  it("keeps the drag alive while its row is only in the Queue", () => {
    expect(sidebarDragLostItsRow("q", items, queuedKeys)).toBe(false);
    expect(sidebarDragLostItsRow("a1", items, queuedKeys)).toBe(false);
    expect(sidebarDragLostItsRow("gone", items, queuedKeys)).toBe(true);
  });

  it("reorders within the Queue, and dropping on itself does nothing", () => {
    expect(route(origin({}), "q2")).toEqual({ kind: "reorder-queue", overKey: "q2" });
    expect(route(origin({}), "q")).toEqual({ kind: "none" });
    expect(route(origin({}), QUEUE)).toEqual({ kind: "none" });
  });

  it("places a queued thread in a section and unqueues it", () => {
    expect(route(origin({}), "p1")).toMatchObject({
      kind: "place",
      unqueue: true,
      target: { section: "pinned" },
    });
  });

  it("never lets a queued draft leave the Queue", () => {
    const draft = origin({ activeKey: "d", queuedDraft: true });
    expect(route(draft, "a1")).toEqual({ kind: "none" });
    expect(candidate(draft, "a1", "move-active")).toBe(false);
    expect(candidate(draft, "q")).toBe(true);
  });

  it("allows dropping a queued thread back on its resting section even when nothing else changes", () => {
    const settled = origin({ activeSection: "settled" });
    expect(candidate(settled, sidebarMarkerId("settled-header"))).toBe(true);
    expect(candidate(origin({ activeSection: "active" }), sidebarMarkerId("settled-header"))).toBe(
      false,
    );
  });

  it("lets a queued section member drop on Active, which only unqueues it", () => {
    const member = origin({ activeSection: "custom:focus" });
    expect(candidate(member, "a1")).toBe(true);
    expect(route(member, "a1")).toMatchObject({ kind: "place", unqueue: true });
    expect(candidate(member, "p1")).toBe(false);
  });

  // A read-only queue ignores every drag into, within, or out of it.
  it("routes nothing that touches the Queue while it is read-only", () => {
    const readOnly = (drag: SidebarDragOrigin, overId: string | null) =>
      routeSidebarDragEnd({
        drag,
        overId,
        items: sidebarDragListItems(items, drag),
        queuedKeys,
        queueDropId: QUEUE,
        queueWritable: false,
        snoozeAllowed: true,
      });
    expect(readOnly(origin({}), "q2")).toEqual({ kind: "none" }); // reorder
    expect(readOnly(origin({}), "s1")).toEqual({ kind: "none" }); // drag out: no unqueue, no settle
    expect(readOnly(origin({ activeKey: "a1", fromQueue: false }), QUEUE)).toEqual({
      kind: "none",
    }); // enqueue
    // Unrelated drags still work.
    expect(readOnly(origin({ activeKey: "a1", fromQueue: false }), "p1").kind).toBe("place");
  });

  it("keeps main-list drags on their existing rules", () => {
    const main = origin({ activeKey: "a1", fromQueue: false });
    expect(route(main, QUEUE)).toEqual({ kind: "enqueue" });
    expect(route(main, "q")).toEqual({ kind: "none" });
    expect(candidate(main, "q")).toBe(false);
    expect(candidate(main, QUEUE)).toBe(true);
    expect(route(main, "p1")).toMatchObject({ kind: "place", unqueue: false });
  });
});

describe("resolveSidebarSweepKeys", () => {
  const ordered = ["a", "b", "c", "d", "blocked"];
  const canSettle = (key: string) => key !== "blocked";

  it("leaves out rows that cannot settle and rows that left the list", () => {
    expect(resolveSidebarSweepKeys(ordered, "c", "blocked", canSettle)).toEqual(["c", "d"]);
    expect(resolveSidebarSweepKeys(ordered, "gone", "a", canSettle)).toEqual([]);
  });
});

describe("navigation after parking a thread", () => {
  it.each([
    ["settle", "settled", null, "thread", true],
    ["settle", "active", null, "thread", false],
    ["settle", "settled", null, "other-thread", false],
    ["snooze", null, "2099-01-01T00:00:00.000Z", "thread", true],
    ["snooze", null, null, "thread", false],
    ["snooze", null, "2026-09-12T09:00:00.000Z", "thread", false],
    ["snooze", null, "2099-01-01T00:00:00.000Z", "thread", false, true],
    ["snooze", null, "2099-01-01T00:00:00.000Z", "other-thread", false],
  ] as const)(
    "%s with state %s / %s on %s navigates: %s",
    (
      action,
      settledOverride,
      snoozedUntil,
      currentThreadKey,
      expected,
      hasPendingApprovals: boolean = false,
    ) => {
      expect(
        shouldNavigateAfterThreadPark({
          threadKey: "thread",
          currentThreadKey,
          action,
          now: "2026-09-12T10:00:00.000Z",
          thread: {
            settledOverride,
            snoozedUntil,
            snoozedAt: null,
            session: null,
            latestTurn: null,
            hasPendingApprovals,
            hasPendingUserInput: false,
          },
        }),
      ).toBe(expected);
    },
  );
});

describe("unseen completion with background work", () => {
  it.each([
    {
      roster: "dev server",
      task: { kind: "command" },
      status: "ready",
      receded: false,
      pill: "Completed",
    },
    {
      roster: "dev server watchdog",
      task: { kind: "monitor" },
      status: "ready",
      receded: false,
      pill: "Completed",
    },
    {
      roster: "awaited command",
      task: { kind: "command", awaited: true },
      status: "waiting",
      receded: true,
      pill: "Waiting",
    },
  ] as const)("presents a completed thread with a $roster roster", (expected) => {
    const thread = presentThreadShell(localEnvironmentId, {
      ...makeThreadFixture().source,
      latestRunId: RunId.make("run-background-completion"),
      status: "completed",
      latestRunCompletedAt: DateTime.makeUnsafe("2026-06-20T01:00:00.000Z"),
      lastVisitedAt: DateTime.makeUnsafe("2026-06-20T00:59:00.000Z"),
      pendingBackgroundTasks: [{ taskId: "background-work", ...expected.task }],
    });
    const status = resolveSidebarThreadStatus(thread);
    const isUnread = hasUnseenCompletion(thread);

    expect(isUnread).toBe(true);
    expect(status).toBe(expected.status);
    expect(
      shouldRecedeSidebarThread({
        status,
        isUnread,
        isWoke: false,
        isActive: false,
        isSelected: false,
      }),
    ).toBe(expected.receded);
    expect(isSidebarThreadWorking(thread)).toBe(expected.receded);
    expect(resolveThreadStatusPill({ thread })).toMatchObject({ label: expected.pill });
  });
});

describe("Working shelf (beta)", () => {
  const runtime = {
    status: "running" as const,
    activeRunId: null,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: "Codex",
    lastError: null,
    updatedAt: "2026-03-09T10:00:00.000Z",
  };
  const backgroundTask = {
    taskId: "bg-1",
    description: "Watch build",
    kind: "monitor" as const,
    awaited: true as const,
  };
  const idle = {
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    interactionMode: "default" as const,
    latestRun: makeLatestRun(),
    runtime: null,
  };
  const waiting = {
    ...idle,
    runtime: { ...runtime, status: "idle" as const },
    pendingBackgroundTasks: [backgroundTask],
  };

  it("folds away running threads and threads waiting on background work only", () => {
    expect(isSidebarThreadWorking({ ...idle, runtime })).toBe(true);
    expect(isSidebarThreadWorking(waiting)).toBe(true);
    expect(isSidebarThreadWorking(idle)).toBe(false);
    expect(isSidebarThreadWorking({ ...idle, runtime, hasPendingApprovals: true })).toBe(false);
    expect(isSidebarThreadWorking({ ...idle, runtime, hasPendingUserInput: true })).toBe(false);
    expect(
      isSidebarThreadWorking({
        ...waiting,
        runtime: { ...runtime, status: "failed" as const, lastError: "boom" },
      }),
    ).toBe(false);
  });

  it("keeps a ready plan in the inbox while background work runs", () => {
    expect(
      isSidebarThreadWorking({
        ...waiting,
        interactionMode: "plan",
        hasActionableProposedPlan: true,
      }),
    ).toBe(false);
  });

  describe("sortInboxThreadsByReturn", () => {
    const thread = (
      id: string,
      input: { createdAt: string; completedAt?: string | null; unsettledAt?: string },
    ) => ({
      id: ThreadId.make(id),
      environmentId: localEnvironmentId,
      createdAt: input.createdAt,
      unsettledAt: input.unsettledAt ?? null,
      latestRun:
        input.completedAt === undefined
          ? null
          : { ...makeLatestRun({ completedAt: input.completedAt }), requestedAt: input.createdAt },
    });

    it("puts the thread that finished last on top, whatever its age", () => {
      const sorted = sortInboxThreadsByReturn([
        thread("new", { createdAt: "2026-03-09T11:00:00.000Z" }),
        thread("old-finished-now", {
          createdAt: "2026-03-01T09:00:00.000Z",
          completedAt: "2026-03-09T12:00:00.000Z",
        }),
        thread("reopened", {
          createdAt: "2026-03-02T09:00:00.000Z",
          unsettledAt: "2026-03-09T11:30:00.000Z",
        }),
      ]);
      expect(sorted.map((entry) => entry.id)).toEqual(["old-finished-now", "reopened", "new"]);
    });

    it("counts a return the server does not stamp, like an approval request", () => {
      const waiting = thread("asks-approval", {
        createdAt: "2026-03-09T09:00:00.000Z",
        completedAt: null,
      });
      const finished = thread("finished", {
        createdAt: "2026-03-09T09:30:00.000Z",
        completedAt: "2026-03-09T11:00:00.000Z",
      });
      expect(sortInboxThreadsByReturn([finished, waiting]).map((entry) => entry.id)).toEqual([
        "finished",
        "asks-approval",
      ]);
      expect(
        sortInboxThreadsByReturn([finished, waiting], (entry) =>
          entry === waiting ? Date.parse("2026-03-09T11:05:00.000Z") : undefined,
        ).map((entry) => entry.id),
      ).toEqual(["asks-approval", "finished"]);
    });
  });

  describe("dragging", () => {
    const marker = (name: SidebarListMarker): SidebarListItem => ({ kind: "marker", marker: name });
    const row = (key: string, section: SidebarSection): SidebarListItem => ({
      kind: "thread",
      key,
      section,
    });
    const items: readonly SidebarListItem[] = [
      marker("pinned-header"),
      row("p1", "pinned"),
      marker("pinned-divider"),
      row("a1", "active"),
      row("a2", "active"),
      marker("working-header"),
      row("w1", "working"),
      marker("settled-header"),
      row("s1", "settled"),
    ];

    it("never drops into the Working shelf, and keeps it out of the inbox order", () => {
      expect(resolveSidebarDropTarget(items, "a1", "w1")).toBeNull();
      expect(resolveSidebarDropTarget(items, "p1", "a2")).toEqual({
        section: "active",
        pinnedOrder: [],
        activeOrder: ["a1", "a2", "p1"],
      });
      expect(resolveSidebarDropVerb("active", "working")).toBeNull();
    });

    it.each([
      ["pinned", "p1"],
      ["active", "a2"],
      ["settled", "s1"],
    ] as const)(
      "does not move a Working thread into %s when its reference drag ends in the sidebar",
      (section, overKey) => {
        const target = resolveSidebarDropTarget(items, "w1", overKey);
        expect(target?.section).toBe(section);
        expect(
          planSidebarThreadDrop({
            activeKey: "w1",
            activeSection: "working",
            target: target!,
            pinnedOrder: ["p1"],
            pinnedKeysById: new Map([["p1", "m"]]),
            activeOrder: ["a1", "a2"],
            activeKeysById: new Map([
              ["a1", "f"],
              ["a2", "t"],
            ]),
            activeTimeOrdered: true,
          }),
        ).toEqual({ kind: "none" });
      },
    );

    it("arranges the rows it can write when another row's server cannot store an order", () => {
      const plan = planSidebarThreadDrop({
        activeKey: "a2",
        activeSection: "active",
        target: {
          section: "active",
          pinnedOrder: [],
          activeOrder: ["offline", "a2", "a1"],
        },
        pinnedOrder: [],
        pinnedKeysById: new Map(),
        activeOrder: ["offline", "a1", "a2"],
        activeKeysById: new Map([
          ["offline", null],
          ["a1", null],
          ["a2", null],
        ]),
        activeReorderableKeys: new Set(["a1", "a2"]),
      });
      expect(plan.kind).toBe("move-active");
      if (plan.kind !== "move-active") return;
      expect(plan.assignments.map(({ id }) => id)).toEqual(["a2", "a1"]);
      const [a2, a1] = plan.assignments.map(({ orderKey }) => orderKey);
      expect(a2! < a1!).toBe(true);

      const above = planSidebarThreadDrop({
        activeKey: "a2",
        activeSection: "active",
        target: { section: "active", pinnedOrder: [], activeOrder: ["a2", "offline"] },
        pinnedOrder: [],
        pinnedKeysById: new Map(),
        activeOrder: ["offline", "a2"],
        activeKeysById: new Map([
          ["offline", "m"],
          ["a2", "t"],
        ]),
        activeReorderableKeys: new Set(["a2"]),
      });
      expect(above.kind === "move-active" && above.assignments[0]!.orderKey < "m").toBe(true);
    });

    describe("a drop beside a keyed row whose server cannot store an order", () => {
      // Rows with null keys are keyless; `writable` rows are the ones this client can reorder.
      const arranged = (
        plan: SidebarThreadDropPlan,
        order: readonly string[],
        keysById: ReadonlyMap<string, string | null>,
        writable: ReadonlySet<string>,
      ) => {
        expect(plan.kind).toBe("move-active");
        if (plan.kind !== "move-active") return;
        expect(plan.assignments.every(({ id }) => writable.has(id))).toBe(true);
        const keys = new Map(keysById);
        for (const { id, orderKey } of plan.assignments) keys.set(id, orderKey);
        // Every row that sorts by key reads back in the dropped order; keyless offline rows
        // sort outside the keyed run and are not part of it.
        const run = order.filter((key) => writable.has(key) || keysById.get(key) != null);
        const runKeys = run.map((key) => keys.get(key));
        expect(runKeys.every((key) => key != null)).toBe(true);
        expect(runKeys.every((key, index) => index === 0 || runKeys[index - 1]! < key!)).toBe(true);
      };
      const keysById = new Map<string, string | null>([
        ["a1", "d"],
        ["a2", null],
        ["x", "m"],
        ["s1", null],
        ["f1", null],
        ["y", "m"],
      ]);
      const writable = new Set(["a1", "a2", "s1", "f1"]);
      const board = {
        pinnedOrder: [],
        pinnedKeysById: new Map(),
        activeOrder: ["a1", "a2", "x"],
        activeKeysById: keysById,
        activeReorderableKeys: writable,
        supportsSettlement: true,
        supportsSections: true,
        customSectionIds: new Set(["focus"]),
        customOrders: new Map([["focus", ["f1", "y"]]]),
      };

      it("reorders within Active, keying only the rows it can write", () => {
        const order = ["a2", "a1", "x"];
        arranged(
          planSidebarThreadDrop({
            ...board,
            activeKey: "a1",
            activeSection: "active",
            target: { section: "active", pinnedOrder: [], activeOrder: order },
          }),
          order,
          keysById,
          writable,
        );
      });

      it.each([
        ["Settled", "settled" as const, { activeSettled: true }],
        ["Snoozed", "snoozed" as const, {}],
        ["the Queue", "active" as const, { fromQueue: true }],
      ])("takes a row from %s into Active", (_, activeSection, extra) => {
        const order = ["a1", "a2", "s1", "x"];
        arranged(
          planSidebarThreadDrop({
            ...board,
            ...extra,
            activeKey: "s1",
            activeSection,
            target: { section: "active", pinnedOrder: [], activeOrder: order },
          }),
          order,
          keysById,
          writable,
        );
      });

      it("takes a row into a custom section", () => {
        const plan = planSidebarThreadDrop({
          ...board,
          activeKey: "s1",
          activeSection: "active",
          target: {
            section: "custom:focus",
            pinnedOrder: [],
            activeOrder: ["a1", "a2", "x"],
            customAfter: "f1",
          },
        });
        arranged(plan, ["f1", "s1", "y"], keysById, writable);
        expect(plan.kind === "move-active" && plan.joinsSection).toBe("focus");
      });

      it.each([
        {
          name: "several offline rows",
          order: ["w1", "x1", "m", "w2", "x2", "w3"],
          keys: { w1: null, x1: "f", m: "w", w2: null, x2: "p", w3: null },
        },
        {
          name: "an offline row at the head",
          order: ["x1", "m", "w1"],
          keys: { x1: "c", m: "t", w1: null },
        },
        {
          name: "an offline row at the tail",
          order: ["w1", "m", "x1"],
          keys: { w1: null, m: "c", x1: "w" },
        },
        // Keyless offline rows sort above every keyed row in Active, so they sit at the head;
        // a drop above one is refused (the case below).
        {
          name: "every other row offline, keyed or not",
          order: ["k1", "k2", "x1", "m", "x2"],
          keys: { x1: "f", k1: null, m: null, x2: "p", k2: null },
        },
        {
          name: "an offline row the client has no key record for",
          order: ["u", "w1", "m", "x1"],
          keys: { w1: null, m: "c", x1: "w" },
        },
      ])("keeps every offline key with $name", ({ order, keys }) => {
        const keysById = new Map<string, string | null>(Object.entries(keys));
        const writable = new Set(order.filter((key) => key === "m" || key.startsWith("w")));
        arranged(
          planSidebarThreadDrop({
            ...board,
            activeKey: "m",
            activeSection: "active",
            target: { section: "active", pinnedOrder: [], activeOrder: order },
            activeOrder: order.filter((key) => key !== "m").concat("m"),
            activeKeysById: keysById,
            activeReorderableKeys: writable,
          }),
          order,
          keysById,
          writable,
        );
      });

      // A keyless row this client cannot write sorts above every keyed row, so a
      // drop above it cannot persist where it was dropped; the plan writes nothing.
      it.each([
        {
          name: "keyed or not",
          order: ["x1", "k1", "m", "x2", "k2"],
          keys: { x1: "f", k1: null, m: null, x2: "p", k2: null },
        },
        {
          name: "with no key record",
          order: ["w1", "m", "u", "x1"],
          keys: { w1: null, m: "c", x1: "w" },
        },
      ])("writes nothing for a drop above a keyless offline row, $name", ({ order, keys }) => {
        const keysById = new Map<string, string | null>(Object.entries(keys));
        const writable = new Set(order.filter((key) => key === "m" || key.startsWith("w")));
        const plan = planSidebarThreadDrop({
          ...board,
          activeKey: "m",
          activeSection: "active",
          target: { section: "active", pinnedOrder: [], activeOrder: order },
          activeOrder: order.filter((key) => key !== "m").concat("m"),
          activeKeysById: keysById,
          activeReorderableKeys: writable,
        });
        expect(plan).toEqual({ kind: "none" });
      });

      it("leaves a run that already sorts in place, and never reuses a hidden row's key", () => {
        const order = ["w1", "w2", "x1", "w3", "m", "x2"];
        const keysById = new Map<string, string | null>([
          ["w1", "b"],
          ["w2", "c"],
          ["x1", "f"],
          ["w3", null],
          ["m", "t"],
          ["x2", "p"],
          // A row outside this list, e.g. settled, keeps its key; "k" is the first fresh key.
          ["hidden", "k"],
        ]);
        const writable = new Set(["w1", "w2", "w3", "m"]);
        const plan = planSidebarThreadDrop({
          ...board,
          activeKey: "m",
          activeSection: "active",
          target: { section: "active", pinnedOrder: [], activeOrder: order },
          activeOrder: ["w1", "w2", "x1", "w3", "x2", "m"],
          activeKeysById: keysById,
          activeReorderableKeys: writable,
        });
        arranged(plan, order, keysById, writable);
        if (plan.kind !== "move-active") return;
        expect(plan.assignments.map(({ id }) => id)).toEqual(["w3", "m"]);
        expect(plan.assignments.some(({ orderKey }) => orderKey === "k")).toBe(false);
      });

      it("keeps fresh keys short in a long run, and skips a key that already matches", () => {
        const rows = Array.from({ length: 60 }, (_, index) => `w${index}`);
        const order = ["x1", "m", ...rows, "x2"];
        const keysById = new Map<string, string | null>([
          ["x1", "f"],
          ["m", null],
          ["x2", "g"],
          ...rows.map((row) => [row, null] as const),
        ]);
        const writable = new Set(["m", ...rows]);
        const plan = planSidebarThreadDrop({
          ...board,
          activeKey: "m",
          activeSection: "settled",
          activeSettled: true,
          target: { section: "active", pinnedOrder: [], activeOrder: order },
          activeOrder: order.filter((key) => key !== "m"),
          activeKeysById: keysById,
          activeReorderableKeys: writable,
        });
        arranged(plan, order, keysById, writable);
        if (plan.kind !== "move-active") return;
        expect(Math.max(...plan.assignments.map(({ orderKey }) => orderKey.length))).toBe(3);

        // "k" is the fresh key for the run's middle row between "f" and "p", and w1 already has it.
        const short = ["x1", "w0", "w1", "w2", "m", "x2"];
        const shortWritable = new Set(["w0", "w1", "w2", "m"]);
        const shortKeys = new Map<string, string | null>([
          ["x1", "f"],
          ["w0", null],
          ["w1", "k"],
          ["w2", null],
          ["m", null],
          ["x2", "p"],
        ]);
        const kept = planSidebarThreadDrop({
          ...board,
          activeKey: "m",
          activeSection: "active",
          target: { section: "active", pinnedOrder: [], activeOrder: short },
          activeOrder: ["x1", "m", "w0", "w1", "w2", "x2"],
          activeKeysById: shortKeys,
          activeReorderableKeys: shortWritable,
        });
        arranged(kept, short, shortKeys, shortWritable);
        expect(kept.kind === "move-active" && kept.assignments.map(({ id }) => id)).toEqual([
          "w0",
          "w2",
          "m",
        ]);
      });

      it("arranges a pinned drop the same way", () => {
        const order = ["p2", "p1", "x"];
        const pinnedKeysById = new Map<string, string | null>([
          ["p1", "d"],
          ["p2", null],
          ["x", "m"],
        ]);
        const plan = planSidebarThreadDrop({
          ...board,
          activeKey: "p1",
          activeSection: "pinned",
          target: { section: "pinned", pinnedOrder: order, activeOrder: [] },
          pinnedOrder: ["p1", "p2", "x"],
          pinnedKeysById,
          reorderableKeys: new Set(["p1", "p2"]),
        });
        expect(plan.kind).toBe("reorder-pinned");
        if (plan.kind !== "reorder-pinned") return;
        expect(plan.assignments.map(({ id }) => id).sort()).toEqual(["p1", "p2"]);
        const [p2, p1] = ["p2", "p1"].map(
          (id) => plan.assignments.find((assignment) => assignment.id === id)!.orderKey,
        );
        expect(p2! < p1! && p1! < "m").toBe(true);
      });

      const between = (left: string, right: string) => {
        const order = ["x1", "w1", "m", "x2"];
        const keysById = new Map<string, string | null>([
          ["x1", left],
          ["w1", null],
          ["m", null],
          ["x2", right],
        ]);
        const writable = new Set(["w1", "m"]);
        const plan = planSidebarThreadDrop({
          ...board,
          activeKey: "m",
          activeSection: "active",
          target: { section: "active", pinnedOrder: [], activeOrder: order },
          activeOrder: ["x1", "w1", "x2", "m"],
          activeKeysById: keysById,
          activeReorderableKeys: writable,
        });
        return { plan, order, keysById, writable };
      };
      const refusal = { kind: "refuse", reason: expect.stringContaining("can't store") };

      it("refuses, saying why, when the offline rows around it share a key", () => {
        expect(between("m", "m").plan).toEqual(refusal);
      });

      it.each([
        ["below", "ma", "p"],
        ["above", "f", "ma"],
      ])("places between offline rows whose key %s ends in a stray a", (_, left, right) => {
        const { plan, order, keysById, writable } = between(left, right);
        arranged(plan, order, keysById, writable);
      });

      it("re-keys a writable row that ties the offline row after it", () => {
        // Sorted by id, w before x on the shared key "m": the drop puts mv between them.
        const order = ["w", "mv", "x"];
        const keysById = new Map<string, string | null>([
          ["w", "m"],
          ["mv", "z"],
          ["x", "m"],
        ]);
        const writable = new Set(["w", "mv"]);
        arranged(
          planSidebarThreadDrop({
            ...board,
            activeKey: "mv",
            activeSection: "active",
            target: { section: "active", pinnedOrder: [], activeOrder: order },
            activeOrder: ["w", "x", "mv"],
            activeKeysById: keysById,
            activeReorderableKeys: writable,
          }),
          order,
          keysById,
          writable,
        );
      });

      it("refuses a Pinned or custom-section drop with no room the same way", () => {
        const keysById = new Map<string, string | null>([
          ["x1", "m"],
          ["w1", null],
          ["m", null],
          ["x2", "m"],
        ]);
        const writable = new Set(["w1", "m"]);
        expect(
          planSidebarThreadDrop({
            ...board,
            activeKey: "m",
            activeSection: "pinned",
            target: { section: "pinned", pinnedOrder: ["x1", "w1", "m", "x2"], activeOrder: [] },
            pinnedOrder: ["x1", "w1", "x2", "m"],
            pinnedKeysById: keysById,
            reorderableKeys: writable,
          }),
        ).toEqual(refusal);
        expect(
          planSidebarThreadDrop({
            ...board,
            activeKey: "m",
            activeSection: "active",
            target: {
              section: "custom:focus",
              pinnedOrder: [],
              activeOrder: [],
              customAfter: "w1",
            },
            customOrders: new Map([["focus", ["x1", "w1", "x2"]]]),
            activeKeysById: keysById,
            activeReorderableKeys: writable,
          }),
        ).toEqual(refusal);
      });
    });

    describe("reordering with cached offline configuration", () => {
      const onlineEnvironmentId = EnvironmentId.make("online");
      const offlineEnvironmentId = EnvironmentId.make("offline");
      const capabilities = {
        repositoryIdentity: true,
        threadPinning: true,
        threadPinReorder: true,
        threadActiveReorder: true,
      };
      const config = (environmentId: EnvironmentId) => ({
        environment: {
          environmentId,
          label: environmentId,
          platform: { os: "linux" as const, arch: "x64" as const },
          serverVersion: "0.1.1",
          capabilities,
        },
      });
      const serverConfigs = new Map([
        [onlineEnvironmentId, config(onlineEnvironmentId)],
        [offlineEnvironmentId, config(offlineEnvironmentId)],
      ]);
      const thread = (
        id: string,
        environmentId = onlineEnvironmentId,
        key: string | null = null,
      ) => ({
        id: ThreadId.make(id),
        environmentId,
        createdAt: `2026-03-09T${id === "offline" ? "12" : id === "online" ? "11" : "10"}:00:00.000Z`,
        activeOrderKey: key,
        pinOrderKey: key,
      });
      const keyOf = (entry: ReturnType<typeof thread>) =>
        scopedThreadKey(scopeThreadRef(entry.environmentId, entry.id));
      const online = thread("online");
      const offline = thread("offline", offlineEnvironmentId);
      const membership = (connectedEnvironmentIds = [onlineEnvironmentId]) =>
        resolveSidebarReorderableThreadKeys({
          threads: [online, offline],
          serverConfigs,
          connectedEnvironmentIds,
        });
      const planDrop = (input: {
        section: "active" | "pinned";
        rows: ReturnType<typeof thread>[];
        moved: ReturnType<typeof thread>;
        order: ReturnType<typeof thread>[];
        from?: "active" | "pinned";
        connectedEnvironmentIds?: EnvironmentId[];
      }) => {
        const writable = resolveSidebarReorderableThreadKeys({
          threads: input.rows,
          serverConfigs,
          connectedEnvironmentIds: input.connectedEnvironmentIds ?? [onlineEnvironmentId],
        });
        const sort = (rows: typeof input.rows) =>
          input.section === "active"
            ? sortActiveThreadsByOrderKey(rows)
            : sortPinnedThreadsByOrderKey(rows);
        const originalOrder = sort(input.rows).map(keyOf);
        const targetOrder = input.order.map(keyOf);
        const keysById = new Map(
          input.rows.map((entry) => [
            keyOf(entry),
            input.section === "active" ? activeThreadSortKey(entry) : entry.pinOrderKey,
          ]),
        );
        const plan = planSidebarThreadDrop({
          activeKey: keyOf(input.moved),
          activeSection: input.from ?? input.section,
          target: { section: input.section, pinnedOrder: targetOrder, activeOrder: targetOrder },
          pinnedOrder: originalOrder,
          activeOrder: originalOrder,
          pinnedKeysById: keysById,
          activeKeysById: keysById,
          reorderableKeys: writable.draggableThreadKeys,
          activeReorderableKeys: writable.activeReorderableThreadKeys,
        });
        const assignments =
          plan.kind === "move-active" || plan.kind === "reorder-pinned"
            ? plan.assignments
            : plan.kind === "pin"
              ? [
                  ...plan.extraAssignments,
                  ...(plan.orderKey === undefined
                    ? []
                    : [{ id: keyOf(input.moved), orderKey: plan.orderKey }]),
                ]
              : [];
        const assignedKeys = new Map(assignments.map(({ id, orderKey }) => [id, orderKey]));
        const actualOrder = sort(
          input.rows.map((entry) => ({
            ...entry,
            activeOrderKey: assignedKeys.get(keyOf(entry)) ?? entry.activeOrderKey,
            pinOrderKey: assignedKeys.get(keyOf(entry)) ?? entry.pinOrderKey,
          })),
        ).map(keyOf);

        return { plan, assignments, actualOrder, targetOrder };
      };

      it("excludes cached capable offline rows from both writable sets", () => {
        const writable = membership();

        expect([...writable.draggableThreadKeys]).toEqual([keyOf(online)]);
        expect([...writable.activeReorderableThreadKeys]).toEqual([keyOf(online)]);
        expect(serverConfigs.has(offlineEnvironmentId)).toBe(true);
      });

      it("updates membership through disconnect, reconnect, and missing configuration", () => {
        expect(membership([]).draggableThreadKeys.size).toBe(0);
        const connected = membership([onlineEnvironmentId, offlineEnvironmentId]);
        expect(connected.draggableThreadKeys.size).toBe(2);
        expect(connected.activeReorderableThreadKeys.size).toBe(2);

        const changed = resolveSidebarReorderableThreadKeys({
          threads: [online, offline],
          connectedEnvironmentIds: [onlineEnvironmentId, offlineEnvironmentId],
          serverConfigs: new Map([[onlineEnvironmentId, config(onlineEnvironmentId)]]),
        });
        expect([...changed.draggableThreadKeys]).toEqual([keyOf(online)]);
        expect([...changed.activeReorderableThreadKeys]).toEqual([keyOf(online)]);
      });

      it.each(["active", "pinned"] as const)(
        "replans a disconnected drag source in %s",
        (section) => {
          const bound = thread("offline", offlineEnvironmentId, "m");
          const moved = thread("online", onlineEnvironmentId, "t");
          const input = { section, rows: [bound, moved], moved, order: [moved, bound] };
          expect(planDrop(input).plan.kind).toBe(
            section === "active" ? "move-active" : "reorder-pinned",
          );

          const disconnected = planDrop({ ...input, connectedEnvironmentIds: [] });

          expect(disconnected.plan).toEqual({ kind: "none" });
          expect(disconnected.assignments).toEqual([]);
        },
      );

      it.each(["active", "pinned"] as const)("preserves a keyed offline bound in %s", (section) => {
        const bound = thread("offline", offlineEnvironmentId, "m");
        const moved = thread("online", onlineEnvironmentId, "t");
        const result = planDrop({ section, rows: [bound, moved], moved, order: [moved, bound] });

        expect(result.plan.kind).toBe(section === "active" ? "move-active" : "reorder-pinned");
        expect(result.assignments.map(({ id }) => id)).toEqual([keyOf(moved)]);
        expect(result.actualOrder).toEqual(result.targetOrder);
      });

      // FORK: upstream refuses a drop whose fallback would re-key a keyed offline row; the
      // fork arranges the writable rows around it instead (planReorderAroundFixedRows).
      // Upstream gives unarranged Active rows an implied key ahead of every arranged one,
      // so a keyed row cannot sit above them there; the Active arm drops below the bound instead.
      it.each(["active", "pinned"] as const)(
        "arranges around a keyed offline bound instead of rebalancing it in %s",
        (section) => {
          const bound = thread("offline", offlineEnvironmentId, "m");
          const neighbor = thread("neighbor");
          const result = planDrop({
            section,
            rows: [bound, online, neighbor],
            moved: online,
            order: section === "active" ? [neighbor, bound, online] : [bound, neighbor, online],
          });

          expect(result.plan.kind).toBe(section === "active" ? "move-active" : "reorder-pinned");
          expect(result.assignments.every(({ id }) => id !== keyOf(bound))).toBe(true);
          expect(result.actualOrder).toEqual(result.targetOrder);
        },
      );

      it("rejects crossing the frozen keyless boundary in pinned", () => {
        const bound = { ...offline, createdAt: "2026-03-09T10:00:00.000Z" };
        const result = planDrop({
          section: "pinned",
          rows: [bound, online],
          moved: online,
          order: [bound, online],
        });

        expect(result.plan).toEqual({ kind: "none" });
        expect(result.assignments).toEqual([]);
      });

      it.each([
        ["an unarranged", null],
        ["an arranged", "m"],
      ] as const)("moves %s thread anywhere around an offline one in active", (_, key) => {
        const neighbor = thread("neighbor");
        const moved = {
          ...thread("moved", onlineEnvironmentId, key),
          createdAt: "2026-03-09T09:00:00.000Z",
        };
        const rows = [offline, neighbor, moved];
        for (const order of [
          [moved, offline, neighbor],
          [offline, moved, neighbor],
        ]) {
          const result = planDrop({ section: "active", rows, moved, order });
          expect(result.assignments.map(({ id }) => id)).toEqual([keyOf(moved)]);
          expect(result.actualOrder).toEqual(result.targetOrder);
        }
      });

      it.each(["active", "pinned"] as const)(
        "allows realizable moves beside a frozen keyless row in %s",
        (section) => {
          const neighbor = thread("neighbor");
          const order =
            section === "active" ? [offline, neighbor, online] : [online, neighbor, offline];
          const result = planDrop({
            section,
            rows: [offline, online, neighbor],
            moved: online,
            order,
          });

          expect(result.plan.kind).toBe(section === "active" ? "move-active" : "reorder-pinned");
          expect(result.assignments.length).toBeGreaterThan(0);
          expect(result.assignments.every(({ id }) => id !== keyOf(offline))).toBe(true);
          expect(result.actualOrder).toEqual(result.targetOrder);
        },
      );

      it("checks fallback assignments to other rows at the pinned boundary", () => {
        const neighbor = thread("neighbor");
        const result = planDrop({
          section: "pinned",
          rows: [offline, online, neighbor],
          moved: online,
          order: [online, offline, neighbor],
        });

        expect(result.plan).toEqual({ kind: "none" });
      });

      it("rejects impossible pin placement across the pinned boundary", () => {
        const result = planDrop({
          section: "pinned",
          rows: [offline, online],
          moved: online,
          order: [offline, online],
          from: "active",
        });

        expect(result.plan).toEqual({ kind: "none" });
      });

      it("unpins a thread above an offline one in active", () => {
        const result = planDrop({
          section: "active",
          rows: [offline, online],
          moved: online,
          order: [online, offline],
          from: "pinned",
        });

        expect(result.assignments.map(({ id }) => id)).toEqual([keyOf(online)]);
        expect(result.actualOrder).toEqual(result.targetOrder);
      });
    });

    it("only changes lifecycle when the inbox is time-ordered", () => {
      const base = {
        pinnedOrder: ["p1"],
        pinnedKeysById: new Map([["p1", "m"]]),
        activeOrder: ["a1", "a2"],
        activeKeysById: new Map([
          ["a1", "f"],
          ["a2", "t"],
        ]),
        activeTimeOrdered: true,
      };
      expect(
        planSidebarThreadDrop({
          ...base,
          activeKey: "a1",
          activeSection: "active",
          target: { section: "active", pinnedOrder: ["p1"], activeOrder: ["a2", "a1"] },
        }),
      ).toEqual({ kind: "none" });
      expect(
        planSidebarThreadDrop({
          ...base,
          activeKey: "p1",
          activeSection: "pinned",
          target: { section: "active", pinnedOrder: [], activeOrder: ["a1", "p1", "a2"] },
        }),
      ).toEqual({
        kind: "move-active",
        order: null,
        assignments: [],
        unpin: true,
        unsettle: false,
        unsnooze: false,
      });
    });
  });
});

describe("toggleSidebarDraftQueue", () => {
  const toggle = (queued: boolean, canOperate: boolean) => {
    const calls: string[] = [];
    toggleSidebarDraftQueue({
      queued,
      remove: () => calls.push("remove"),
      checkOperate: () => {
        calls.push("check");
        return canOperate;
      },
      enqueue: () => calls.push("enqueue"),
    });
    return calls;
  };

  // As a drag onto the Queue: a draft this connection cannot operate would only fail at send.
  it("queues a draft only once the connection can operate it", () => {
    expect(toggle(false, false)).toEqual(["check"]);
    expect(toggle(false, true)).toEqual(["check", "enqueue"]);
  });

  it("removes a queued draft", () => {
    expect(toggle(true, false)).toEqual(["remove"]);
  });
});

describe("pendingSidebarRouteReveal", () => {
  it("keeps a revealed thread settled across a mount that reads no route params", () => {
    const reveal = { observedKey: null, pendingKey: null };
    expect(pendingSidebarRouteReveal(reveal, "env:a1")).toBe("env:a1");
    completeSidebarRouteReveal(reveal);

    // Back from Settings: location commits before the thread match does.
    expect(pendingSidebarRouteReveal(reveal, null)).toBeNull();
    expect(pendingSidebarRouteReveal(reveal, "env:a1")).toBeNull();

    expect(pendingSidebarRouteReveal(reveal, "env:b1")).toBe("env:b1");
  });

  it("keeps a pending reveal through a render without route params", () => {
    const reveal = { observedKey: null, pendingKey: null };
    pendingSidebarRouteReveal(reveal, "env:a1");
    expect(pendingSidebarRouteReveal(reveal, null)).toBeNull();
    expect(pendingSidebarRouteReveal(reveal, "env:a1")).toBe("env:a1");
  });
});

describe("resolveSidebarRouteReveal", () => {
  const scopedProjectKeys = new Set(["environment-test:project-scoped"]);
  const hidden = makeThreadFixture({ projectId: ProjectId.make("project-other") });
  const hiddenKey = "environment-test:thread-test";
  const findThread = (key: string) => (key === hiddenKey ? hidden : undefined);

  it("widens the scope for a newly opened thread the scope hides", () => {
    expect(
      resolveSidebarRouteReveal({
        reveal: { observedKey: "environment-test:other", pendingKey: null },
        routeKey: hiddenKey,
        routeKeyInPlace: false,
        isSearching: false,
        scopedProjectKeys,
        delegatedUnderParent: new Set(),
        findThread,
      }),
    ).toEqual({ pendingKey: hiddenKey, widensScope: true });
  });

  it("never widens for a thread whose reveal already completed", () => {
    // A remount's once-per-mount scroll must keep the scope the user chose.
    expect(
      resolveSidebarRouteReveal({
        reveal: { observedKey: hiddenKey, pendingKey: null },
        routeKey: hiddenKey,
        routeKeyInPlace: false,
        isSearching: false,
        scopedProjectKeys,
        delegatedUnderParent: new Set(),
        findThread,
      }),
    ).toEqual({ pendingKey: null, widensScope: false });
  });

  it("widens again for a thread reopened before the thread between them listed its row", () => {
    // The user scoped away from the open thread, then went to a thread whose row
    // never mounted, then came back.
    const reveal = { observedKey: hiddenKey, pendingKey: null };
    const resolve = (routeKey: string) =>
      resolveSidebarRouteReveal({
        reveal,
        routeKey,
        routeKeyInPlace: false,
        isSearching: false,
        scopedProjectKeys,
        delegatedUnderParent: new Set(),
        findThread,
      });
    resolve("environment-test:unlisted");
    expect(resolve(hiddenKey)).toEqual({ pendingKey: hiddenKey, widensScope: true });
  });

  it("holds a pending reveal without widening while searching", () => {
    expect(
      resolveSidebarRouteReveal({
        reveal: { observedKey: hiddenKey, pendingKey: hiddenKey },
        routeKey: hiddenKey,
        routeKeyInPlace: false,
        isSearching: true,
        scopedProjectKeys,
        delegatedUnderParent: new Set(),
        findThread,
      }),
    ).toEqual({ pendingKey: hiddenKey, widensScope: false });
  });
});

describe("sidebarFolderExpansionKeys", () => {
  it("honors a collapse the legacy sidebar saved under a member's cwd", () => {
    const keys = sidebarFolderExpansionKeys({
      projectKey: "github.com/pingdotgg/t3code",
      memberProjects: [{ physicalProjectKey: "local:/code/t3code", workspaceRoot: "/code/t3code" }],
    });
    const cwdKey = keys.at(-1)!;

    expect(resolveProjectExpanded({}, keys)).toBe(true);
    expect(resolveProjectExpanded({ [cwdKey]: false }, keys)).toBe(false);
    expect(resolveProjectExpanded({ [keys[0]!]: true, [cwdKey]: false }, keys)).toBe(true);
  });
});

describe("groupSidebarThreadsByProject", () => {
  it("puts each thread in its project's folder and drops empty projects unless kept", () => {
    const remoteEnvironmentId = EnvironmentId.make("environment-remote");
    const t3code = ProjectId.make("t3code");
    const t3codeRemote = ProjectId.make("t3code-remote");
    const fleet = ProjectId.make("fleet");
    const thread = (id: string, environmentId: EnvironmentId, projectId: ProjectId) => ({
      id,
      environmentId,
      projectId,
    });
    const groups = [
      {
        projectKey: "t3code",
        memberProjectRefs: [
          { environmentId: localEnvironmentId, projectId: t3code },
          { environmentId: remoteEnvironmentId, projectId: t3codeRemote },
        ],
      },
      {
        projectKey: "fleet",
        memberProjectRefs: [{ environmentId: localEnvironmentId, projectId: fleet }],
      },
      {
        projectKey: "notes",
        memberProjectRefs: [
          { environmentId: localEnvironmentId, projectId: ProjectId.make("notes") },
        ],
      },
    ];

    const threads = [
      thread("a", localEnvironmentId, t3code),
      thread("orphan", localEnvironmentId, ProjectId.make("deleted")),
      thread("b", remoteEnvironmentId, t3codeRemote),
    ];
    const summarize = (keepEmpty: (group: (typeof groups)[number]) => boolean) =>
      groupSidebarThreadsByProject(groups, threads, keepEmpty).map((folder) => ({
        projectKey: folder.group.projectKey,
        threads: folder.threads.map((entry) => entry.id),
      }));

    expect(summarize(() => true)).toEqual([
      { projectKey: "t3code", threads: ["a", "b"] },
      { projectKey: "fleet", threads: [] },
      { projectKey: "notes", threads: [] },
    ]);
    expect(summarize(() => false)).toEqual([{ projectKey: "t3code", threads: ["a", "b"] }]);
    // A pinned project keeps its empty folder while other empty projects drop out.
    expect(summarize((group) => group.projectKey === "fleet")).toEqual([
      { projectKey: "t3code", threads: ["a", "b"] },
      { projectKey: "fleet", threads: [] },
    ]);
  });
});

describe("resolveSidebarFolderDot", () => {
  it("flags the most urgent hidden thread and stays quiet otherwise", () => {
    const idle = {
      hasActionableProposedPlan: false,
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      interactionMode: "default" as const,
      latestRun: makeLatestRun(),
      lastVisitedAt: "2026-03-09T10:06:00.000Z",
      runtime: null,
    };
    const runtime = {
      status: "running" as const,
      activeRunId: null,
      providerInstanceId: ProviderInstanceId.make("codex"),
      providerName: "Codex",
      lastError: null,
      updatedAt: "2026-03-09T10:00:00.000Z",
    };
    const working = { ...idle, runtime };
    const unread = { ...idle, lastVisitedAt: "2026-03-09T10:04:00.000Z" };
    const limited = {
      ...idle,
      runtime: { ...runtime, status: "failed" as const, lastErrorClass: "usage_limit" as const },
    };

    expect(resolveSidebarFolderDot([idle])).toBeNull();
    // A waiting thread stays quiet even with an unread completion, like its row.
    expect(
      resolveSidebarFolderDot([{ ...unread, runtime: { ...runtime, status: "idle" as const } }]),
    ).toBeNull();
    expect(resolveSidebarFolderDot([idle, working])).toBe("working");
    expect(resolveSidebarFolderDot([working, unread])).toBe("unread");
    expect(resolveSidebarFolderDot([unread, limited])).toBe("attention");
  });
});

describe("shouldCreateNewThreadInCurrentProject", () => {
  it("opens the picker when several projects are open, or only archived ones exist", () => {
    expect(shouldCreateNewThreadInCurrentProject(false, 2, 3)).toBe(false);
    expect(shouldCreateNewThreadInCurrentProject(false, 0, 2)).toBe(false);
    expect(shouldCreateNewThreadInCurrentProject(false, 1, 3)).toBe(true);
    expect(shouldCreateNewThreadInCurrentProject(false, 0, 0)).toBe(true);
    expect(shouldCreateNewThreadInCurrentProject(true, 2, 2)).toBe(true);
  });
});

describe("resolveScopedNewThreadProjectRef", () => {
  const local = { environmentId: "env-local", projectId: "api" };
  const remote = { environmentId: "env-remote", projectId: "api-remote" };
  const api = { environmentId: "env-local", id: "api", memberProjectRefs: [local, remote] };
  const web = {
    environmentId: "env-local",
    id: "web",
    memberProjectRefs: [{ environmentId: "env-local", projectId: "web" }],
  };
  const viewedWeb = { environmentId: "env-local", projectId: "web" };

  it("starts in the one scoped project even while another project's thread is open", () => {
    expect(
      resolveScopedNewThreadProjectRef({
        shiftKey: false,
        scopedProjectGroups: [api],
        viewed: viewedWeb,
      }),
    ).toBe(local);
    expect(
      resolveScopedNewThreadProjectRef({
        shiftKey: false,
        scopedProjectGroups: [api],
        viewed: null,
      }),
    ).toBe(local);
  });

  it("keeps the viewed thread's environment when that thread is in the scoped project", () => {
    expect(
      resolveScopedNewThreadProjectRef({
        shiftKey: false,
        scopedProjectGroups: [api],
        viewed: { environmentId: "env-remote", projectId: "api-remote" },
      }),
    ).toBe(remote);
  });

  it("leaves Shift+click, no scope and several scoped projects to the existing rule", () => {
    expect(
      resolveScopedNewThreadProjectRef({
        shiftKey: true,
        scopedProjectGroups: [api],
        viewed: viewedWeb,
      }),
    ).toBeNull();
    expect(
      resolveScopedNewThreadProjectRef({
        shiftKey: false,
        scopedProjectGroups: [],
        viewed: viewedWeb,
      }),
    ).toBeNull();
    expect(
      resolveScopedNewThreadProjectRef({
        shiftKey: false,
        scopedProjectGroups: [api, web],
        viewed: viewedWeb,
      }),
    ).toBeNull();
  });
});

describe("filterSidebarProjectScopeItems", () => {
  it("hides Add project and All projects while searching", () => {
    const items = [
      { value: ADD_PROJECT_SCOPE_ITEM_VALUE, label: "Add project" },
      { value: "all", label: "All projects" },
      { value: "p1", label: "project" },
    ];
    const filter = (query: string) =>
      filterSidebarProjectScopeItems({
        items,
        query,
        matches: (item, q) => item.label.includes(q),
      }).map((item) => item.value);

    expect(filter("")).toEqual([ADD_PROJECT_SCOPE_ITEM_VALUE, "all", "p1"]);
    expect(filter("project")).toEqual(["p1"]);
  });
});

describe("filterSidebarV2VisibleThreads", () => {
  it("lists a moved thread once, where it continues", () => {
    const here = EnvironmentId.make("environment-here");
    const there = EnvironmentId.make("environment-there");
    const thread = (environmentId: EnvironmentId, id: string) => ({
      environmentId,
      id: ThreadId.make(id),
      projectId: "project",
      archivedAt: null,
      lineage: {
        rootThreadId: ThreadId.make(id),
        parentThreadId: null,
        relationshipToParent: null,
      },
    });
    const visible = filterSidebarV2VisibleThreads(
      [
        {
          ...thread(here, "thread-left-behind"),
          handoff: {
            state: "departed" as const,
            environmentId: there,
            handoffId: "handoff-1",
            label: "There",
            threadId: ThreadId.make("thread-continues"),
          },
        },
        thread(there, "thread-continues"),
      ],
      null,
      new Set(),
    );
    expect(visible.map((entry) => entry.id)).toEqual(["thread-continues"]);

    // An archived continuation is not listed, so the copy left behind still is.
    const left = {
      ...thread(here, "thread-left"),
      handoff: {
        state: "departed" as const,
        environmentId: there,
        handoffId: "handoff-2",
        label: "There",
        threadId: ThreadId.make("thread-archived-there"),
      },
    };
    const archived = { ...thread(there, "thread-archived-there"), archivedAt: "2026-01-01" };
    expect(
      filterSidebarV2VisibleThreads([left, archived], null, new Set()).map((entry) => entry.id),
    ).toEqual(["thread-left"]);
  });
});
