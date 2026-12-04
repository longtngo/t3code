import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { msg, T, useGT, useMessages, plural, part } from "gt-react";
import { m } from "../i18n/messages";
import { attachSidebarTree } from "../lib/sidebarTree";
import { type EnvironmentId, type ScopedProjectRef } from "@t3tools/contracts";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import {
  dropThreadContext,
  endThreadContextDrag,
  moveThreadContextDrag as moveThreadContextDragGhost,
} from "./chat/threadContextDrag";
import { discardComposerDraft } from "../lib/discardComposerDraft";
import { requestCustomSnooze } from "./CustomSnoozeDialog";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import {
  DndContext,
  DragOverlay,
  getClientRect,
  useDndContext,
  useSensor,
  useSensors,
  type AutoScrollOptions,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type Modifier,
} from "@dnd-kit/core";
import { SortableContext, useSortable } from "@dnd-kit/sortable";
import { restrictToFirstScrollableAncestor, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  canSnooze,
  effectiveSnoozed,
  threadWokeAt,
} from "@t3tools/client-runtime/state/thread-settled";
import {
  asLaunchingThread,
  createInboxReturnTracker,
  isThreadWorking,
} from "@t3tools/client-runtime/state/thread-inbox";
import { activeThreadSortKey, sortSettledThreads } from "@t3tools/client-runtime/state/thread-sort";
import {
  nextShownOrder,
  threadSearchMatchKey,
  threadSearchSubject,
  type ShownOrder,
} from "@t3tools/client-runtime/state/thread-search";
import { foldSearchQuery, rankMessageMatches } from "@t3tools/shared/paletteSearch";
import { findForMessageMatch, openThreadFindOnQuery } from "./chat/threadFindStore";
import {
  threadRuntimeCanArchive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  parseScopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationOperateScope,
  type ContextMenuSource,
  ProjectId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import {
  resolveListedAncestorThreadRef,
  type OlderSettledScope,
} from "@t3tools/client-runtime/state/threads";

import {
  CheckIcon,
  ChevronDownIcon,
  EllipsisIcon,
  FolderIcon,
  FolderPlusIcon,
  PlusIcon,
  SettingsIcon,
} from "lucide-react";
import {
  memo,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { type AnyRouter, type HistoryState, useMatches, useRouter } from "@tanstack/react-router";

import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { isElectron } from "../env";
import {
  resolveShortcutCommand,
  shortcutLabelForCommand,
  threadJumpCommandForIndex,
  threadJumpIndexFromCommand,
  threadTraversalDirectionFromCommand,
} from "../keybindings";
import { isModelPickerOpen } from "../modelPickerVisibility";
import { isMacPlatform } from "~/lib/utils";
import { readLocalApi } from "../localApi";
import { configuredHostedAppUrl } from "../hostedPairing";
import { useSidebarPendingFileDropStore } from "../sidebarPendingFileDropStore";
import { SidebarFolderDrop } from "./sidebar/SidebarFolderDrop";
import {
  groupIconFallbacks,
  pickableProjectGroups,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import {
  buildSidebarProjectPickerEntries,
  projectGroupsSpanEnvironments,
  resolveSidebarProjectScopeKeys,
  getSidebarProjectSettingsKey,
  type SidebarProjectSnapshot,
} from "../sidebarProjectGrouping";
import { resolveProjectExpanded, useUiStateStore } from "../uiStateStore";
import {
  getThreadKeysToDeselectAfterDelete,
  useThreadSelectionStore,
} from "../threadSelectionStore";
import {
  canTurnThreadIntoProject,
  useAcknowledgeThreadWoke,
  useThreadActions,
} from "../hooks/useThreadActions";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useOrderWhileOpen } from "../hooks/useOrderWhileOpen";
import { useProjectPin } from "../hooks/useProjectGroupUpdate";
import { useSidebarProjectGroups } from "../hooks/useSidebarProjectGroups";
import { isCommandPaletteOpen, openCommandPalette } from "../commandPaletteBus";
import { registerSettleAndAdvance } from "../settleAndAdvance";
import { resolveThreadActionProjectRef, startNewThreadFromContext } from "../lib/chatThreadActions";
import { useClientSettings } from "../hooks/useSettings";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { useNowMinute } from "../hooks/useNowMinute";
import {
  useEnvironmentIdentities,
  useConnectedEnvironmentIds,
  useEnvironmentMachines,
  usePrimaryEnvironmentId,
} from "../state/environments";
import {
  readThreadShell,
  useAllEnvironmentProjectSnapshotsReady,
  useDelegatedUnderParent,
  useProjects,
  useServerConfigs,
  useQuietThreadShells,
} from "../state/entities";
import { environmentPresentations } from "../state/presentation";
import { primaryServerKeybindingsAtom } from "../state/server";
import { environmentProjects } from "../state/projects";
import { threadEnvironment } from "../state/threads";
import { useOlderSettledShelf, useOlderSettledShelfGrowth } from "../state/olderSettledShelf";
import { useThreadSearch } from "../state/queries";
import { threadTriagePermitted, useOrchestrationCommand } from "../state/use-orchestration-command";
import { readEnvironmentScope, useEnvironmentScope } from "../state/session";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { canShareWithGuestAtom } from "./chat/guestShareAvailability";
import { openGuestShareDialog } from "./chat/guestShareDialogState";
import { threadCanStartHandoff } from "@t3tools/client-runtime/state/peerLinks";
import { openThreadWorkspaceDialog, readCanMoveThreadWorkspace } from "../state/threadWorkspace";
import { openThreadHandoffDialog, readCanMoveThreads } from "../state/threadHandoff";
import {
  buildThreadRouteParams,
  resolveActiveThreadRouteRef,
  resolveThreadRouteTarget,
} from "../threadRoutes";
import type { SidebarThreadSummary } from "../types";
import { sidebarRowLayoutFor, type SidebarRowLayout } from "./sidebar/sidebarRowLayout";
import { cn } from "~/lib/utils";
import { ProjectEnvironmentBadge } from "./ProjectEnvironmentBadge";
import { ProjectRowActions } from "./ProjectComboboxRow";
import {
  buildDraftActionMenuItems,
  buildThreadActionMenuItems,
  resolveSidebarSectionMoveAction,
  canMarkLatestRunUnread,
  isThreadTriageAction,
  threadActionRequiresOperate,
} from "./threadActionMenu.logic";
import {
  applySidebarThreadDrop,
  sidebarListedThreads,
  groupSidebarThreadsByProject,
  sidebarFolderExpansionKeys,
  buildBulkTitleRegenerationContextMenuItem,
  buildBulkUnpinContextMenuItem,
  deleteSelectedThreadEntries,
  ADD_PROJECT_SCOPE_ITEM_VALUE,
  filterSidebarProjectScopeItems,
  filterSidebarV2VisibleThreads,
  firstValidTimestampMs,
  isSidebarNestedLinkClick,
  isTrailingDoubleClick,
  holdSidebarDrop,
  planSidebarThreadDrop,
  projectSidebarHeldDrop,
  sidebarHeldRows,
  sidebarShownQueueEntries,
  runSidebarDropCommands,
  sidebarDropDestinationKeys,
  sidebarOptimisticDrop,
  sidebarDropUnqueue,
  sidebarDropPlanInput,
  type SidebarDropBoard,
  type SidebarDropCommands,
  type SidebarOptimisticDrop,
  reduceSidebarProjectScopeMenuState,
  shouldReleaseOptimisticDrop,
  useSidebarDropHold,
  sidebarRestingSection,
  resolveAdjacentThreadId,
  resolveSidebarSweepKeys,
  resolveSidebarDropVerb,
  isSidebarDragCandidate,
  routeSidebarDragEnd,
  runSidebarSnoozeDrop,
  runSidebarEnqueueDrop,
  toggleSidebarDraftQueue,
  startSidebarPlaceDrop,
  nextSidebarDragOver,
  sidebarReleaseSnoozeState,
  sidebarDragListItems,
  sidebarDragLostItsRow,
  sidebarDragQueueEntryCount,
  sidebarPickupRefused,
  sidebarQueueBlockEntries,
  sidebarQueuePlacement,
  sidebarSnoozeDropAllowed,
  sidebarSnoozeZoneIds,
  type SidebarDragOrigin,
  type SidebarDragOverState,
  sidebarSectionCounts,
  buildSidebarListItems,
  customSectionHeaderId,
  countSidebarThreads,
  customSidebarSection,
  customSidebarSectionId,
  isCustomSidebarSection,
  resolveSidebarReorderableThreadKeys,
  searchSidebarThreads,
  shouldCreateNewThreadInCurrentProject,
  resolveScopedNewThreadProjectRef,
  shouldNavigateAfterThreadPark,
  sidebarThreadKeyAtY,
  sortInboxThreadsByReturn,
  sortPinnedThreadsForSidebar,
  sortThreadsForSidebar,
  sortWorkingThreadsBySend,
  useSnoozeWakeClock,
  threadShortcutContext,
  useThreadJumpHintsVisible,
  type SidebarSection,
  animateSidebarLayoutChanges,
} from "./Sidebar.logic";
import {
  addToQueueOrSayWhy,
  readThreadQueueMenuState,
  runThreadQueueMenuAction,
} from "../threadQueueAdd";
import { useSidebarSectionCommands, useSidebarSections } from "../sidebarCustomSections";
import { sidebarSectionMoveState, type SidebarSectionView } from "../sidebarCustomSections.logic";
import {
  QUEUE_DROP_ID,
  ForeignQueueRow,
  QUEUE_EXPANDED_KEY,
  SidebarQueueBlock,
  queuedOnAnotherDevice,
  type QueueRowSortableBag,
} from "./SidebarQueueBlock";
import { threadQueueEntryKey, type ThreadQueueEntry } from "../threadQueueRules";
import { queueDeviceId, useThreadQueueStore } from "../threadQueueStore";

import {
  createSidebarCollisionDetection,
  createSidebarSortingStrategy,
  pointerOverVisibleRect,
  restrictBelowSidebarLabel,
  sidebarDragLabelsShift,
  sidebarSnoozeHintState,
  sidebarQueueBoundary,
  sidebarSortableIds,
  sidebarStrategyDragInput,
  SHOW_MORE_ID,
  SNOOZED_PLACEHOLDER_ID,
  type SidebarSnoozeHint,
} from "./Sidebar.drag";
import { SidebarPointerSensor } from "./Sidebar.pointer";
import { createSidebarListMotion } from "./Sidebar.motion";
import { createSidebarShiftGuard } from "./Sidebar.shiftGuard";
import {
  pickSnoozePreset,
  resolveSnoozePresets,
  snoozeWakeLabel,
  type SnoozePreset,
} from "./Sidebar.snooze";
import { ProjectFavicon } from "./ProjectFavicon";
import { deriveProviderEntriesByEnvironment } from "../providerInstances";
import { useStableCallback } from "../hooks/useStableCallback";
import {
  resolveSidebarRouteReveal,
  type SidebarRouteReveal,
  useActiveRowReveal,
} from "./sidebar/routeReveal";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { titleRegenerationToast } from "./threadTitleRegenerationToast";
import { copyThreadReference } from "../lib/copyThreadReference";
import { threadChipCopyTarget } from "@t3tools/client-runtime/thread-reference";
import { Button } from "./ui/button";
import { isProjectPinShortcut, ProjectPinButton } from "./ProjectPinButton";
import { blockConfirmationShortcut, isInsideKeybindingCapture } from "../shortcuts/dispatcher";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxSearchInput,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxTrigger,
  useComboboxFilter,
} from "./ui/combobox";
import { SidebarContent, SidebarGroup, useSidebarMobile } from "./ui/sidebar";
import { SidebarChromeFooter, SidebarChromeHeader } from "./sidebar/SidebarChrome";
import { isSidebarUtilityPage } from "./sidebar/mainAppLocation";
import { onNavigationBlocked } from "../lib/navigationBlockers";
import { SidebarHeaderIconButton, SidebarThreadHeader } from "./sidebar/SidebarThreadHeader";
import { TooltipScrollDismissArea } from "./ui/tooltip";
import {
  composerDraftHasUserContent,
  DraftId,
  useComposerDraftStore,
  type DraftSessionState,
  usePromotingDraftThreadKeys,
} from "../composerDraftStore";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import {
  SIDEBAR_SORTABLE_DRAG_DISABLED,
  SidebarSearchResultRow,
  SidebarThreadRow,
  SortableThreadRow,
  type SidebarProviderEntry,
  type SidebarSweepAction,
  type SidebarThreadRowProps,
  type SortableThreadRowBag,
} from "./sidebar/SidebarThreadRow";
import {
  draftCardHeightRem,
  draftTerminalLabel,
  SidebarDraftBlock,
  SidebarDraftRow,
  useDraftTerminalLabels,
  useSidebarDrafts,
} from "./sidebar/SidebarDraftBlock";
import {
  SidebarProjectFolderHeader,
  sidebarFolderRowId,
} from "./sidebar/SidebarProjectFolderHeader";
import {
  SidebarDragBoundary,
  SidebarSectionHeader,
  SidebarSectionPlaceholder,
  SortableSidebarMarker,
} from "./sidebar/SidebarListMarkers";
import { CSS } from "@dnd-kit/utilities";
import { CollapsibleSectionHeader } from "./ui/collapsible-section-header";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";

declare module "@tanstack/react-router" {
  interface HistoryState {
    sidebarFileDropId?: string;
  }
}

let nextFileDropNavigationId = 0;
// FORK: a module function, so the React Compiler does not read the bump as a render-time write.
const nextFileDropNavigationKey = () => `sidebar-file-drop-${(nextFileDropNavigationId += 1)}`;

function sameSidebarProviderEntries(
  left: ReadonlyMap<string, SidebarProviderEntry>,
  right: ReadonlyMap<string, SidebarProviderEntry>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [instanceId, entry] of right) {
    const other = left.get(instanceId);
    if (
      other === undefined ||
      other.driverKind !== entry.driverKind ||
      other.enabled !== entry.enabled ||
      other.displayName !== entry.displayName ||
      other.accentColor !== entry.accentColor ||
      other.acpRegistryAgentId !== entry.acpRegistryAgentId ||
      other.acpRegistryIconUrl !== entry.acpRegistryIconUrl ||
      other.models !== entry.models
    ) {
      return false;
    }
  }
  return true;
}

// Resolve providers per environment because default instance ids collide across environments.
export const sidebarProviderEntriesAtom = Atom.make((get) => {
  const providersByEnvironment = get(environmentPresentations.providersByEnvironmentAtom);
  const derived = deriveProviderEntriesByEnvironment(
    [...get(environmentPresentations.serverConfigsAtom)].map(
      ([environmentId, config]) =>
        [environmentId, providersByEnvironment.get(environmentId) ?? [], config.settings] as const,
    ),
  );
  const previous = Option.getOrNull(
    get.self<ReadonlyMap<string, ReadonlyMap<string, SidebarProviderEntry>>>(),
  );
  const next = new Map<string, ReadonlyMap<string, SidebarProviderEntry>>();
  let changed = previous === null || previous.size !== derived.size;
  for (const [environmentId, entries] of derived) {
    const prior = previous?.get(environmentId);
    if (prior !== undefined && sameSidebarProviderEntries(prior, entries)) {
      next.set(environmentId, prior);
    } else {
      next.set(environmentId, entries);
      changed = true;
    }
  }
  return !changed && previous !== null ? previous : next;
}).pipe(Atom.withLabel("sidebar-provider-entries"));

const EMPTY_PROVIDER_ENTRIES: ReadonlyMap<string, SidebarProviderEntry> = new Map();
const EMPTY_THREADS: readonly EnvironmentThreadShell[] = [];
const EMPTY_DRAFT_IDS: readonly DraftId[] = [];

const FOLDER_PREVIEW_COUNT = 6;
const SETTLED_TAIL_INITIAL_COUNT = 10;
const SETTLED_TAIL_PAGE_COUNT = 25;
const REVEAL_ROW_CLASS_NAME =
  "flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-left text-sm text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground aria-disabled:cursor-default";
const SETTLED_SHELF_EXPANDED_KEY = "t3code:sidebar:settled-expanded";
const SNOOZED_SHELF_EXPANDED_KEY = "t3code:sidebar:snoozed-expanded";
const WORKING_SHELF_EXPANDED_KEY = "t3code:sidebar:working-expanded";
// Per device, one key for every custom section: the ids the user collapsed.
const CUSTOM_SECTIONS_COLLAPSED_KEY = "t3code:sidebar:custom-sections-collapsed";
// Module-level so the useLocalStorage default keeps one identity across renders.
const NO_COLLAPSED_SECTION_IDS: readonly string[] = [];
// Stable while there are no sections, so navigation does not rebuild the sortable list.
const NO_CUSTOM_BLOCKS: readonly never[] = [];
const CollapsedCustomSectionIds = Schema.Array(Schema.String);

const inboxReturns = createInboxReturnTracker();

interface SidebarThreadPartitionInput {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  /** Tasks linked environments run for a listed thread; they show under it. */
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly serverConfigs: ReadonlyMap<EnvironmentId, EnvironmentServerConfig>;
  readonly connectedEnvironmentIds: readonly EnvironmentId[];
  readonly optimisticDrop: SidebarOptimisticDrop | null;
  readonly workingShelfEnabled: boolean;
  // A queued thread renders in the Queue instead of its section.
  readonly queuedKeys: ReadonlySet<string>;
  readonly customSectionIds: ReadonlySet<string>;
  /** Boring mode: folders list active threads by the user's latest message. */
  readonly sortActiveBySend: boolean;
  // Snooze wakes, the queued-turn grace and the Working shelf's exit grace depend
  // on the clock, so the minute tick, the precise snooze-wake tick and the inbox
  // tracker's expiry version are inputs: a new key repartitions.
  readonly clockKey: string;
}

function scrollSidebarToTop(content: HTMLElement | null) {
  content?.closest("[data-slot=scroll-area-viewport]")?.scrollTo({ top: 0 });
}

function threadShellKey(thread: Pick<SidebarThreadSummary, "environmentId" | "id">): string {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

const NO_DRAGGED_ORDER: readonly string[] = [];
const NO_DRAGGED_ORDERS: {
  readonly settledOrder: readonly string[];
  readonly activeOrder: readonly string[] | undefined;
} = { settledOrder: NO_DRAGGED_ORDER, activeOrder: undefined };

function resolveDraggedOrders(input: {
  readonly drag: { readonly activeKey: string; readonly occurredAt: string };
  readonly threadByKey: ReadonlyMap<string, EnvironmentThreadShell>;
  readonly settledThreads: readonly EnvironmentThreadShell[];
  readonly activeThreads: readonly EnvironmentThreadShell[];
  readonly workingShelfEnabled: boolean;
}): typeof NO_DRAGGED_ORDERS {
  const { drag, threadByKey, settledThreads, activeThreads, workingShelfEnabled } = input;
  const thread = threadByKey.get(drag.activeKey);
  if (thread === undefined) return NO_DRAGGED_ORDERS;
  const others = (list: readonly EnvironmentThreadShell[]) =>
    list.filter((candidate) => threadShellKey(candidate) !== drag.activeKey);
  return {
    settledOrder: sortSettledThreads([
      ...others(settledThreads),
      applySidebarThreadDrop(thread, "settled", drag.occurredAt),
    ]).map(threadShellKey),
    activeOrder: workingShelfEnabled
      ? sortInboxThreadsByReturn(
          [...others(activeThreads), applySidebarThreadDrop(thread, "active", drag.occurredAt)],
          inboxReturns.returnedAt,
        ).map(threadShellKey)
      : undefined,
  };
}

function routeThreadOnly(
  threads: readonly EnvironmentThreadShell[],
  routeThreadKey: string | null,
): readonly EnvironmentThreadShell[] {
  if (routeThreadKey === null) return EMPTY_THREADS;
  const routeThread = threads.find((thread) => threadShellKey(thread) === routeThreadKey);
  return routeThread === undefined ? EMPTY_THREADS : [routeThread];
}

// Separate hooks cache maps independently of later Sidebar hooks and preserve dnd-kit inputs.
function useSidebarThreads(input: {
  readonly projectScopeKey: string | null;
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  readonly serverConfigs: ReadonlyMap<EnvironmentId, EnvironmentServerConfig>;
  readonly connectedEnvironmentIds: readonly EnvironmentId[];
  readonly optimisticDrop: SidebarOptimisticDrop | null;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly routeRowThreadKey: string | null;
  readonly queueEntries: readonly ThreadQueueEntry[];
  readonly sidebarSections: readonly SidebarSectionView[] | null;
  readonly queueExpanded: boolean;
  readonly departingThreadKey: string | null;
  // Set in boring mode: the project groups to fold active threads into, in order.
  readonly folderGroups: readonly SidebarProjectSnapshot[] | null;
  // Keeps folders with no active threads, so a project the user filtered to or pinned can start one.
  readonly keepEmptyFolders: (group: SidebarProjectSnapshot) => boolean;
}) {
  const {
    projectScopeKey,
    scopedProjectKeys,
    serverConfigs,
    connectedEnvironmentIds,
    optimisticDrop,
    threads,
    delegatedUnderParent,
    routeRowThreadKey,
    queueEntries,
    sidebarSections,
    queueExpanded,
    departingThreadKey,
    folderGroups,
    keepEmptyFolders: keepEmpty,
  } = input;
  const shelfRouteThreadKey = routeRowThreadKey === departingThreadKey ? null : routeRowThreadKey;
  // A held join renders in its section, not in the Queue.
  const shownQueueEntries = sidebarShownQueueEntries(queueEntries, optimisticDrop);
  const shownQueuedKeys = new Set(shownQueueEntries.map(threadQueueEntryKey));
  const customSectionIds = new Set((sidebarSections ?? []).map((section) => section.id));
  // Folders already separate the work, so boring mode has no Working shelf.
  const workingShelfEnabled =
    useClientSettings((s) => s.sidebarWorkingShelfEnabled) && folderGroups === null;
  const threadLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const inboxReturnsVersion = useSyncExternalStore(
    inboxReturns.subscribe,
    inboxReturns.getSnapshot,
  );
  const nowMinute = useNowMinute();
  // Minute-quantized clocks would delay second-precise snooze wakes by up to a minute.
  const snoozeWakeClock = useSnoozeWakeClock(threads);
  const [settledShelfExpanded, setSettledShelfExpanded] = useLocalStorage(
    SETTLED_SHELF_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  const [snoozedShelfExpanded, setSnoozedShelfExpanded] = useLocalStorage(
    SNOOZED_SHELF_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  const [workingShelfExpanded, setWorkingShelfExpanded] = useLocalStorage(
    WORKING_SHELF_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  const [collapsedCustomSectionIds, setCollapsedCustomSectionIds] = useLocalStorage(
    CUSTOM_SECTIONS_COLLAPSED_KEY,
    NO_COLLAPSED_SECTION_IDS,
    CollapsedCustomSectionIds,
  );
  // Shared with the old per-project sidebar, so folders keep their open state.
  const projectExpandedById = useUiStateStore((store) => store.projectExpandedById);
  const setProjectExpanded = useUiStateStore((store) => store.setProjectExpanded);
  const [showAllFolderKeys, setShowAllFolderKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [settledTail, setSettledTail] = useState({
    scopeKey: projectScopeKey,
    count: SETTLED_TAIL_INITIAL_COUNT,
  });
  if (settledTail.scopeKey !== projectScopeKey) {
    setSettledTail({ scopeKey: projectScopeKey, count: SETTLED_TAIL_INITIAL_COUNT });
  }
  const settledVisibleCount =
    settledTail.scopeKey === projectScopeKey ? settledTail.count : SETTLED_TAIL_INITIAL_COUNT;

  const partition = partitionSidebarThreads({
    threads,
    scopedProjectKeys,
    delegatedUnderParent,
    serverConfigs,
    connectedEnvironmentIds,
    optimisticDrop,
    workingShelfEnabled,
    queuedKeys: shownQueuedKeys,
    customSectionIds,
    sortActiveBySend: folderGroups !== null,
    clockKey: `${nowMinute}:${snoozeWakeClock}:${inboxReturnsVersion}`,
  });

  const {
    pinnedThreads,
    activeThreads,
    workingThreads,
    snoozedThreads,
    settledThreads,
    customThreads,
    snoozeNow,
  } = partition;
  // Older settled threads load in pages; the shelf lists them only as far as they are loaded.
  const olderSettledShelf = useOlderSettledShelf({
    scopes: olderSettledScopes([...serverConfigs.keys()], scopedProjectKeys),
    expanded: settledShelfExpanded,
    visibleCount: settledVisibleCount,
  });
  const listedSettledThreads = settledThreads.filter(olderSettledShelf.isListed);
  useOlderSettledShelfGrowth(olderSettledShelf, listedSettledThreads);
  const settledCount =
    settledThreads.length + olderSettledShelf.unloadedCount(partition.visibleThreads);
  const queuedThreads = (() => {
    const byKey = new Map(
      threads
        .filter((thread) => thread.archivedAt === null)
        .map((thread) => [threadShellKey(thread), thread] as const),
    );
    return shownQueueEntries.flatMap((entry) => {
      const thread = byKey.get(threadQueueEntryKey(entry));
      return thread === undefined ? [] : [thread];
    });
  })();
  // Unloaded older settled threads count toward the total; they are never active.
  const sectionCounts = sidebarSectionCounts(
    {
      working: workingThreads,
      snoozed: snoozedThreads,
      settled: settledThreads,
      custom: customThreads,
      queued: queuedThreads,
    },
    threadLastVisitedAtById,
    snoozeNow,
    settledCount,
  );
  const visibleSettledThreads = (() => {
    const visible = listedSettledThreads.slice(0, settledVisibleCount);
    if (
      shelfRouteThreadKey !== null &&
      !visible.some((thread) => threadShellKey(thread) === shelfRouteThreadKey)
    ) {
      const routeThread = settledThreads.find(
        (thread) => threadShellKey(thread) === shelfRouteThreadKey,
      );
      if (routeThread !== undefined) visible.push(routeThread);
    }
    return visible.length === settledThreads.length ? settledThreads : visible;
  })();
  const renderedSettledThreads = settledShelfExpanded
    ? visibleSettledThreads
    : routeThreadOnly(visibleSettledThreads, shelfRouteThreadKey);
  const visibleSnoozedThreads = snoozedShelfExpanded
    ? snoozedThreads
    : routeThreadOnly(snoozedThreads, shelfRouteThreadKey);
  // Collapsed, only the open queued thread keeps its row, as on the snoozed shelf.
  const visibleQueuedThreads = queueExpanded
    ? queuedThreads
    : queuedThreads.filter((thread) => threadShellKey(thread) === routeRowThreadKey);
  const visibleWorkingThreads = workingShelfExpanded
    ? workingThreads
    : routeThreadOnly(workingThreads, routeRowThreadKey);
  // Collapsed, a custom section keeps only the open thread's row, as the shelves do.
  const visibleCustomThreads =
    sidebarSections === null || sidebarSections.length === 0
      ? NO_CUSTOM_BLOCKS
      : sidebarSections.map((section) => {
          const rows = customThreads.get(section.id) ?? EMPTY_THREADS;
          return {
            section,
            visible: collapsedCustomSectionIds.includes(section.id)
              ? rows.filter((thread) => threadShellKey(thread) === routeRowThreadKey)
              : rows,
          };
        });
  const projectFolders =
    folderGroups === null
      ? null
      : groupSidebarThreadsByProject(folderGroups, activeThreads, keepEmpty).map((folder) => {
          const collapsed = !resolveProjectExpanded(
            projectExpandedById,
            sidebarFolderExpansionKeys(folder.group),
          );
          const showAll = !collapsed && showAllFolderKeys.has(folder.group.projectKey);
          // A closed folder previews nothing; either way the open thread stays listed.
          const previewCount = collapsed ? 0 : FOLDER_PREVIEW_COUNT;
          const tail = folder.threads.slice(previewCount);
          const hidden = tail.filter((thread) => threadShellKey(thread) !== routeRowThreadKey);
          const listsAll = showAll || hidden.length === 0;
          return {
            group: folder.group,
            collapsed,
            threads: listsAll
              ? folder.threads
              : [
                  ...folder.threads.slice(0, previewCount),
                  ...routeThreadOnly(tail, routeRowThreadKey),
                ],
            hiddenThreads: listsAll ? EMPTY_THREADS : hidden,
            canShowLess: showAll && hidden.length > 0,
          };
        });
  const orderedThreads = [
    ...pinnedThreads,
    ...(projectFolders === null
      ? activeThreads
      : projectFolders.flatMap((folder) => folder.threads)),
    ...visibleQueuedThreads,
    ...visibleCustomThreads.flatMap((block) => block.visible),
    ...visibleWorkingThreads,
    ...visibleSnoozedThreads,
    ...renderedSettledThreads,
  ];
  const sectionByThreadKey = new Map<string, SidebarSection>();
  for (const [list, section] of [
    [pinnedThreads, "pinned"],
    [activeThreads, "active"],
    [workingThreads, "working"],
    [snoozedThreads, "snoozed"],
    [settledThreads, "settled"],
  ] as const) {
    for (const thread of list) sectionByThreadKey.set(threadShellKey(thread), section);
  }
  for (const [id, list] of customThreads) {
    for (const thread of list) {
      sectionByThreadKey.set(threadShellKey(thread), customSidebarSection(id));
    }
  }
  return {
    ...partition,
    threads,
    workingShelfEnabled,
    shownQueueEntries,
    customSectionIds,
    queuedThreads,
    sectionCounts,
    searchableThreads: [
      ...pinnedThreads,
      ...activeThreads,
      ...[...customThreads.values()].flat(),
      ...queuedThreads,
      ...workingThreads,
      ...snoozedThreads,
      ...settledThreads,
    ],
    settledVisibleCount,
    settledCount,
    olderSettledShelf,
    hiddenSettledCount: Math.max(0, settledCount - visibleSettledThreads.length),
    showMoreSettled: () =>
      setSettledTail((current) => ({
        scopeKey: current.scopeKey,
        count: current.count + SETTLED_TAIL_PAGE_COUNT,
      })),
    settledShelfExpanded,
    toggleSettledShelf: () => setSettledShelfExpanded((value) => !value),
    snoozedShelfExpanded,
    toggleSnoozedShelf: () => setSnoozedShelfExpanded((value) => !value),
    workingShelfExpanded,
    toggleWorkingShelf: () => setWorkingShelfExpanded((value) => !value),
    collapsedCustomSectionIds,
    toggleCustomSection: (id: string) =>
      setCollapsedCustomSectionIds((ids) =>
        // Collapsing also prunes ids of deleted sections; expanding leaves them (they show nothing).
        ids.includes(id)
          ? ids.filter((candidate) => candidate !== id)
          : [...ids.filter((candidate) => customSectionIds.has(candidate)), id],
      ),
    projectFolders,
    toggleProjectFolder: (group: SidebarProjectSnapshot) => {
      const keys = sidebarFolderExpansionKeys(group);
      setProjectExpanded(keys, !resolveProjectExpanded(projectExpandedById, keys));
    },
    toggleProjectFolderShowAll: (projectKey: string) =>
      setShowAllFolderKeys((current) => {
        const next = new Set(current);
        if (!next.delete(projectKey)) next.add(projectKey);
        return next;
      }),
    renderedSettledThreads,
    visibleSnoozedThreads,
    visibleQueuedThreads,
    visibleWorkingThreads,
    visibleCustomThreads,
    orderedThreadKeys: orderedThreads.map(threadShellKey),
    threadByKey: new Map(orderedThreads.map((thread) => [threadShellKey(thread), thread] as const)),
    settledThreadKeys: new Set(settledThreads.map(threadShellKey)),
    snoozedThreadKeys: new Set(snoozedThreads.map(threadShellKey)),
    sectionByThreadKey,
    pinnedKeys: pinnedThreads.map(threadShellKey),
    activeKeys: activeThreads.map(threadShellKey),
    customOrderKeys: new Map(
      [...customThreads].map(([id, list]) => [id, list.map(threadShellKey)] as const),
    ),
    pinnedKeysById: new Map(
      threads.map((thread) => [threadShellKey(thread), thread.pinOrderKey ?? null] as const),
    ),
    activeKeysById: new Map([
      ...threads.map((thread) => [threadShellKey(thread), thread.activeOrderKey ?? null] as const),
      ...activeThreads.map(
        (thread) => [threadShellKey(thread), activeThreadSortKey(thread)] as const,
      ),
    ]),
  };
}

function partitionSidebarThreads(input: SidebarThreadPartitionInput) {
  const {
    threads,
    scopedProjectKeys,
    delegatedUnderParent,
    serverConfigs,
    optimisticDrop,
    workingShelfEnabled,
    sortActiveBySend,
    queuedKeys,
    customSectionIds,
  } = input;
  const preciseNow = new Date().toISOString();
  // Subagent child threads live in the parent's Agents surface, and delegated tasks under
  // their parent, not the sidebar roster. A queued thread renders in the Queue instead.
  const {
    visible,
    pinned: listedPinned,
    active: listedActive,
  } = sidebarListedThreads({
    threads,
    scopedProjectKeys,
    delegatedUnderParent,
    queuedKeys,
    capabilitiesOf: (environmentId) => serverConfigs.get(environmentId)?.environment?.capabilities,
  });
  // A cached config keeps an offline environment's rows rendered, but they are
  // not writable. Over every thread, not only `visible`: a Queue row dropped into a section
  // writes its key too.
  const { draggableThreadKeys: reachableThreadKeys } = resolveSidebarReorderableThreadKeys({
    threads,
    serverConfigs,
    connectedEnvironmentIds: input.connectedEnvironmentIds,
  });
  const draggable = new Set([...listedPinned].filter((key) => reachableThreadKeys.has(key)));
  const activeReorderable = new Set(
    [...listedActive].filter((key) => reachableThreadKeys.has(key)),
  );
  const inboxObservation = inboxReturns.observe(workingShelfEnabled ? threads : null);
  const pinned: EnvironmentThreadShell[] = [];
  const active: EnvironmentThreadShell[] = [];
  const working: EnvironmentThreadShell[] = [];
  const inbox = (thread: EnvironmentThreadShell, manuallyMoved = false) =>
    workingShelfEnabled &&
    (manuallyMoved ? isThreadWorking(thread) : inboxObservation.isWorking(thread))
      ? working
      : active;
  const snoozed: EnvironmentThreadShell[] = [];
  const settled: EnvironmentThreadShell[] = [];
  const custom = new Map<string, EnvironmentThreadShell[]>();
  for (const thread of visible) {
    const capabilities = serverConfigs.get(thread.environmentId)?.environment?.capabilities;
    const threadKey = threadShellKey(thread);
    // A held drop renders where it is going, as what it will be.
    const held =
      optimisticDrop?.key === threadKey ? projectSidebarHeldDrop(thread, optimisticDrop) : null;
    const row = held?.thread ?? thread;
    const section =
      held?.section ?? sidebarRestingSection(thread, capabilities, preciseNow, customSectionIds);
    if (isCustomSidebarSection(section)) {
      const id = customSidebarSectionId(section);
      const list = custom.get(id);
      if (list) list.push(row);
      else custom.set(id, [row]);
    } else {
      (section === "snoozed"
        ? snoozed
        : section === "settled"
          ? settled
          : section === "pinned"
            ? pinned
            : inbox(row, held !== null)
      ).push(row);
    }
  }
  // Availability gates dragging only; sorting must stay consistent across clients.
  const sortedPinned = sortPinnedThreadsForSidebar(pinned);
  const sortedActive = sortActiveBySend
    ? sortWorkingThreadsBySend(active)
    : workingShelfEnabled
      ? sortInboxThreadsByReturn(active, inboxObservation.returnedAt)
      : sortThreadsForSidebar(active);
  return {
    pinnedThreads: sidebarHeldRows(sortedPinned, "pinned", optimisticDrop, threadShellKey),
    draggableThreadKeys: draggable,
    activeReorderableThreadKeys: activeReorderable,
    activeThreads: sidebarHeldRows(sortedActive, "active", optimisticDrop, threadShellKey),
    workingThreads: sortWorkingThreadsBySend(working),
    snoozedThreads: snoozed.toSorted(
      (left, right) =>
        firstValidTimestampMs(left.snoozedUntil ?? null) -
        firstValidTimestampMs(right.snoozedUntil ?? null),
    ),
    settledThreads: sortSettledThreads(settled),
    customThreads: new Map(
      [...custom].map(([id, list]) => [
        id,
        sidebarHeldRows(
          workingShelfEnabled
            ? sortInboxThreadsByReturn(list, inboxObservation.returnedAt)
            : sortThreadsForSidebar(list),
          customSidebarSection(id),
          optimisticDrop,
          threadShellKey,
        ),
      ]),
    ),
    // Queued threads included: the older-settled count subtracts every local thread in scope.
    visibleThreads: filterSidebarV2VisibleThreads(threads, scopedProjectKeys, delegatedUnderParent),
    snoozeNow: preciseNow,
  };
}

/** The sidebar's scope per environment: the scoped projects there, or every project. */
function olderSettledScopes(
  environmentIds: ReadonlyArray<EnvironmentId>,
  scopedProjectKeys: ReadonlySet<string> | null,
): ReadonlyArray<OlderSettledScope> {
  if (scopedProjectKeys === null) {
    return environmentIds.map((environmentId) => ({ environmentId, projectIds: null }));
  }
  return environmentIds.flatMap((environmentId) => {
    const prefix = `${environmentId}:`;
    const projectIds = [...scopedProjectKeys].flatMap((key) =>
      key.startsWith(prefix) ? [ProjectId.make(key.slice(prefix.length))] : [],
    );
    return projectIds.length === 0 ? [] : [{ environmentId, projectIds }];
  });
}

// Build maps in a hook so the compiler can prove they are frozen and cache them.
function useSidebarLookups() {
  const gt = useGT();
  const projects = useProjects();
  const environments = useEnvironmentIdentities();
  const serverConfigs = useServerConfigs();
  const providerEntriesByEnvironment = useAtomValue(sidebarProviderEntriesAtom);
  const projectGroups = useSidebarProjectGroups();
  const environmentLabelById = new Map(
    environments.map((environment) => [environment.environmentId, environment.label] as const),
  );
  const projectByKey = new Map(
    projects.map((project) => [`${project.environmentId}:${project.id}`, project] as const),
  );
  const projectDisplayNameByKey = new Map(
    projectGroups.flatMap((group) =>
      group.memberProjectRefs.map(
        (project) => [`${project.environmentId}:${project.projectId}`, group.displayName] as const,
      ),
    ),
  );
  const projectGroupByScopeKey = new Map(
    projectGroups.map((project) => [project.projectKey, project] as const),
  );
  const projectScopeItems = [
    { value: ADD_PROJECT_SCOPE_ITEM_VALUE, label: gt`Add project` },
    { value: "all", label: gt`All projects` },
    ...pickableProjectGroups(projectGroups).map((project) => ({
      value: project.projectKey,
      label: project.displayName,
    })),
  ];
  return {
    projects,
    serverConfigs,
    projectGroups,
    environmentLabelById,
    providerEntriesByEnvironment,
    projectByKey,
    projectDisplayNameByKey,
    projectGroupByScopeKey,
    projectScopeItems,
  };
}

function ProjectScopeRowIcon(props: { isSelected: boolean; children: ReactNode }) {
  return (
    <span className="relative flex shrink-0">
      {props.children}
      {props.isSelected ? (
        <span className="pointer-events-none absolute -right-1 -bottom-1 grid size-3 place-items-center rounded-full bg-primary ring-2 ring-popover">
          <CheckIcon className="size-2 text-primary-foreground" strokeWidth={4} aria-hidden />
        </span>
      ) : null}
    </span>
  );
}

function canOperateThreads(
  threads: ReadonlyArray<Pick<SidebarThreadSummary, "environmentId">>,
  triage = false,
): boolean {
  return threads.every((thread) =>
    triage
      ? threadTriagePermitted(thread.environmentId)
      : readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope),
  );
}

function checkThreadOperations(
  threads: ReadonlyArray<Pick<SidebarThreadSummary, "environmentId">>,
  triage = false,
): boolean {
  if (canOperateThreads(threads, triage)) return true;
  toastManager.add({
    type: "error",
    title: m(msg("Thread action unavailable")),
    description: m(msg("This connection cannot change one or more selected threads.")),
  });
  return false;
}

/** The snooze gate's thread inputs (`sidebarSnoozeDropAllowed`), built the same way at pickup and
    at release. `capabilities` are those of the thread's server. */
function sidebarSnoozeGateOf(
  thread: SidebarThreadSummary | undefined,
  capabilities: { readonly threadSnooze?: boolean } | undefined,
  now: string,
) {
  return {
    supportsSnooze: thread !== undefined && capabilities?.threadSnooze === true,
    canSnooze: thread !== undefined && canSnooze(thread, { now }),
    canOperate: thread !== undefined && canOperateThreads([thread]),
  };
}

// The empty Snoozed shelf: a zero-height li whose sortable node is the absolutely placed hint
// box, so dnd-kit measures and hit-tests the box where it is painted and nothing moves at pickup.
// `atEnd` (see `sidebarSnoozeHintState`) places the box below the list instead, carrying the
// transform itself, since on the li it would make the li the box's containing block.
function SidebarSnoozedPlaceholder(props: {
  showHint: boolean;
  isDropTarget: boolean;
  firstShelf: boolean;
  atEnd: boolean;
}) {
  const { setNodeRef, transform } = useSortable({
    id: SNOOZED_PLACEHOLDER_ID,
    disabled: SIDEBAR_SORTABLE_DRAG_DISABLED,
    animateLayoutChanges: animateSidebarLayoutChanges,
  });
  // dnd-kit measured the box where it rested at pickup; a moved box needs a fresh rect or the
  // strategy projects it from the old place.
  const { measureDroppableContainers } = useDndContext();
  const gt = useGT();
  const { atEnd } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- re-measures the dnd-kit droppable rect after the empty Snoozed hint moves to the list end
  useLayoutEffect(() => {
    if (atEnd) measureDroppableContainers([SNOOZED_PLACEHOLDER_ID]);
  }, [atEnd, measureDroppableContainers]);
  const moved = {
    transform: CSS.Translate.toString(transform),
    transition: "none",
    visibility: transform?.scaleY === 0 ? ("hidden" as const) : undefined,
  };
  return (
    <li
      data-thread-selection-safe
      data-testid="sidebar-snoozed-placeholder"
      className={cn(
        "mx-0.5 -mb-px h-0 list-none",
        !atEnd && "relative",
        props.firstShelf && "mt-auto",
      )}
      style={atEnd ? undefined : moved}
    >
      <div
        ref={setNodeRef}
        className={cn(
          "pointer-events-none absolute flex h-9 items-center justify-center rounded-md text-xs",
          atEnd ? "inset-x-0.5 top-full mt-px" : "inset-x-0 bottom-0",
          props.showHint &&
            "border border-dashed border-sidebar-foreground/25 text-sidebar-foreground/80",
          props.showHint && props.isDropTarget && "border-primary/40 bg-primary/5 text-primary",
        )}
        style={atEnd ? moved : undefined}
      >
        {props.showHint ? gt({ context: "sidebar section" })`Snoozed` : null}
      </div>
    </li>
  );
}

// "Show N more" after the Settled rows. It is listed in the sortable context after the rows but can
// be neither lifted nor dropped on: the strategy only moves it with the rows above it.
function SidebarSettledShowMore(props: {
  count: number;
  loading: boolean;
  failed: boolean;
  onClick: () => void;
}) {
  const gt = useGT();
  const { setNodeRef, transform, transition } = useSortable({
    id: SHOW_MORE_ID,
    disabled: { draggable: true, droppable: true },
    animateLayoutChanges: animateSidebarLayoutChanges,
  });
  return (
    <li
      ref={setNodeRef}
      className="list-none"
      data-testid="sidebar-settled-show-more"
      style={{ transform: CSS.Translate.toString(transform), transition }}
    >
      <button
        type="button"
        data-sidebar-row="settled:more"
        data-sidebar-parent="shelf:settled"
        aria-disabled={props.loading}
        onClick={() => {
          if (props.loading) return;
          props.onClick();
        }}
        className={REVEAL_ROW_CLASS_NAME}
      >
        {/* Plus means "add", so revealing more uses a chevron. */}
        <ChevronDownIcon aria-hidden className="size-4 shrink-0" />
        {props.loading
          ? gt`Loading`
          : props.failed
            ? gt`Could not load older threads. Retry`
            : gt`${plural(
                { count: props.count },
                {
                  one: part`Show ${{ count: props.count }} more`,
                  other: part`Show ${{ count: props.count }} more`,
                },
              )}`}
      </button>
    </li>
  );
}

const SIDEBAR_DRAG_DISTANCE = 6;

// dnd-kit's 20% edge zone at full speed runs the list away while the pointer rests near the bottom.
const SIDEBAR_AUTO_SCROLL: AutoScrollOptions = { threshold: { x: 0, y: 0.05 }, acceleration: 3 };

const SIDEBAR_DRAG_LABEL_HEIGHT = 24;

/** Measured once per drag, on the pickup layout (after the render that started the drag). */
interface SidebarDragPickup {
  readonly snoozeHint: SidebarSnoozeHint;
  /** The whole Queue block (header and rows) when it renders right above the first shelf. */
  readonly dockedQueueHeight: number | undefined;
  /** From the last row's bottom to the bottom of the content rendered after the rows. */
  readonly trailingHeight: number;
}

const SIDEBAR_SHELF_TEST_IDS = new Set([
  "sidebar-working-header",
  "sidebar-snoozed-header",
  "sidebar-snoozed-placeholder",
  "sidebar-settled-header",
]);

/** Reads the pickup layout for the strategy and the empty-shelf hint. Rects ignore transforms,
 * as dnd-kit's droppable rects do: the Pins labels and the preview move rows by transform only. */
function measureSidebarPickup(
  list: HTMLUListElement | null,
  input: {
    readonly snoozeAllowed: boolean;
    readonly fromQueue: boolean;
    readonly queueAfterRows: boolean;
  },
): SidebarDragPickup {
  const rectOf = (node: Element | null | undefined) =>
    node instanceof HTMLElement ? getClientRect(node, { ignoreTransform: true }) : undefined;
  const queueHeader = list?.querySelector('[data-testid="sidebar-queue-header"]') ?? null;
  // The Queue block runs from its header to the first marker after it; its rows are not markers.
  let afterQueue = queueHeader?.nextElementSibling ?? null;
  while (afterQueue !== null && !afterQueue.hasAttribute("data-thread-selection-safe")) {
    afterQueue = afterQueue.nextElementSibling;
  }
  const docked =
    queueHeader !== null &&
    afterQueue !== null &&
    SIDEBAR_SHELF_TEST_IDS.has(afterQueue.getAttribute("data-testid") ?? "");
  const queueTop = rectOf(queueHeader)?.top;
  const queueBottom = rectOf(afterQueue?.previousElementSibling)?.bottom;
  const placeholder = list?.querySelector('[data-testid="sidebar-snoozed-placeholder"]');
  const scale =
    list !== null && list.offsetWidth > 0
      ? list.getBoundingClientRect().width / list.offsetWidth
      : 1;
  // Content after the last row: the Queue placed after every row, then "Show N more".
  const trailingStart = input.queueAfterRows
    ? queueHeader
    : (list?.querySelector('[data-testid="sidebar-settled-show-more"]') ?? null);
  const lastRow = rectOf(trailingStart?.previousElementSibling);
  const contentEnd = rectOf(list?.lastElementChild);
  return {
    snoozeHint: sidebarSnoozeHintState({
      snoozeAllowed: input.snoozeAllowed,
      hint: rectOf(placeholder?.firstElementChild),
      above: rectOf(placeholder?.previousElementSibling),
      labelsShift: input.fromQueue ? 0 : sidebarDragLabelsShift(SIDEBAR_DRAG_LABEL_HEIGHT, scale),
    }),
    dockedQueueHeight:
      docked && queueTop !== undefined && queueBottom !== undefined
        ? queueBottom - queueTop
        : undefined,
    trailingHeight:
      lastRow !== undefined && contentEnd !== undefined
        ? Math.max(0, contentEnd.bottom - lastRow.bottom)
        : 0,
  };
}

/**
 * The bag the overlay copy renders with: the row's dragging state, none of its wiring. `isDragging`
 * is what suppresses the row's hover tooltip and puts the drop verb and the lifted card on the copy
 * the pointer is carrying rather than on the row parked in the list.
 */
const overlaySortableBag = {
  listeners: undefined,
  setNodeRef: () => {},
  transform: null,
  transition: undefined,
  isDragging: true,
} satisfies QueueRowSortableBag;

/** The thread list's scrollport, whichever ancestor actually scrolls. */
function sidebarScroller(node: HTMLElement | null): HTMLElement | null {
  for (let el = node?.parentElement ?? null; el !== null; el = el.parentElement) {
    if (el.scrollHeight > el.clientHeight + 1) return el;
  }
  return null;
}

// A user-defined section's header: collapses like a shelf, and its context menu renames or deletes.
function SidebarCustomSectionHeader(props: {
  sectionId: string;
  name: string;
  // Active/total after the name; a long name truncates, the count stays visible.
  count: string;
  dragging: boolean;
  isDropTarget: boolean;
  toggle: { expanded: boolean; onToggle: () => void };
  onContextMenu?: ((position: { x: number; y: number }) => void) | undefined;
}) {
  const { onContextMenu } = props;
  const gt = useGT();
  return (
    <SortableSidebarMarker
      item={{
        kind: "marker",
        marker: "custom-header",
        sectionId: props.sectionId,
        collapsed: !props.toggle.expanded,
      }}
      data-testid="sidebar-custom-section-header"
      className="group/section-header relative mx-0.5 h-8"
    >
      <CollapsibleSectionHeader
        title={props.name}
        onClick={props.toggle.onToggle}
        {...(onContextMenu === undefined
          ? {}
          : {
              onContextMenu: (event: ReactMouseEvent) => {
                event.preventDefault();
                onContextMenu({ x: event.clientX, y: event.clientY });
              },
              // Holds the actions button's place: the chevron lines up with the shelves', and a
              // long name truncates before it reaches the button laid over this spacer.
              accessory: <span aria-hidden className="w-5 shrink-0" />,
            })}
        count={props.count}
        expanded={props.toggle.expanded}
        tone={props.isDropTarget ? "accent" : props.dragging ? "emphasized" : "muted"}
      >
        {props.name}
      </CollapsibleSectionHeader>
      {onContextMenu === undefined ? null : (
        // Touch browsers (iOS Safari) never fire contextmenu, so the same menu sits on a button
        // that is always shown on coarse pointers. right-7 (px-2 + chevron + gap-2) puts it over
        // the spacer, which keeps its 44px coarse tap area off the chevron's centre.
        <div className="pointer-events-none absolute right-7 top-1/2 -translate-y-1/2 opacity-0 group-hover/section-header:pointer-events-auto group-hover/section-header:opacity-100 group-focus-within/section-header:pointer-events-auto group-focus-within/section-header:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100">
          <Button
            variant="ghost-muted"
            size="icon-micro"
            aria-label={gt`Section actions`}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              onContextMenu({ x: rect.left, y: rect.bottom });
            }}
          >
            <EllipsisIcon aria-hidden />
          </Button>
        </div>
      )}
    </SortableSidebarMarker>
  );
}

// A draft waiting in the Queue. Subscribes to its own draft so typing in it
// repaints only this row.
const QueuedDraftRow = memo(function QueuedDraftRow(props: {
  draftId: DraftId;
  projectByKey: ReadonlyMap<string, EnvironmentProject>;
  projectDisplayNameByKey: ReadonlyMap<string, string>;
  isActive: boolean;
  onNavigate: (draftId: DraftId) => void;
  onToggleQueue: (draftId: DraftId, session: DraftSessionState) => void;
  onContextMenu: (
    draftId: DraftId,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
  sortable: QueueRowSortableBag;
  isOverlayCopy?: boolean | undefined;
  layout: SidebarRowLayout;
}) {
  const session = useComposerDraftStore((store) => store.getDraftSession(props.draftId));
  const composer = useComposerDraftStore((store) => store.getComposerDraft(props.draftId));
  if (!session || !composer || session.promotedTo != null) return null;
  const projectKey = `${session.environmentId}:${session.projectId}`;
  return (
    <SidebarDraftRow
      draftId={props.draftId}
      session={session}
      composer={composer}
      project={props.projectByKey.get(projectKey) ?? null}
      projectDisplayName={props.projectDisplayNameByKey.get(projectKey) ?? null}
      terminalLabel={null}
      cardHeight={`${draftCardHeightRem(props.layout)}rem`}
      isActive={props.isActive}
      jumpLabel={null}
      onNavigate={props.onNavigate}
      onDiscard={discardComposerDraft}
      queued
      onToggleQueue={props.onToggleQueue}
      onContextMenu={props.onContextMenu}
      sortable={props.sortable}
      isOverlayCopy={props.isOverlayCopy}
    />
  );
});

const threadSearchResultId = (index: number) => `sidebar-thread-search-result-${index}`;

// Continuations that outlive a render read the open thread from the router.
function readRouteThreadKey(router: AnyRouter): string | null {
  const target = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
  const draft =
    target?.kind === "draft"
      ? useComposerDraftStore.getState().getDraftSession(target.draftId)
      : null;
  const ref = resolveActiveThreadRouteRef(target, draft);
  return ref === null ? null : scopedThreadKey(ref);
}

export default function Sidebar({ routeReveal }: { routeReveal: SidebarRouteReveal }) {
  const gt = useGT();
  const messages = useMessages();
  const {
    projects,
    serverConfigs,
    projectGroups,
    environmentLabelById,
    providerEntriesByEnvironment,
    projectByKey,
    projectDisplayNameByKey,
    projectGroupByScopeKey,
    projectScopeItems: lookupProjectScopeItems,
  } = useSidebarLookups();
  const delegatedUnderParent = useDelegatedUnderParent();
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const confirmThreadDelete = useClientSettings((s) => s.confirmThreadDelete);
  const confirmThreadArchive = useClientSettings((s) => s.confirmThreadArchive);
  const timestampFormat = useClientSettings((s) => s.timestampFormat);
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const {
    settleThread,
    unsettleThread,
    snoozeThread,
    unsnoozeThread,
    pinThread,
    unpinThread,
    confirmAndUnpinThread,
    setThreadAutoSettle,
    turnThreadIntoProject,
    reorderPinnedThread,
    reorderActiveThread,
    setThreadSidebarSection,
    moveThreadToSidebarSection,
    markThreadUnread,
    archiveThread,
    deleteThread,
  } = useThreadActions();
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const regenerateThreadTitle = useOrchestrationCommand(threadEnvironment.regenerateTitle, {
    reportFailure: false,
  });
  const { copyToClipboard: copyPathToClipboard } = useCopyToClipboard<{ path: string }>({
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to copy path`,
          description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
        }),
      );
    },
  });
  const { copyToClipboard: copyBranchToClipboard } = useCopyToClipboard<{ branch: string }>({
    target: {
      target: "branch name",
      unavailableMessage: msg("Clipboard API is unavailable while copying branch name."),
      failureMessage: msg("Failed to copy branch name to the clipboard."),
    },
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to copy branch`,
          description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
        }),
      );
    },
  });
  const { copyToClipboard: copyThreadIdToClipboard } = useCopyToClipboard<{ threadId: ThreadId }>({
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to copy thread ID`,
          description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
        }),
      );
    },
  });
  const boringSidebarEnabled = useClientSettings((settings) => settings.boringSidebarEnabled);
  const folderRowsMultiline = useClientSettings((settings) => settings.boringSidebarMultilineRows);
  const storedRowLayout = useClientSettings((settings) => settings.sidebarRowLayout);
  const newThreadContext = useHandleNewThread();
  // Row callbacks capture only the handler; the rest of the context changes with the route.
  const { handleNewThread } = newThreadContext;
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const clearSelection = useThreadSelectionStore((s) => s.clearSelection);
  const toggleThreadSelection = useThreadSelectionStore((s) => s.toggleThread);
  const rangeSelectTo = useThreadSelectionStore((s) => s.rangeSelectTo);
  const acknowledgeWoke = useAcknowledgeThreadWoke();
  // A Settings or Usage modal keeps the thread behind it current.
  const routeTarget = useShownThreadRouteTarget().shownTarget;
  // Read matches, not location, so this agrees with the params routeTarget reads.
  const routeUtilityPathname = useMatches({
    select: (matches) =>
      matches.find((match) => isSidebarUtilityPage(match.pathname))?.pathname ?? null,
  });
  const routeDraftThread = useComposerDraftStore((store) =>
    routeTarget?.kind === "draft" ? store.getDraftSession(routeTarget.draftId) : null,
  );
  const routeDraftRedirect = useComposerDraftStore((store) =>
    routeTarget?.kind === "draft" ? store.getPromotedDraftRedirect(routeTarget.draftId) : null,
  );
  const environmentMachineById = useEnvironmentMachines();
  const projectGroupsRef = useRef(projectGroups);
  const persistedProjectScopeKeys = useUiStateStore((store) => store.sidebarProjectScopeKeys);
  const setPersistedProjectScopeKeys = useUiStateStore((store) => store.setSidebarProjectScopeKeys);
  const [projectScopeMenuState, dispatchProjectScopeMenu] = useReducer(
    reduceSidebarProjectScopeMenuState,
    { open: false, query: "" },
  );
  const projectScopeFilter = useComboboxFilter();
  const allProjectSnapshotsReady = useAllEnvironmentProjectSnapshotsReady();
  const allProjectConfigsReady = useAtomValue(environmentProjects.projectConfigsReadyAtom);
  // Safari may click after Ctrl+click opens settings; suppress that selection until the picker reopens.
  const suppressNextScopeChangeRef = useRef(false);
  const highlightedProjectScopeKeyRef = useRef<string | null>(null);
  const threadSearchInputRef = useRef<HTMLInputElement>(null);
  const [threadSearchQuery, setThreadSearchQuery] = useState("");
  const [searchHighlightKey, setSearchHighlightKey] = useState<string | null>(null);
  const connectedEnvironmentIds = useConnectedEnvironmentIds();
  const queuePendingFileDrop = useSidebarPendingFileDropStore((s) => s.queuePendingFileDrop);
  const clearPendingFileDrop = useSidebarPendingFileDropStore((s) => s.clearPendingFileDrop);
  const [renamingThreadRef, setRenamingThreadRef] = useState<ScopedThreadRef | null>(null);
  const canOperateRenamingThread = useEnvironmentScope(
    renamingThreadRef?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  // Losing operate access cancels the rename without committing the title, so
  // the editor does not return and take focus when access comes back.
  if (renamingThreadRef !== null && !canOperateRenamingThread) setRenamingThreadRef(null);
  const renamingThreadKey =
    renamingThreadRef !== null && canOperateRenamingThread
      ? scopedThreadKey(renamingThreadRef)
      : null;
  const [renamingTitle, setRenamingTitle] = useState("");
  const renamingOriginalTitleRef = useRef("");
  const settlingThreadKeysRef = useRef(new Set<string>());
  const threadListRef = useRef<HTMLUListElement | null>(null);
  const searchResultsListRef = useRef<HTMLUListElement | null>(null);
  const sidebarContentRef = useRef<HTMLDivElement | null>(null);
  const dragLabelOffsetRef = useRef(0);
  const listMotionRef = useRef<ReturnType<typeof createSidebarListMotion> | null>(null);
  const shiftGuardRef = useRef<ReturnType<typeof createSidebarShiftGuard> | null>(null);
  const [dragState, setDragState] = useState<
    | (SidebarDragOrigin &
        SidebarDragOverState & {
          readonly occurredAt: string;
          readonly activationY: number | null;
          readonly contextDrag: boolean;
          /** Unset until the pickup layout is measured. */
          readonly pickup?: SidebarDragPickup;
          /** The Queue block's shown entries at pickup; the Queue is placed by it all drag. */
          readonly queueEntryCount: number;
        })
    | null
  >(null);
  const dragSensorRef = useRef<SidebarPointerSensor | null>(null);
  const contextDragKeyRef = useRef<string | null>(null);
  const dragScrollRef = useRef<{ readonly viewport: Element; readonly top: number } | null>(null);
  const [actionSweep, setActionSweep] = useState<{
    action: SidebarSweepAction;
    keys: ReadonlySet<string>;
  } | null>(null);
  const snoozingThreadKeysRef = useRef(new Set<string>());
  const removeFromSelection = useThreadSelectionStore((s) => s.removeFromSelection);
  const openAddProjectCommandPalette = () => {
    if (isMobile) setOpenMobile(false);
    openCommandPalette({ open: "add-project" });
  };
  const routeThreadRef = resolveActiveThreadRouteRef(
    routeTarget,
    routeDraftThread,
    routeDraftRedirect,
  );
  const routeThreadKey = routeThreadRef ? scopedThreadKey(routeThreadRef) : null;

  // A selection made under one scope can hold threads the next scope hides.
  // The viewport outlives the scope and does not anchor, so a new list starts at the top.
  const setProjectScopeKeys = (keys: readonly string[]) => {
    clearSelection();
    setPersistedProjectScopeKeys(keys);
    scrollSidebarToTop(sidebarContentRef.current);
  };
  // A scope whose project is gone reads as all projects once every snapshot has
  // loaded. The stored keys are left alone, so the scope returns with its project.
  // An archived project's scope reads as all projects, matching the menu.
  const scopeGroups = pickableProjectGroups(projectGroups);
  const archivedProjectKeys = new Set(
    projectGroups.filter((project) => project.archived).map((project) => project.projectKey),
  );
  const chosenProjectScopeKeys = resolveSidebarProjectScopeKeys({
    groups: projectGroups,
    keys: persistedProjectScopeKeys,
    settings: projectGroupingSettings,
    canClearMissingScope: allProjectSnapshotsReady && allProjectConfigsReady,
  }).filter((key) => !archivedProjectKeys.has(key));
  const chosenProjectGroups = scopeGroups.filter((project) =>
    chosenProjectScopeKeys.includes(project.projectKey),
  );
  const chosenScopeProjectKeys =
    chosenProjectGroups.length === 0
      ? null
      : new Set(
          chosenProjectGroups.flatMap((project) =>
            project.memberProjectRefs.map(
              (projectRef) => `${projectRef.environmentId}:${projectRef.projectId}`,
            ),
          ),
        );
  const threads = useQuietThreadShells();
  const promotingDraftThreadKeys = usePromotingDraftThreadKeys();
  const listedThreads =
    promotingDraftThreadKeys.length === 0
      ? threads
      : threads.map((thread) =>
          promotingDraftThreadKeys.includes(threadShellKey(thread))
            ? asLaunchingThread(thread)
            : thread,
        );
  const routeRowThreadKey =
    routeThreadRef === null
      ? null
      : scopedThreadKey(resolveListedAncestorThreadRef(routeThreadRef, threads));
  const isSearchingThreads = threadSearchQuery.trim().length > 0;
  // The open draft's first send names its thread in place; a finalized draft reached by
  // navigation resolves through its redirect instead, and still reveals.
  const routeKeyInPlace = routeDraftThread?.promotedTo != null;
  // An unsent draft or a utility page such as Pull Requests lists no row but is
  // still a route, so returning to the previous thread counts as a new route;
  // null is left for Settings' gap.
  const routeRevealKey =
    routeRowThreadKey ??
    (routeTarget?.kind === "draft"
      ? `draft:${routeTarget.draftId}`
      : routeUtilityPathname === null
        ? null
        : `page:${routeUtilityPathname}`);

  // History, the palette and links can open a thread the scope hides or the list
  // scrolled away; a remount starts at the top, so each mount scrolls to the open
  // thread once. Render decides the widening, so the first frame of the new route
  // already lists the row; the active row's ref callback scrolls to it.
  const { widensScope: revealWidensScope } = resolveSidebarRouteReveal({
    reveal: routeReveal,
    routeKey: routeRevealKey,
    routeKeyInPlace,
    isSearching: isSearchingThreads,
    scopedProjectKeys: chosenScopeProjectKeys,
    delegatedUnderParent,
    // An unsent draft's key names no thread, so it never scans the list.
    findThread: (key) =>
      key === routeRowThreadKey
        ? threads.find((candidate) => threadShellKey(candidate) === key)
        : undefined,
  });
  const projectScopeKeys = revealWidensScope ? [] : chosenProjectScopeKeys;
  const projectScopeKey = projectScopeKeys.length === 0 ? null : projectScopeKeys.join("\n");
  const toggleProjectScopeKey = (key: string) =>
    setProjectScopeKeys(
      projectScopeKeys.includes(key)
        ? projectScopeKeys.filter((candidate) => candidate !== key)
        : [...projectScopeKeys, key],
    );
  // The widened scope outlives the reveal, so it is written back to the persisted
  // scope. Route changes arrive from history, links and the palette, and only this
  // component holds the project groups that decide a widening, so no single
  // navigation handler can make the write.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- writes a route reveal's widened project scope back to the persisted sidebar scope and clears selection
  useEffect(() => {
    if (!revealWidensScope) return;
    clearSelection();
    setPersistedProjectScopeKeys([]);
  }, [clearSelection, revealWidensScope, setPersistedProjectScopeKeys]);
  const revealActiveRow = useActiveRowReveal(routeReveal, routeRevealKey, routeKeyInPlace);
  const [departingThreadKey, setDepartingThreadKey] = useState<string | null>(null);
  if (departingThreadKey !== null && departingThreadKey !== routeThreadKey) {
    setDepartingThreadKey(null);
  }
  const departRouteThread = (threadKey: string) => setDepartingThreadKey(threadKey);
  const stayOnRouteThread = (threadKey: string) =>
    setDepartingThreadKey((current) => (current === threadKey ? null : current));
  const showProjectEnvironments = projectGroupsSpanEnvironments(projectGroups);
  // FORK: `sidebarList` below is built in an inline function, and the compiler treats that call as
  // a possible write to everything it captures, so a value first read there is not memoized and
  // every row would re-render on a route switch. The layout comes from a per-setting cache instead.
  const rowLayout = sidebarRowLayoutFor(storedRowLayout);
  // Pinning from a row keeps rows in place while the menu is open.
  const projectScopeItems = useOrderWhileOpen(
    lookupProjectScopeItems,
    (item) => item.value,
    projectScopeMenuState.open,
  );
  const selectedProjectScopeItem =
    projectScopeKeys.length > 1
      ? null
      : (projectScopeItems.find((item) => item.value === (projectScopeKeys[0] ?? "all")) ??
        projectScopeItems.find((item) => item.value === "all")!);
  const filteredProjectScopeItems = filterSidebarProjectScopeItems({
    items: projectScopeItems,
    query: projectScopeMenuState.query,
    matches: (item, query) =>
      projectScopeFilter.contains(item, query, (candidate) => candidate.label),
  });
  const scopedProjectGroups = revealWidensScope ? [] : chosenProjectGroups;
  const scopedProjectRefs = scopedProjectGroups.flatMap((project) => project.memberProjectRefs);
  const scopedProjectKeys = revealWidensScope ? null : chosenScopeProjectKeys;
  const threadSearch = useThreadSearch(
    connectedEnvironmentIds,
    threadSearchQuery,
    scopedProjectGroups.length === 0
      ? {}
      : { projectIds: scopedProjectRefs.map((projectRef) => projectRef.projectId) },
  );
  const routeDraftIdForRows = routeTarget?.kind === "draft" ? routeTarget.draftId : null;
  const draftTerminalLabels = useDraftTerminalLabels();
  const visibleDraftSessionCount = useComposerDraftStore((store) => {
    let count = 0;
    for (const [draftKey, session] of Object.entries(store.draftThreadsByThreadKey)) {
      if (session.promotedTo != null) {
        continue;
      }
      if (
        draftTerminalLabel(session, draftTerminalLabels) === null &&
        !composerDraftHasUserContent(store.draftsByThreadKey[draftKey])
      ) {
        continue;
      }
      if (
        scopedProjectKeys !== null &&
        !scopedProjectKeys.has(`${session.environmentId}:${session.projectId}`)
      ) {
        continue;
      }
      count += 1;
    }
    return count;
  });

  const openProjectSettings = useStableCallback(
    (projectGroup: SidebarProjectSnapshot, projectRef?: ScopedProjectRef) => {
      if (isMobile) {
        setOpenMobile(false);
      }
      void router.navigate({
        to: "/projects/$projectKey",
        params: {
          projectKey: getSidebarProjectSettingsKey(
            projectGroup,
            projectGroupingSettings,
            projects,
            projectRef,
          ),
        },
      });
    },
  );
  const {
    canPinProjectGroup: canPinProject,
    setProjectGroupPinned,
    toggleProjectGroupPin,
  } = useProjectPin();
  const handleProjectSettings = useStableCallback(
    (
      event: ReactMouseEvent<HTMLElement> | ReactKeyboardEvent<HTMLInputElement>,
      projectGroup: SidebarProjectSnapshot,
    ) => {
      event.preventDefault();
      event.stopPropagation();
      suppressNextScopeChangeRef.current = true;
      dispatchProjectScopeMenu({ type: "project-settings-opened" });
      openProjectSettings(projectGroup);
    },
  );
  const startThreadInProjectFolder = useStableCallback((group: SidebarProjectSnapshot) => {
    if (isMobile) setOpenMobile(false);
    const [entry] = buildSidebarProjectPickerEntries({
      groups: [group],
      preferredProjectRef: resolveThreadActionProjectRef({
        ...newThreadContext,
        activeThread: newThreadContext.activeThread ?? undefined,
      }),
    });
    const target = entry?.targetProject ?? group;
    void handleNewThread(scopeProjectRef(target.environmentId, target.id));
  });
  const handleProjectFolderContextMenu = useStableCallback(
    (
      group: SidebarProjectSnapshot,
      position: { x: number; y: number },
      source: ContextMenuSource,
    ) => {
      const api = readLocalApi();
      if (!api) return;
      void (async () => {
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            [
              { id: "new-thread", label: gt`New thread` },
              { id: "copy-path", label: gt`Copy path` },
              ...(canPinProject(group)
                ? [
                    group.pinned
                      ? { id: "unpin", label: gt`Unpin project`, icon: "pin-off" }
                      : { id: "pin", label: gt`Pin project`, icon: "pin" },
                  ]
                : []),
              { id: "project-settings", label: gt`Project settings`, icon: "settings" },
            ],
            position,
            source,
          ),
        );
        if (clicked._tag === "Failure") return;
        switch (clicked.value) {
          case "new-thread":
            startThreadInProjectFolder(group);
            return;
          case "copy-path":
            copyPathToClipboard(group.workspaceRoot, { path: group.workspaceRoot });
            return;
          case "pin":
          case "unpin":
            setProjectGroupPinned(group, clicked.value === "pin");
            return;
          case "project-settings":
            openProjectSettings(group);
            return;
        }
      })();
    },
  );

  // Queued threads and drafts render under Queue and nowhere else.
  const queueEntries = useThreadQueueStore((state) => state.entries);
  const queueMode = useThreadQueueStore((state) => state.mode);
  const queuedKeys = new Set(queueEntries.map(threadQueueEntryKey));
  const queuedDraftIds = new Set(
    queueEntries.flatMap((entry) => (entry.draftId === null ? [] : [entry.draftId])),
  );
  const [queueExpanded, setQueueExpanded] = useLocalStorage(
    QUEUE_EXPANDED_KEY,
    true,
    Schema.Boolean,
  );
  const toggleQueueExpanded = () => setQueueExpanded((value) => !value);
  const toggleDraftQueue = useStableCallback((draftId: DraftId, session: DraftSessionState) => {
    const store = useThreadQueueStore.getState();
    const key = threadQueueEntryKey({
      environmentId: session.environmentId,
      threadId: session.threadId,
    });
    toggleSidebarDraftQueue({
      queued: store.entries.some((entry) => threadQueueEntryKey(entry) === key),
      remove: () => store.remove(key),
      checkOperate: () => checkThreadOperations([session]),
      enqueue: () => {
        const prompt = useComposerDraftStore.getState().getComposerDraft(draftId)?.prompt ?? "";
        addToQueueOrSayWhy({
          environmentId: session.environmentId,
          threadId: session.threadId,
          draftId,
          // What other devices show for a draft they cannot open: the row's own preview text.
          label: replaceComposerContextReferences(prompt, (occurrence) => occurrence.label),
        });
      },
    });
  });

  // Hold dropped rows until server placement is confirmed; block another pickup from replacing the hold.
  const {
    drop: optimisticDrop,
    holdDuring: holdOptimisticDrop,
    release: releaseOptimisticDrop,
  } = useSidebarDropHold();
  const sidebarSections = useSidebarSections();
  const {
    shownQueueEntries,
    customSectionIds,
    workingShelfEnabled,
    pinnedThreads,
    draggableThreadKeys,
    activeReorderableThreadKeys,
    activeThreads,
    workingThreads,
    snoozedThreads,
    settledThreads,
    customThreads,
    snoozeNow,
    sectionCounts,
    searchableThreads,
    settledVisibleCount,
    settledCount,
    olderSettledShelf,
    hiddenSettledCount,
    showMoreSettled,
    settledShelfExpanded,
    toggleSettledShelf,
    snoozedShelfExpanded,
    toggleSnoozedShelf,
    workingShelfExpanded,
    toggleWorkingShelf,
    collapsedCustomSectionIds,
    toggleCustomSection,
    projectFolders,
    toggleProjectFolder,
    toggleProjectFolderShowAll,
    renderedSettledThreads,
    visibleSnoozedThreads,
    visibleWorkingThreads,
    visibleCustomThreads,
    orderedThreadKeys,
    threadByKey,
    settledThreadKeys,
    snoozedThreadKeys,
    sectionByThreadKey,
    pinnedKeys,
    activeKeys,
    customOrderKeys,
    pinnedKeysById,
    activeKeysById,
  } = useSidebarThreads({
    projectScopeKey,
    scopedProjectKeys,
    serverConfigs,
    connectedEnvironmentIds,
    optimisticDrop,
    queueEntries,
    sidebarSections,
    queueExpanded,
    threads: listedThreads,
    delegatedUnderParent,
    routeRowThreadKey,
    departingThreadKey,
    folderGroups: boringSidebarEnabled
      ? scopedProjectGroups.length === 0
        ? // An archived project keeps a folder for its active threads, below the rest.
          [...scopeGroups, ...projectGroups.filter((project) => project.archived)]
        : scopedProjectGroups
      : null,
    keepEmptyFolders: (group) =>
      scopedProjectGroups.length > 0 || (group.pinned && !group.archived),
  });
  const isQueueEntryActive = useStableCallback((entry: ThreadQueueEntry) =>
    sectionCounts.activeQueuedKeys.has(threadQueueEntryKey(entry)),
  );

  // Ranked across environments as the palette ranks them, so one
  // environment's list does not sit above another's better matches; rows
  // already shown keep their places while slower environments answer.
  const threadByMatchKey =
    threadSearch.matches.length === 0
      ? null
      : new Map(
          searchableThreads.map((thread) => [
            threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
            thread,
          ]),
        );
  const rankedServerMatches =
    threadByMatchKey === null
      ? []
      : rankMessageMatches(
          threadSearch.matches,
          (match) => {
            const thread = threadByMatchKey.get(threadSearchMatchKey(match));
            return thread ? threadSearchSubject(thread, null) : undefined;
          },
          foldSearchQuery(threadSearchQuery),
          // oxlint-disable-next-line react/purity -- Recency ranking samples the clock when the search matches change; the compiler recomputes it only then.
          Date.now(),
          // A list filter, as on mobile: a pick would move rows unexplained.
          { picks: false },
        );
  const serverMatchByKey = new Map(
    rankedServerMatches.map((match) => [threadSearchMatchKey(match), match] as const),
  );
  const [shownMessageOrder, setShownMessageOrder] = useState<ShownOrder | null>(null);
  const messageOrder = nextShownOrder(
    shownMessageOrder,
    threadSearch.query,
    [...serverMatchByKey.keys()],
    Number.POSITIVE_INFINITY,
  );
  if (messageOrder !== shownMessageOrder) setShownMessageOrder(messageOrder);
  const { titleMatches: threadTitleResults, contentMatches: threadContentResults } =
    searchSidebarThreads(searchableThreads, threadSearchQuery, new Set(messageOrder.keys));
  const threadSearchResults = [...threadTitleResults, ...threadContentResults];
  // Only rows listed for their messages show one, and open find on it.
  const threadSearchMatchByKey = new Map(
    threadContentResults.flatMap((thread) => {
      const key = threadSearchMatchKey({
        environmentId: thread.environmentId,
        threadId: thread.id,
      });
      const match = serverMatchByKey.get(key);
      return match ? [[key, match] as const] : [];
    }),
  );
  const threadSearchResultKeys = threadSearchResults.map((thread) =>
    scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
  );

  // The highlight follows its thread, so rows that arrive late do not move
  // it under Enter; a new query starts at the top.
  const activeSearchResultIndex = Math.max(
    0,
    searchHighlightKey === null ? 0 : threadSearchResultKeys.indexOf(searchHighlightKey),
  );
  const setActiveSearchResultIndex = (index: number | ((index: number) => number)) =>
    setSearchHighlightKey(
      threadSearchResultKeys[
        typeof index === "function" ? index(activeSearchResultIndex) : index
      ] ?? null,
    );
  const moveSearchHighlight = (step: 1 | -1) => {
    const count = threadSearchResults.length;
    setActiveSearchResultIndex((activeSearchResultIndex + step + count) % count);
  };

  const orderedThreadKeysRef = useRef(orderedThreadKeys);
  // Read changing maps/sets through refs so streamed events preserve row callbacks.
  const threadByKeyRef = useRef(threadByKey);
  const settledThreadKeysRef = useRef(settledThreadKeys);
  const snoozedThreadKeysRef = useRef(snoozedThreadKeys);

  const { draftIds, routeDraftComposer } = useSidebarDrafts(
    scopedProjectKeys,
    routeDraftIdForRows,
    draftTerminalLabels,
    queuedDraftIds,
  );
  // Draft rows sit above the threads, so jumps and traversal reach them first.
  // Search hides them, so they drop out while it is open.
  const listedDraftIds = isSearchingThreads ? EMPTY_DRAFT_IDS : draftIds;
  const draftIdByRowKey = new Map<string, DraftId>(listedDraftIds.map((id) => [`draft:${id}`, id]));
  const orderedRowKeys = [...draftIdByRowKey.keys(), ...orderedThreadKeys];
  const routeDraftRowKey = `draft:${routeDraftIdForRows}`;
  const routeRowKey = draftIdByRowKey.has(routeDraftRowKey) ? routeDraftRowKey : routeRowThreadKey;

  const jumpLabelByKey = (() => {
    const mapping = new Map<string, string>();
    for (const [index, rowKey] of orderedRowKeys.entries()) {
      const jumpCommand = threadJumpCommandForIndex(index);
      if (!jumpCommand) break;
      const label = shortcutLabelForCommand(keybindings, jumpCommand);
      if (label) mapping.set(rowKey, label);
    }
    return mapping;
  })();

  const navigateToThread = (threadRef: ScopedThreadRef, state?: HistoryState) => {
    if (useThreadSelectionStore.getState().selectedThreadKeys.size > 0) {
      clearSelection();
    }
    if (isMobile) {
      setOpenMobile(false);
    }
    return router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(threadRef),
      ...(state ? { state } : {}),
    });
  };

  const handleThreadFileDrop = async (threadRef: ScopedThreadRef, files: File[]) => {
    const landedBefore =
      router.buildLocation({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(threadRef),
      }).pathname === router.state.location.pathname;
    if (landedBefore) {
      queuePendingFileDrop({ threadRef, files });
      return;
    }

    // Hand files to the composer only once this drop's own history entry commits. Wait on that
    // entry, not navigate: TanStack leaves navigate pending when a blocker declines the push,
    // and settles it early when a later navigation starts.
    const navigationId = nextFileDropNavigationKey();
    const settled = Promise.withResolvers<void>();
    let queuedId: string | null = null;
    const unsubscribeCommit = router.history.subscribe(({ location }) => {
      if (location.state.sidebarFileDropId !== navigationId) return;
      if (queuedId === null) queuedId = queuePendingFileDrop({ threadRef, files });
      settled.resolve();
    });
    const unsubscribeBlocked = onNavigationBlocked(router.history, (state) => {
      if (state.sidebarFileDropId === navigationId) settled.resolve();
    });
    navigateToThread(threadRef, { sidebarFileDropId: navigationId }).catch(() => {
      if (queuedId !== null) clearPendingFileDrop(queuedId);
      settled.resolve();
    });
    await settled.promise;
    unsubscribeCommit();
    unsubscribeBlocked();
  };

  const navigateToDraft = (draftId: DraftId) => {
    clearSelection();
    if (isMobile) {
      setOpenMobile(false);
    }
    void router.navigate({ to: "/draft/$draftId", params: { draftId } });
  };

  const clearThreadSearch = () => {
    setThreadSearchQuery("");
    setSearchHighlightKey(null);
  };
  const selectThreadSearchResult = (thread: EnvironmentThreadShell) => {
    const ref = scopeThreadRef(thread.environmentId, thread.id);
    // A row listed for a message match opens find on it, as the palette does.
    const match = threadSearchMatchByKey.get(
      threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
    );
    const query = threadSearch.query;
    navigateToThread(ref);
    if (match) openThreadFindOnQuery(scopedThreadKey(ref), findForMessageMatch(match, query));
  };
  const handleThreadSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape" && isSearchingThreads) {
      event.preventDefault();
      event.stopPropagation();
      clearThreadSearch();
      return;
    }
    if (threadSearchResults.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveSearchHighlight(1);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      moveSearchHighlight(-1);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const result = threadSearchResults[activeSearchResultIndex];
      if (result) selectThreadSearchResult(result);
    }
  };

  // The ref write stops the compiler memoizing this, and every row receives it.
  const startThreadRename = useStableCallback((threadRef: ScopedThreadRef, title: string) => {
    if (!readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope)) return;
    setRenamingThreadRef(threadRef);
    setRenamingTitle(title);
    renamingOriginalTitleRef.current = title;
  });
  const cancelThreadRename = () => setRenamingThreadRef(null);
  // FORK: stable for the same reason as `rowLayout`; every row receives it.
  const commitThreadRename = useStableCallback((threadRef: ScopedThreadRef, title: string) => {
    const originalTitle = renamingOriginalTitleRef.current;
    void (async () => {
      if (!readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope)) return;
      const trimmed = title.trim();
      setRenamingThreadRef(null);
      if (trimmed.length === 0) {
        toastManager.add({ type: "warning", title: gt`Thread title cannot be empty` });
        return;
      }
      if (trimmed === originalTitle) return;
      const result = await updateThreadMetadata({
        environmentId: threadRef.environmentId,
        input: { threadId: threadRef.threadId, title: trimmed },
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to rename thread`,
            description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  });

  const readOpensPullRequestsInRightPanel = useStableCallback(() => routeThreadRef !== null);
  const handleThreadClick = (event: ReactMouseEvent, threadRef: ScopedThreadRef) => {
    if (isSidebarNestedLinkClick(event.target)) return;
    const isMac = isMacPlatform(navigator.platform);
    const isModClick = isMac ? event.metaKey : event.ctrlKey;
    const threadKey = scopedThreadKey(threadRef);
    const openThreadKey =
      routeRowThreadKey !== null && orderedThreadKeysRef.current.includes(routeRowThreadKey)
        ? routeRowThreadKey
        : null;
    if (isModClick) {
      event.preventDefault();
      toggleThreadSelection(threadKey, openThreadKey);
      return;
    }
    if (event.shiftKey) {
      event.preventDefault();
      rangeSelectTo(threadKey, orderedThreadKeysRef.current, openThreadKey);
      return;
    }
    // macOS keeps counting quick clicks across rows, so only the open row's trailing click is a double-click.
    if (isTrailingDoubleClick(event.detail) && routeThreadKey === threadKey) {
      return;
    }
    navigateToThread(threadRef);
  };
  const handleThreadClickStable = useStableCallback(handleThreadClick);

  // Snapshot navigation before partition mutation; background parks use a null plan.
  const planForwardNavigation = (
    threadKey: string,
    coParkingKeys?: ReadonlySet<string>,
  ): (() => void) | null => {
    if (readRouteThreadKey(router) !== threadKey) return null;
    const shell = threadByKeyRef.current.get(threadKey);
    const orderedKeys = orderedThreadKeysRef.current;
    const settledKeys = settledThreadKeysRef.current;
    const snoozedKeys = snoozedThreadKeysRef.current;
    const anchorKey = routeThreadKey === threadKey ? routeRowThreadKey : null;
    const currentIndex = orderedKeys.indexOf(anchorKey ?? threadKey);
    const nextCardRefs =
      currentIndex === -1
        ? []
        : [...orderedKeys.slice(currentIndex + 1), ...orderedKeys.slice(0, currentIndex)].flatMap(
            (key) => {
              const thread = threadByKeyRef.current.get(key);
              return thread &&
                !settledKeys.has(key) &&
                !snoozedKeys.has(key) &&
                !coParkingKeys?.has(key)
                ? [scopeThreadRef(thread.environmentId, thread.id)]
                : [];
            },
          );
    return () => {
      // Another client can delete, settle or snooze a candidate while the park is pending.
      const now = new Date().toISOString();
      const nextRef = nextCardRefs.find((ref) => {
        const thread = readThreadShell(ref);
        return (
          thread !== null &&
          thread.settledOverride !== "settled" &&
          !effectiveSnoozed(thread, { now })
        );
      });
      if (nextRef) navigateToThread(nextRef);
      else if (shell) void handleNewThread(scopeProjectRef(shell.environmentId, shell.projectId));
      else void router.navigate({ to: "/" });
    };
  };

  const attemptSettle = (
    threadRef: ScopedThreadRef,
    opts: { coSettlingKeys?: ReadonlySet<string> } = {},
  ) => {
    void (async () => {
      const threadKey = scopedThreadKey(threadRef);
      if (settlingThreadKeysRef.current.has(threadKey)) return;
      settlingThreadKeysRef.current.add(threadKey);
      const navigateAfterSettle = planForwardNavigation(threadKey, opts.coSettlingKeys);
      if (navigateAfterSettle) departRouteThread(threadKey);
      const result = await settleThread(threadRef);
      settlingThreadKeysRef.current.delete(threadKey);
      if (result._tag === "Failure") {
        stayOnRouteThread(threadKey);
        if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Failed to settle thread`,
              description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
            }),
          );
        }
        return;
      }
      if (
        shouldNavigateAfterThreadPark({
          threadKey,
          currentThreadKey: readRouteThreadKey(router),
          action: "settle",
          now: new Date().toISOString(),
          thread: readThreadShell(threadRef),
        })
      ) {
        navigateAfterSettle?.();
      } else {
        stayOnRouteThread(threadKey);
      }
    })();
  };
  const attemptSettleStable = useStableCallback(attemptSettle);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this sidebar's settle handler in the module-level settleAndAdvance registry
  useEffect(() => registerSettleAndAdvance(attemptSettleStable), [attemptSettleStable]);
  const settleThreads = (threadKeys: readonly string[]) => {
    const coSettlingKeys = new Set(threadKeys);
    for (const threadKey of threadKeys) {
      const thread = threadByKeyRef.current.get(threadKey);
      if (!thread || thread.settledOverride === "settled") continue;
      attemptSettle(scopeThreadRef(thread.environmentId, thread.id), { coSettlingKeys });
    }
  };
  const attemptUnsettle = (threadRef: ScopedThreadRef) => {
    void (async () => {
      const result = await unsettleThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to un-settle thread`,
            description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };
  const attemptUnsnooze = (threadRef: ScopedThreadRef) => {
    void (async () => {
      const result = await unsnoozeThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to wake thread`,
            description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };
  /** A scrolling list has no slack to collapse into: shortening it would clamp the scroll offset
   * and slide every row, the picked-up one included, out from under the pointer. */
  const [listScrolls, setListScrolls] = useState(false);
  const restrictBelowPins: Modifier = (args) =>
    restrictBelowSidebarLabel(args, dragLabelOffsetRef.current);
  const dndModifiers = [
    restrictToVerticalAxis,
    restrictBelowPins,
    restrictToFirstScrollableAncestor,
  ];
  const attachListMotionRef = (node: HTMLUListElement) => {
    threadListRef.current = node;
    const motion = createSidebarListMotion(node);
    listMotionRef.current = motion;
    motion.update(false);
    const shiftGuard = createSidebarShiftGuard(node);
    shiftGuardRef.current = shiftGuard;
    return () => {
      // Search replaces this list while the Sidebar stays mounted, and a drag
      // whose rows are gone can never drop. The compiler memoizes this callback
      // with no deps (it reads only refs), so the cleanup runs only on unmount.
      dragSensorRef.current?.cancel();
      motion.dispose();
      shiftGuard.dispose();
      if (listMotionRef.current === motion) listMotionRef.current = null;
      if (shiftGuardRef.current === shiftGuard) shiftGuardRef.current = null;
      if (threadListRef.current === node) threadListRef.current = null;
    };
  };

  const attachTreeRef = (node: HTMLUListElement) => {
    const detachMotion = attachListMotionRef(node);
    const detachTree = attachSidebarTree(node);
    return () => {
      detachTree?.();
      detachMotion();
    };
  };

  // Folder rows only drag out to the composer; folders own their order, so nothing drops in the list.
  const isContextDrag =
    projectFolders !== null ||
    dragState?.contextDrag === true ||
    dragState?.activeSection === "working";
  const dragTargetSection = isContextDrag ? null : (dragState?.targetSection ?? null);
  const finishThreadDrag = (started: boolean) => {
    dragSensorRef.current = null;
    contextDragKeyRef.current = null;
    dragScrollRef.current = null;
    endThreadContextDrag();
    if (started) {
      listMotionRef.current?.release();
      setDragState(null);
    }
  };
  const attachDragSensor = (sensor: SidebarPointerSensor) => {
    dragSensorRef.current = sensor;
  };
  const cancelThreadDrag = () => {
    dragSensorRef.current?.cancel();
  };
  const contextDragThreads = (): ReadonlyArray<ScopedThreadRef> => {
    const key = contextDragKeyRef.current;
    if (key === null) return [];
    const selected = useThreadSelectionStore.getState().selectedThreadKeys;
    const keys = selected.has(key) ? [...selected] : [key];
    return keys.flatMap((candidate) => {
      const ref = parseScopedThreadKey(candidate);
      return ref ? [ref] : [];
    });
  };
  const pointerOutsideThreadList = (point: { x: number; y: number }) => {
    // Search results replace the thread list, so only one of them is mounted.
    const bounds = (threadListRef.current ?? searchResultsListRef.current)?.getBoundingClientRect();
    return bounds !== undefined && (point.x < bounds.left || point.x > bounds.right);
  };
  // The path out of the list often crosses dnd-kit's edge zone, which autoscrolls the sidebar.
  const restoreDragScroll = () => {
    const scroll = dragScrollRef.current;
    if (scroll && scroll.viewport.scrollTop !== scroll.top) scroll.viewport.scrollTop = scroll.top;
  };
  const moveThreadContextDrag = (point: { x: number; y: number }) => {
    // Search results cannot reorder, so their context preview starts inside the list.
    const contextDrag = searchResultsListRef.current !== null || pointerOutsideThreadList(point);
    setDragState((current) =>
      current === null || current.contextDrag === contextDrag
        ? current
        : { ...current, contextDrag },
    );
    if (!contextDrag) {
      endThreadContextDrag();
      return false;
    }
    restoreDragScroll();
    const threads = contextDragThreads();
    const threadRef = parseScopedThreadKey(contextDragKeyRef.current ?? "");
    const title = (threadRef && readThreadShell(threadRef)?.title.trim()) || gt`Thread`;
    moveThreadContextDragGhost(point, { title, count: threads.length });
    return true;
  };
  const dropThreadContextDrag = (point: { x: number; y: number }) => {
    if (!pointerOutsideThreadList(point)) return false;
    restoreDragScroll();
    dropThreadContext(point, contextDragThreads());
    // Releasing outside the list never reorders, whether or not a composer took the drop.
    return true;
  };
  // useSensor memoizes options identity; fresh options rebuild DndContext and every sortable row.
  const pointerSensorOptions = {
    distance: SIDEBAR_DRAG_DISTANCE,
    onAttach: attachDragSensor,
    onFinish: finishThreadDrag,
    onMove: moveThreadContextDrag,
    onDrop: dropThreadContextDrag,
  };
  const dndSensors = useSensors(useSensor(SidebarPointerSensor, pointerSensorOptions));
  const sectionByThreadKeyRef = useRef(sectionByThreadKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes committed list data to refs read by stable drag and sweep callbacks
  useLayoutEffect(() => {
    projectGroupsRef.current = projectGroups;
    orderedThreadKeysRef.current = orderedThreadKeys;
    threadByKeyRef.current = threadByKey;
    settledThreadKeysRef.current = settledThreadKeys;
    snoozedThreadKeysRef.current = snoozedThreadKeys;
    sectionByThreadKeyRef.current = sectionByThreadKey;
  });
  const startActionSweep = useStableCallback(
    (threadRef: ScopedThreadRef, action: SidebarSweepAction, event: PointerEvent) => {
      const originKey = scopedThreadKey(threadRef);
      const originSection = sectionByThreadKeyRef.current.get(originKey);
      const canApply = (key: string) => {
        const thread = threadByKeyRef.current.get(key);
        return (
          thread !== undefined &&
          sectionByThreadKeyRef.current.get(key) === originSection &&
          serverConfigs.has(thread.environmentId)
        );
      };
      let targetKey: string | null = null;
      let sweptKeys: string[] = [];
      const sweepTo = (key: string | null) => {
        if (key === null || key === targetKey) return;
        targetKey = key;
        sweptKeys = resolveSidebarSweepKeys(orderedThreadKeysRef.current, originKey, key, canApply);
        setActionSweep({ action, keys: new Set(sweptKeys) });
      };
      dragSensorRef.current = new SidebarPointerSensor({
        active: originKey,
        event,
        options: {
          distance: SIDEBAR_DRAG_DISTANCE,
          onAttach: () => {},
          onFinish: () => {
            dragSensorRef.current = null;
            setActionSweep(null);
          },
        },
        onPending: () => {},
        onStart: () => sweepTo(originKey),
        onMove: ({ y }) =>
          sweepTo(threadListRef.current && sidebarThreadKeyAtY(threadListRef.current, y)),
        onEnd: () => {
          const keys = sweptKeys.filter(canApply);
          if (action === "settle") {
            settleThreads(keys);
            return;
          }
          for (const key of keys) {
            const ref = parseScopedThreadKey(key);
            if (ref === null) continue;
            if (action === "unsettle") attemptUnsettle(ref);
            else attemptUnsnooze(ref);
          }
        },
        onCancel: () => {},
        onAbort: () => {},
      });
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases the held drop once the server's thread state catches up with it
  useEffect(() => {
    if (optimisticDrop === null) return;
    const canonicalByKey = new Map(
      threads.map((thread) => [
        scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
        thread,
      ]),
    );
    const thread = canonicalByKey.get(optimisticDrop.key);
    const destinationKeys = sidebarDropDestinationKeys(optimisticDrop.section, {
      pinnedOrder: pinnedKeys,
      activeOrder: activeKeys,
      customOrders: customOrderKeys,
    });
    const keyByThread = new Map(
      destinationKeys.flatMap((key) => {
        const canonical = canonicalByKey.get(key);
        return canonical === undefined
          ? []
          : [
              [
                key,
                (optimisticDrop.section === "pinned"
                  ? canonical.pinOrderKey
                  : canonical.activeOrderKey) ?? null,
              ] as const,
            ];
      }),
    );
    if (
      shouldReleaseOptimisticDrop({
        drop: optimisticDrop,
        thread,
        now: new Date().toISOString(),
        customSectionIds,
        destinationKeys,
        keyByThread,
        queued: queuedKeys.has(optimisticDrop.key),
      })
    ) {
      releaseOptimisticDrop();
    }
  }, [
    activeKeys,
    customOrderKeys,
    customSectionIds,
    optimisticDrop,
    pinnedKeys,
    queuedKeys,
    releaseOptimisticDrop,
    threads,
  ]);
  const attemptPin = (threadRef: ScopedThreadRef) => {
    void (async () => {
      const result = await pinThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to pin thread`,
            description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };
  const attemptUnpin = (threadRef: ScopedThreadRef) => {
    void (async () => {
      const result = await confirmAndUnpinThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to unpin thread`,
            description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };

  // dnd-kit reuses the last pointermove's `over` at release, but a content-visibility row
  // resizing can scroll the list a few pixels before mouseup, so that `over` can describe a
  // layout the user never released over. Keep the real pointer to resolve the drop at release.
  const dragPointerRef = useRef<{ x: number; y: number } | null>(null);
  const dragPointerIdRef = useRef<number | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks the dragging pointer on window while a drag is active
  useEffect(() => {
    if (dragState === null) {
      dragPointerRef.current = null;
      return;
    }
    const track = (event: PointerEvent) => {
      // Only the pointer that started this drag may steer it: a resting finger or hovering pen
      // otherwise hijacked 8/8 drops into the Queue. Fail closed with no captured id (a future
      // keyboard sensor), letting `over` decide rather than whichever pointer moved last.
      if (dragPointerIdRef.current === null || event.pointerId !== dragPointerIdRef.current) return;
      dragPointerRef.current = { x: event.clientX, y: event.clientY };
    };
    window.addEventListener("pointermove", track, { capture: true });
    return () => window.removeEventListener("pointermove", track, { capture: true });
  }, [dragState]);

  const handleThreadDragStart = (event: DragStartEvent) => {
    const activeKey = String(event.active.id);
    if (sidebarPickupRefused(activeKey, optimisticDrop)) return;
    contextDragKeyRef.current = activeKey;
    const fromQueue = queuedKeys.has(activeKey);
    const queuedThread = fromQueue ? threadByKey.get(activeKey) : undefined;
    const activeSection = !fromQueue
      ? sectionByThreadKey.get(activeKey)
      : queuedThread === undefined
        ? "active"
        : sidebarRestingSection(
            queuedThread,
            serverConfigs.get(queuedThread.environmentId)?.environment.capabilities,
            new Date().toISOString(),
            customSectionIds,
          );
    if (activeSection === undefined) return;
    // Stop normal section motion before dnd-kit measures the picked-up row.
    listMotionRef.current?.suspend();
    setListScrolls(sidebarScroller(threadListRef.current) !== null);
    const list = threadListRef.current;
    const viewport = list?.closest('[data-slot="scroll-area-viewport"]');
    dragScrollRef.current = viewport ? { viewport, top: viewport.scrollTop } : null;
    const header = list?.querySelector<HTMLElement>('[data-testid="sidebar-pinned-header"]');
    if (list && header) {
      const listRect = list.getBoundingClientRect();
      const scale = list.offsetWidth > 0 ? listRect.width / list.offsetWidth : 1;
      dragLabelOffsetRef.current =
        header.getBoundingClientRect().top - listRect.top + SIDEBAR_DRAG_LABEL_HEIGHT * scale;
    } else {
      dragLabelOffsetRef.current = 0;
    }
    dragPointerIdRef.current =
      event.activatorEvent instanceof PointerEvent ? event.activatorEvent.pointerId : null;
    setDragState({
      activeKey,
      activeSection,
      fromQueue,
      queuedDraft: fromQueue && queuedThread === undefined,
      // A Queue row targets nothing until it moves: dropped where it was, it stays queued.
      targetSection: fromQueue ? null : activeSection,
      overZone: null,
      // A first over on a snooze zone projects as the row's own slot, not as "no over".
      stickyOverId: activeKey,
      contextDrag: false,
      queueEntryCount: shownQueueEntries.length,
      occurredAt: new Date().toISOString(),
      activationY:
        event.activatorEvent instanceof PointerEvent ? event.activatorEvent.clientY : null,
    });
  };
  // Include every visible row in the measured order. Older servers disable
  // pickup on their rows without changing where those rows render.
  const keysOf = (list: readonly EnvironmentThreadShell[]) =>
    list.map((thread) => scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)));
  const hasProjectFolders = projectFolders !== null && projectFolders.length > 0;
  const sidebarListItemsFresh = buildSidebarListItems({
    pinned: keysOf(pinnedThreads),
    active: keysOf(activeThreads),
    working: { total: workingThreads.length, visible: keysOf(visibleWorkingThreads) },
    snoozed: { total: snoozedThreads.length, visible: keysOf(visibleSnoozedThreads) },
    // Counts older settled threads not yet loaded, so their shelf still renders.
    settled: { total: settledCount, visible: keysOf(renderedSettledThreads) },
    custom: visibleCustomThreads.map((block) => ({
      id: block.section.id,
      visible: keysOf(block.visible),
      collapsed: collapsedCustomSectionIds.includes(block.section.id),
    })),
    keepEmpty: hasProjectFolders,
  });
  // Preserve the list while streamed updates leave order unchanged to retain row memoization.
  const sidebarListItemsKey = sidebarListItemsFresh
    .map((item) =>
      item.kind === "thread"
        ? item.section + ":" + item.key
        : item.marker === "custom-header"
          ? `${item.marker}:${item.sectionId}:${item.collapsed ? "collapsed" : "open"}`
          : item.marker,
    )
    .join("\n");
  const [sidebarListItemsState, setSidebarListItems] = useState(sidebarListItemsFresh);
  const [sidebarListItemsKeyState, setSidebarListItemsKeyState] = useState(sidebarListItemsKey);
  let sidebarListItems = sidebarListItemsState;
  if (sidebarListItemsKeyState !== sidebarListItemsKey) {
    setSidebarListItemsKeyState(sidebarListItemsKey);
    setSidebarListItems(sidebarListItemsFresh);
    // Update the local list too; threadByKey already omits rows moved into collapsed shelves.
    sidebarListItems = sidebarListItemsFresh;
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels the dnd-kit drag sensor when the dragged row leaves the list
  useEffect(() => {
    if (
      dragState !== null &&
      sidebarDragLostItsRow(dragState.activeKey, sidebarListItems, queuedKeys)
    ) {
      cancelThreadDrag();
    }
  }, [cancelThreadDrag, dragState, queuedKeys, sidebarListItems]);
  // Only order, section, or draft changes need layout reads and motion.
  const listMotionLayoutKey = [
    sidebarListItemsKey,
    projectFolders
      ?.map(
        (folder) =>
          `${folder.group.projectKey}:${folder.canShowLess}:${folder.threads.map(threadShellKey).join(",")}`,
      )
      .join("\n") ?? "",
    visibleDraftSessionCount,
    routeDraftIdForRows ?? "",
  ].join("\0");
  const listMotionAnimate =
    dragState === null && sidebarListItems.length + visibleDraftSessionCount > 0;
  // Cache on both fields so layout-key changes trigger the effect even when animate is unchanged.
  const listMotionPass = { layoutKey: listMotionLayoutKey, animate: listMotionAnimate };
  const shelfExpansionKey = [workingShelfExpanded, snoozedShelfExpanded, settledShelfExpanded].join(
    ":",
  );
  const previousShelfExpansionKeyRef = useRef(shelfExpansionKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records moved rows and updates list motion after each layout-affecting commit
  useLayoutEffect(() => {
    shiftGuardRef.current?.update();
    // Shelf rows would travel over stationary headers below the bottom-anchored shelf.
    const shelvesUnchanged = previousShelfExpansionKeyRef.current === shelfExpansionKey;
    previousShelfExpansionKeyRef.current = shelfExpansionKey;
    listMotionRef.current?.update(listMotionPass.animate && shelvesUnchanged);
  }, [listMotionPass, shelfExpansionKey]);
  const draggedKey = dragState?.activeKey;
  const draggedSection = dragState?.activeSection;
  const draggedFromQueue = dragState?.fromQueue ?? false;
  const draggedQueuedDraft = dragState?.queuedDraft ?? false;
  const dragOrigin: SidebarDragOrigin | null =
    draggedKey === undefined || draggedSection === undefined
      ? null
      : {
          activeKey: draggedKey,
          activeSection: draggedSection,
          fromQueue: draggedFromQueue,
          queuedDraft: draggedQueuedDraft,
        };
  const dragListItems = sidebarDragListItems(sidebarListItems, dragOrigin);
  // The Snoozed shelf's zones for the lifted row, or null when it may not be snoozed there.
  const snoozeZoneIds = (() => {
    if (dragOrigin === null) return null;
    const source = threadByKey.get(dragOrigin.activeKey);
    const allowed = sidebarSnoozeDropAllowed({
      drag: dragOrigin,
      ...sidebarSnoozeGateOf(
        source,
        source === undefined
          ? undefined
          : serverConfigs.get(source.environmentId)?.environment.capabilities,
        // oxlint-disable-next-line react/purity -- The drag preview samples the clock per drag render; the release re-checks the gate with a fresh clock.
        new Date().toISOString(),
      ),
    });
    return allowed ? sidebarSnoozeZoneIds(dragListItems, dragOrigin.activeKey) : null;
  })();
  const snoozeAllowed = snoozeZoneIds !== null;
  const snoozeZoneSet = snoozeZoneIds === null ? null : new Set(snoozeZoneIds);
  const dragStickyOverId = dragState?.stickyOverId ?? null;
  const dragPickup = dragState?.pickup;
  const snoozeHint = dragPickup?.snoozeHint ?? "closed";
  // Where the Queue renders this drag, and whether it collapses to its header.
  const queuePlacement = sidebarQueuePlacement({
    sectionCount: (sidebarSections ?? []).length,
    entryCount: sidebarDragQueueEntryCount(dragState?.queueEntryCount, shownQueueEntries),
    dropShown: !isContextDrag && dragOrigin !== null && !dragOrigin.fromQueue,
    listScrolls,
    liftedFromShelf:
      dragOrigin !== null &&
      !dragOrigin.fromQueue &&
      (dragOrigin.activeSection === "snoozed" || dragOrigin.activeSection === "settled"),
  });
  const queueBoundary = sidebarQueueBoundary(queuePlacement);
  // Once per drag, on the layout the pickup render committed: the docked Queue appears or
  // collapses at pickup, so measuring before it reads the wrong neighbours. Kept in the drag
  // state so the hint's place cannot flip mid-drag.
  const pickupPending = dragState !== null && dragState.pickup === undefined;
  const pickupFromQueue = dragOrigin?.fromQueue === true;
  const queueAfterRows = queuePlacement.belowShelves;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the committed pickup layout from the DOM once per drag
  useLayoutEffect(() => {
    if (!pickupPending) return;
    const pickup = measureSidebarPickup(threadListRef.current, {
      snoozeAllowed,
      fromQueue: pickupFromQueue,
      queueAfterRows,
    });
    setDragState((current) =>
      current === null || current.pickup !== undefined ? current : { ...current, pickup },
    );
  }, [pickupFromQueue, pickupPending, queueAfterRows, snoozeAllowed]);
  const handleThreadDragOver = (event: DragOverEvent) => {
    const overId = event.over ? String(event.over.id) : null;
    // Resolve against the updater's state: the first move can arrive before
    // the render that learned this drag started in the Queue.
    setDragState((current) =>
      current === null || current.activeKey !== String(event.active.id)
        ? current
        : {
            ...current,
            ...nextSidebarDragOver({
              current,
              overId,
              activeKey: current.activeKey,
              items: sidebarDragListItems(sidebarListItems, current),
              queuedKeys,
              queueDropId: QUEUE_DROP_ID,
            }),
          },
    );
  };
  // The Queue header and "Show N more" join the context after the rows (`sidebarSortableIds`).
  const sortableIds = sidebarSortableIds(sidebarListItems, QUEUE_DROP_ID);
  // Keep non-drag orders constant to preserve sorting strategy and row identity during streaming.
  // A Queue row never previews in the main list. Working beta: the inbox is time-ordered too, so
  // the preview shows the slot a drop will land in, not the slot under the pointer.
  const { settledOrder: draggedSettledOrder, activeOrder: draggedActiveOrder } =
    dragState === null || dragState.fromQueue
      ? NO_DRAGGED_ORDERS
      : resolveDraggedOrders({
          drag: dragState,
          threadByKey,
          settledThreads,
          activeThreads,
          workingShelfEnabled,
        });
  const sidebarSortingStrategy = createSidebarSortingStrategy({
    items: sidebarListItems,
    enabled: !isContextDrag,
    boundaryLabelHeight: SIDEBAR_DRAG_LABEL_HEIGHT,
    settledOrder: draggedSettledOrder,
    ...(draggedActiveOrder === undefined ? {} : { activeOrder: draggedActiveOrder }),
    settledExpanded: settledShelfExpanded,
    settledVisibleCount,
    routeThreadKey: routeRowThreadKey,
    snoozedThreadCount: snoozedThreads.length,
    ...(dragPickup?.dockedQueueHeight === undefined
      ? {}
      : { dockedQueueHeight: dragPickup.dockedQueueHeight }),
    trailingHeight: dragPickup?.trailingHeight ?? 0,
    queueBoundary,
    ...sidebarStrategyDragInput({
      stickyOverId: dragStickyOverId,
      snoozeZoneIds: snoozeZoneSet,
      hint: snoozeHint,
    }),
  });
  const dragActivationY = dragState?.activationY;
  // Hidden and filtered threads keep their keys (`pinnedKeysById`, `activeKeysById`). Reserve
  // those slots without including the rows in the visible drop order or writing to them.
  const dropBoard: SidebarDropBoard = {
    pinnedOrder: pinnedKeys,
    pinnedKeysById,
    reorderableKeys: draggableThreadKeys,
    activeOrder: activeKeys,
    activeKeysById,
    activeReorderableKeys: activeReorderableThreadKeys,
    activeTimeOrdered: workingShelfEnabled,
    customSectionIds,
    customOrders: customOrderKeys,
  };
  const dndCollisionDetection = (() => {
    if (dragOrigin === null) return createSidebarCollisionDetection(() => true);
    const source = threadByKey.get(dragOrigin.activeKey);
    if (source === undefined && !dragOrigin.queuedDraft) {
      return createSidebarCollisionDetection(() => false);
    }
    // Built once per drag, not per candidate on every pointer move.
    const capabilities =
      source === undefined
        ? undefined
        : serverConfigs.get(source.environmentId)?.environment.capabilities;
    const planSource =
      source === undefined
        ? undefined
        : {
            ...source,
            supportsSettlement: capabilities?.threadSettlement === true,
            supportsSections: capabilities?.threadSidebarSections === true,
          };
    return createSidebarCollisionDetection(
      (id) =>
        isSidebarDragCandidate({
          id,
          drag: dragOrigin,
          items: dragListItems,
          queuedKeys,
          queueDropId: QUEUE_DROP_ID,
          snoozeAllowed,
          planKind: (target) =>
            planSource === undefined
              ? "none"
              : planSidebarThreadDrop(
                  sidebarDropPlanInput(dropBoard, dragOrigin, planSource, target),
                ).kind,
        }),
      {
        items: dragListItems,
        activationY: dragActivationY ?? null,
        // Zones are hit where painted, before the gate, so a refused row gets none of them. The
        // empty shelf's box is one only while its hint shows.
        ...(dragOrigin.queuedDraft
          ? {}
          : {
              pointerDropIds: [
                QUEUE_DROP_ID,
                ...(snoozeZoneIds ?? []).filter(
                  (id) => id !== SNOOZED_PLACEHOLDER_ID || snoozeHint !== "closed",
                ),
              ],
            }),
        // Queue rows only take part in a drag that started in the Queue.
        ...(dragOrigin.fromQueue ? { freeIds: [...queuedKeys] } : { excludeIds: [...queuedKeys] }),
      },
    );
  })();
  const performSnooze = async (
    threadRef: ScopedThreadRef,
    preset: Pick<SnoozePreset, "snoozedUntil">,
    opts: { coSnoozingKeys?: ReadonlySet<string> } = {},
  ) => {
    const threadKey = scopedThreadKey(threadRef);
    if (snoozingThreadKeysRef.current.has(threadKey)) {
      return { status: "skipped" } as const;
    }
    snoozingThreadKeysRef.current.add(threadKey);
    const navigateAfterSnooze = planForwardNavigation(threadKey, opts.coSnoozingKeys);
    if (navigateAfterSnooze) departRouteThread(threadKey);
    const result = await snoozeThread(threadRef, preset.snoozedUntil);
    snoozingThreadKeysRef.current.delete(threadKey);
    if (result._tag === "Failure") {
      stayOnRouteThread(threadKey);
      return isAtomCommandInterrupted(result)
        ? ({ status: "interrupted" } as const)
        : ({ status: "failure", error: squashAtomCommandFailure(result) } as const);
    }
    if (
      shouldNavigateAfterThreadPark({
        threadKey,
        currentThreadKey: readRouteThreadKey(router),
        action: "snooze",
        now: new Date().toISOString(),
        thread: readThreadShell(threadRef),
      })
    ) {
      navigateAfterSnooze?.();
    } else {
      stayOnRouteThread(threadKey);
    }
    return { status: "success" } as const;
  };
  const attemptSnooze = useStableCallback(
    (
      threadRef: ScopedThreadRef,
      preset: Pick<SnoozePreset, "snoozedUntil">,
      opts: { coSnoozingKeys?: ReadonlySet<string> } = {},
    ) => {
      void (async () => {
        const outcome = await performSnooze(threadRef, preset, opts);
        if (outcome.status === "failure") {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Failed to snooze thread`,
              description: thrownErrorMessage(outcome.error, m) ?? gt`An error occurred.`,
            }),
          );
          return;
        }
      })();
    },
  );
  const handleThreadDragEnd = (event: DragEndEvent) => {
    if (projectFolders !== null) return;
    const activeKey = String(event.active.id);
    // Drag start recorded where the row came from; a drag it ignored has nothing to drop.
    const drag = dragState?.activeKey === activeKey ? dragState : null;
    if (drag === null) return;
    // A release inside the Queue header enqueues, whatever `over` was left holding. Additive on
    // purpose: it rescues a drop the pointer was visibly inside and never redirects one away.
    const pointer = dragPointerRef.current;
    const headerNode =
      drag.fromQueue || drag.queuedDraft
        ? null
        : threadListRef.current?.querySelector<HTMLElement>('[data-testid="sidebar-queue-header"]');
    const headerRect = headerNode?.getBoundingClientRect() ?? null;
    // Same visibility rule as the collision detector: a release only counts where the header is
    // actually painted, never where it is merely laid out beyond its scroller's clip.
    const releasedOverQueue =
      pointer !== null &&
      headerRect !== null &&
      headerNode != null &&
      pointerOverVisibleRect(headerNode, headerRect, pointer);
    const activeThread = threadByKey.get(activeKey);
    const capabilities =
      activeThread === undefined
        ? undefined
        : serverConfigs.get(activeThread.environmentId)?.environment.capabilities;
    const now = new Date().toISOString();
    // Where the thread rests now: a peer may have moved it while it was lifted.
    const { liveSection, snoozeAllowed } = sidebarReleaseSnoozeState({
      drag,
      listedSection: sectionByThreadKey.get(activeKey),
      restingSection:
        activeThread === undefined
          ? undefined
          : sidebarRestingSection(activeThread, capabilities, now, customSectionIds),
      ...sidebarSnoozeGateOf(activeThread, capabilities, now),
    });
    const route = routeSidebarDragEnd({
      drag,
      overId: releasedOverQueue
        ? QUEUE_DROP_ID
        : event.over === null
          ? null
          : String(event.over.id),
      items: sidebarDragListItems(sidebarListItems, drag),
      queuedKeys,
      queueDropId: QUEUE_DROP_ID,
      queueWritable: !useThreadQueueStore.getState().readOnly,
      snoozeAllowed,
    });
    const queue = useThreadQueueStore.getState();
    const entryIndex = (key: string) =>
      queue.entries.findIndex((entry) => threadQueueEntryKey(entry) === key);
    if (route.kind === "none") return;
    if (route.kind === "reorder-queue") {
      const entry = queue.entries[entryIndex(activeKey)];
      const toIndex = entryIndex(route.overKey);
      if (entry !== undefined && toIndex >= 0) queue.enqueue(entry, toIndex);
      return;
    }
    if (activeThread === undefined) return;
    const threadRef = scopeThreadRef(activeThread.environmentId, activeThread.id);
    const queueEntry = {
      environmentId: activeThread.environmentId,
      threadId: activeThread.id,
      draftId: null,
      label: activeThread.title,
    };
    const errorToast = (title: string) => (error: unknown) =>
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title,
          description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
        }),
      );
    const run = async (operation: Promise<AtomCommandResult<unknown, unknown>>, title: string) => {
      const result = await operation;
      if (result._tag === "Success") return true;
      if (!isAtomCommandInterrupted(result)) errorToast(title)(squashAtomCommandFailure(result));
      return false;
    };
    if (route.kind === "enqueue") {
      void runSidebarEnqueueDrop({
        liveSection,
        checkOperate: () => checkThreadOperations([activeThread]),
        enqueue: () => addToQueueOrSayWhy(queueEntry),
        wake: () => run(unsnoozeThread(threadRef), gt`Failed to wake thread`),
      });
      return;
    }
    if (route.kind === "snooze") {
      void runSidebarSnoozeDrop({
        drag,
        liveSection,
        checkOperate: () => checkThreadOperations([activeThread]),
        snooze: (snoozedUntil) => performSnooze(threadRef, { snoozedUntil }),
        unqueue: () => useThreadQueueStore.getState().remove(activeKey),
        reportFailure: errorToast(gt`Failed to snooze thread`),
      });
      return;
    }
    const { target } = route;
    // A main-list row re-reads its section: it may have moved while lifted.
    const activeSection = drag.fromQueue
      ? drag.activeSection
      : (sectionByThreadKey.get(activeKey) ?? drag.activeSection);
    const plan = planSidebarThreadDrop(
      sidebarDropPlanInput(
        dropBoard,
        { activeKey, activeSection, fromQueue: drag.fromQueue },
        {
          ...activeThread,
          supportsSettlement: capabilities?.threadSettlement === true,
          supportsSections: capabilities?.threadSidebarSections === true,
        },
        target,
      ),
    );
    const unqueue = sidebarDropUnqueue(route.unqueue, plan);
    const assignments =
      plan.kind === "pin"
        ? [
            ...(plan.orderKey === undefined ? [] : [{ id: activeKey, orderKey: plan.orderKey }]),
            ...plan.extraAssignments,
          ]
        : plan.kind === "reorder-pinned" || plan.kind === "move-active"
          ? plan.assignments
          : [];
    if (
      !startSidebarPlaceDrop({
        plan,
        unqueue,
        settling: settlingThreadKeysRef.current.has(activeKey),
        // A drop rewrites the dragged row and every row it renumbers, so all of
        // them must be writable before any of them changes.
        checkOperate: () =>
          checkThreadOperations(
            [activeKey, ...assignments.map(({ id }) => id)].flatMap((key) => {
              const thread = threadByKey.get(key);
              return thread ? [thread] : [];
            }),
          ),
        removeFromQueue: () => queue.remove(activeKey),
        reportRefusal: (reason) =>
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Can't place thread here`,
              description: reason,
            }),
          ),
      }) ||
      // Unreachable once started; narrows `plan`.
      plan.kind === "none" ||
      plan.kind === "refuse"
    )
      return;
    // A renumbered row that vanished meanwhile is skipped, not a failure.
    const reorder =
      (command: typeof reorderActiveThread | typeof reorderPinnedThread, title: string) =>
      async (threadKey: string, orderKey: string) => {
        const thread = threadByKey.get(threadKey);
        return thread === undefined
          ? true
          : run(command(scopeThreadRef(thread.environmentId, thread.id), orderKey), title);
      };
    const commands: SidebarDropCommands = {
      settle: async () => {
        settlingThreadKeysRef.current.add(activeKey);
        const navigateAfterSettle = planForwardNavigation(activeKey);
        if (navigateAfterSettle) departRouteThread(activeKey);
        const settled = await run(settleThread(threadRef), gt`Failed to settle thread`).finally(
          () => settlingThreadKeysRef.current.delete(activeKey),
        );
        if (
          settled &&
          shouldNavigateAfterThreadPark({
            threadKey: activeKey,
            currentThreadKey: readRouteThreadKey(router),
            action: "settle",
            now: new Date().toISOString(),
            thread: readThreadShell(threadRef),
          })
        )
          navigateAfterSettle?.();
        else stayOnRouteThread(activeKey);
        return settled;
      },
      clearSection: () =>
        run(setThreadSidebarSection(threadRef, null), gt`Failed to move thread to Active`),
      // The drag expresses unpin intent; button/menu confirmation is unchanged.
      unpin: () => run(unpinThread(threadRef), gt`Failed to unpin thread`),
      unsettle: () => run(unsettleThread(threadRef), gt`Failed to un-settle thread`),
      unsnooze: () => run(unsnoozeThread(threadRef), gt`Failed to wake thread`),
      pin: (orderKey) =>
        run(
          pinThread(threadRef, orderKey === undefined ? {} : { orderKey }),
          gt`Failed to pin thread`,
        ),
      reorderActive: reorder(reorderActiveThread, gt`Failed to reorder active threads`),
      reorderPinned: reorder(reorderPinnedThread, gt`Failed to reorder pinned threads`),
      joinSection: (sectionId) =>
        moveThreadToSidebarSection(
          threadRef,
          sectionId,
          sidebarSections?.find((section) => section.id === sectionId)?.name ?? sectionId,
        ),
      joined: () => {
        if (unqueue === "on-join") useThreadQueueStore.getState().remove(activeKey);
      },
    };
    // A queued member that only unparks never leaves its section, so nothing is held.
    if (plan.kind === "unpark") {
      void runSidebarDropCommands(plan, commands);
      return;
    }
    const drop = sidebarOptimisticDrop({
      key: activeKey,
      sourceSection: activeSection,
      section: target.section,
      plan,
      assignments,
      occurredAt: new Date().toISOString(),
      pinnedKeysById,
      // Stored keys, not sort keys: an unpinned row gaining its implied key is not a foreign write.
      activeKeysById: new Map(
        [...threadByKey].map(([key, thread]) => [key, thread.activeOrderKey ?? null] as const),
      ),
    });
    void holdSidebarDrop(holdOptimisticDrop, drop, plan, commands, unqueue);
  };

  const handleMultiSelectContextMenu = useStableCallback(
    async (position: { x: number; y: number }, source: ContextMenuSource) => {
      const api = readLocalApi();
      if (!api) return;
      const selectedThreadKeys = [...useThreadSelectionStore.getState().selectedThreadKeys];
      const threadKeys = selectedThreadKeys.filter((threadKey) =>
        threadByKeyRef.current.has(threadKey),
      );
      if (threadKeys.length === 0) return;
      const count = threadKeys.length;
      const selectionNow = new Date();
      const selectedThreads = threadKeys.flatMap((threadKey) => {
        const thread = threadByKeyRef.current.get(threadKey);
        return thread ? [thread] : [];
      });
      const settlingThreads = selectedThreads.filter(
        (thread) => thread.settledOverride !== "settled",
      );
      const canSnoozeSelection = selectedThreads.every(
        (thread) =>
          serverConfigs.has(thread.environmentId) &&
          canSnooze(thread, { now: selectionNow.toISOString() }),
      );
      const titleRegenerationThreads = selectedThreads.filter((thread) =>
        serverConfigs.has(thread.environmentId),
      );
      const regeneratableTitleThreads = titleRegenerationThreads.filter(
        (thread) => thread.titleRegeneration == null,
      );
      const titleRegenerationMenuItem = buildBulkTitleRegenerationContextMenuItem({
        supportedCount: titleRegenerationThreads.length,
        actionableCount: regeneratableTitleThreads.length,
      });
      const pinnedSelectedThreads = selectedThreads.filter(
        (thread) => serverConfigs.has(thread.environmentId) && thread.pinnedAt != null,
      );
      const unpinMenuItem = buildBulkUnpinContextMenuItem({
        pinnedCount: pinnedSelectedThreads.length,
      });
      // Same rule as the single-thread menu: only a settled, completed run can be marked unread.
      const markUnreadThreads = selectedThreads.filter(
        (thread) =>
          canMarkLatestRunUnread(thread.latestRun) && threadRuntimeCanArchive(thread.runtime),
      );
      // Presets sync across environments, so the first selected thread's stand for all.
      const menuOpenedAt = new Date();
      const snoozePresets = resolveSnoozePresets(
        menuOpenedAt,
        timestampFormat,
        selectedThreads[0]!.environmentId,
      );
      const clicked = await settlePromise(() =>
        api.contextMenu.show(
          [
            ...(unpinMenuItem
              ? [{ ...unpinMenuItem, disabled: !canOperateThreads(pinnedSelectedThreads) }]
              : []),
            {
              id: "settle",
              label: gt`Settle (${{ count: settlingThreads.length }})`,
              disabled: settlingThreads.length === 0 || !canOperateThreads(settlingThreads, true),
            },
            ...(canSnoozeSelection
              ? [
                  {
                    id: "snooze",
                    label: gt`Snooze (${{ count }})`,
                    disabled: !canOperateThreads(selectedThreads, true),
                    children: [
                      ...snoozePresets.map((preset) => ({
                        id: `snooze:${preset.id}`,
                        label: preset.label,
                        detail: preset.whenLabel,
                        disabled: !canOperateThreads(selectedThreads, true),
                      })),
                      {
                        id: "snooze:custom",
                        label: gt`Custom…`,
                        separatorBefore: snoozePresets.length > 0,
                        disabled: !canOperateThreads(selectedThreads, true),
                      },
                    ],
                  },
                ]
              : []),
            ...(titleRegenerationMenuItem
              ? [
                  {
                    ...titleRegenerationMenuItem,
                    disabled:
                      titleRegenerationMenuItem.disabled ||
                      !canOperateThreads(regeneratableTitleThreads),
                  },
                ]
              : []),
            ...(markUnreadThreads.length > 0
              ? [
                  {
                    id: "mark-unread" as const,
                    label: gt`Mark unread (${{ count: markUnreadThreads.length }})`,
                  },
                ]
              : []),
            {
              id: "delete",
              label: gt`Delete (${{ count }})`,
              destructive: true,
              disabled: !canOperateThreads(selectedThreads),
            },
          ],
          position,
          source,
        ),
      );
      if (clicked._tag === "Failure" || clicked.value === null) return;
      const actionTargets =
        clicked.value === "unpin"
          ? pinnedSelectedThreads
          : clicked.value === "regenerate-title"
            ? regeneratableTitleThreads
            : clicked.value === "settle"
              ? settlingThreads.flatMap((thread) => {
                  const current = threadByKeyRef.current.get(
                    scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
                  );
                  return current && current.settledOverride !== "settled" ? [current] : [];
                })
              : selectedThreads;
      if (clicked.value === "settle" && actionTargets.length === 0) return;
      if (
        clicked.value !== "mark-unread" &&
        !checkThreadOperations(actionTargets, isThreadTriageAction(clicked.value))
      )
        return;
      if (clicked.value?.startsWith("snooze:")) {
        const preset =
          clicked.value === "snooze:custom"
            ? await requestCustomSnooze()
            : pickSnoozePreset(
                snoozePresets,
                clicked.value.slice("snooze:".length),
                timestampFormat,
                selectedThreads[0]!.environmentId,
              );
        if (preset) {
          const coSnoozingKeys = new Set(threadKeys);
          clearSelection();
          const outcomes = await Promise.all(
            selectedThreads.map(async (thread) => {
              const threadRef = scopeThreadRef(thread.environmentId, thread.id);
              const outcome = await performSnooze(threadRef, preset, { coSnoozingKeys });
              return { outcome, threadRef };
            }),
          );
          const snoozedThreadRefs = outcomes.flatMap(({ outcome, threadRef }) =>
            outcome.status === "success" ? [threadRef] : [],
          );
          const failures = outcomes.flatMap(({ outcome }) =>
            outcome.status === "failure" ? [outcome.error] : [],
          );

          if (failures.length > 0) {
            const firstError = failures[0];
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title:
                  snoozedThreadRefs.length > 0
                    ? gt`${plural(
                        { count: failures.length },
                        {
                          one: part`Failed to snooze ${{ count: failures.length }} thread`,
                          other: part`Failed to snooze ${{ count: failures.length }} threads`,
                        },
                      )}`
                    : gt`Failed to snooze threads`,
                description: thrownErrorMessage(firstError, m) ?? gt`An error occurred.`,
              }),
            );
          }
        }
        return;
      }
      if (clicked.value === "unpin") {
        for (const thread of pinnedSelectedThreads) {
          attemptUnpin(scopeThreadRef(thread.environmentId, thread.id));
        }
        clearSelection();
        return;
      }
      if (clicked.value === "regenerate-title") {
        clearSelection();
        const toast = titleRegenerationToast(
          await Promise.all(
            regeneratableTitleThreads.map((thread) =>
              regenerateThreadTitle({
                environmentId: thread.environmentId,
                input: { threadId: thread.id },
              }),
            ),
          ),
        );
        if (toast) toastManager.add(toast);
        return;
      }
      if (clicked.value === "settle") {
        settleThreads(
          actionTargets.map((thread) =>
            scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
          ),
        );
        clearSelection();
        return;
      }
      if (clicked.value === "mark-unread") {
        for (const thread of markUnreadThreads) {
          markThreadUnread(scopeThreadRef(thread.environmentId, thread.id));
        }
        clearSelection();
        return;
      }
      if (clicked.value !== "delete") return;
      if (confirmThreadDelete) {
        const confirmed = await settlePromise(() =>
          api.dialogs.confirm(
            [
              gt`${plural(
                { count },
                {
                  one: part`Delete ${{ count }} thread?`,
                  other: part`Delete ${{ count }} threads?`,
                },
              )}`,
              gt`This permanently clears conversation history for these threads.`,
            ].join("\n"),
            { variant: "destructive" },
          ),
        );
        if (confirmed._tag === "Failure" || !confirmed.value) return;
      }
      if (
        !checkThreadOperations(
          threadKeys.flatMap((threadKey) => {
            const thread = threadByKeyRef.current.get(threadKey);
            return thread ? [thread] : [];
          }),
        )
      )
        return;
      const { deletedThreadKeys, firstFailure } = await deleteSelectedThreadEntries({
        entries: threadKeys.map((threadKey) => ({ threadKey })),
        delete: async ({ threadKey }, deletedThreadKeys) => {
          const thread = threadByKeyRef.current.get(threadKey);
          if (!thread) return null;
          return deleteThread(scopeThreadRef(thread.environmentId, thread.id), {
            deletedThreadKeys,
          });
        },
      });
      if (firstFailure !== null) {
        const firstError = squashAtomCommandFailure(firstFailure);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to delete threads`,
            description: thrownErrorMessage(firstError, m) ?? gt`An error occurred.`,
          }),
        );
      }
      removeFromSelection(
        getThreadKeysToDeselectAfterDelete(selectedThreadKeys, deletedThreadKeys, (threadKey) => {
          const threadRef = parseScopedThreadKey(threadKey);
          return threadRef !== null && readThreadShell(threadRef) !== null;
        }),
      );
    },
  );

  const handleDraftContextMenu = useStableCallback(
    (draftId: DraftId, position: { x: number; y: number }, source: ContextMenuSource) => {
      void (async () => {
        const api = readLocalApi();
        const session = useComposerDraftStore.getState().getDraftSession(draftId);
        if (!api || !session || session.promotedTo) return;
        const projectGroup = projectGroupsRef.current.find((group) =>
          group.memberProjectRefs.some(
            (ref) =>
              ref.environmentId === session.environmentId && ref.projectId === session.projectId,
          ),
        );
        const workspacePath =
          session.worktreePath ??
          projectByKey.get(`${session.environmentId}:${session.projectId}`)?.workspaceRoot;
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            buildDraftActionMenuItems({
              isQueued: queuedDraftIds.has(draftId),
              queueWritable: !useThreadQueueStore.getState().readOnly,
              hasPath: Boolean(workspacePath),
              hasBranch: Boolean(session.branch),
              hasProject: projectGroup != null,
            }),
            position,
            source,
          ),
        );
        if (clicked._tag === "Failure") return;
        switch (clicked.value) {
          case "queue":
          case "unqueue":
            toggleDraftQueue(draftId, session);
            return;
          case "project-settings":
            if (projectGroup)
              openProjectSettings(projectGroup, {
                environmentId: session.environmentId,
                projectId: session.projectId,
              });
            return;
          case "copy-path":
            if (workspacePath) copyPathToClipboard(workspacePath, { path: workspacePath });
            return;
          case "copy-branch":
            if (session.branch) copyBranchToClipboard(session.branch, { branch: session.branch });
            return;
          case "discard": {
            // The menu may outlive draft promotion; discarding then would strand the send.
            const current = useComposerDraftStore.getState().getDraftSession(draftId);
            if (current && !current.promotedTo) discardComposerDraft(draftId);
            return;
          }
        }
      })();
    },
  );

  const sectionCommands = useSidebarSectionCommands();
  const handleCustomSectionContextMenu = useStableCallback(
    (section: SidebarSectionView, position: { x: number; y: number }) => {
      void (async () => {
        const api = readLocalApi();
        if (!api) return;
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            [
              { id: "rename" as const, label: gt`Rename section`, icon: "pencil" },
              {
                id: "delete" as const,
                label: gt`Delete section`,
                icon: "trash",
                destructive: true,
              },
            ],
            position,
          ),
        );
        if (clicked._tag === "Failure" || clicked.value === null) return;
        await (clicked.value === "rename"
          ? sectionCommands.rename(section)
          : sectionCommands.remove(section));
      })();
    },
  );
  const handleThreadContextMenu = useStableCallback(
    (
      threadRef: ScopedThreadRef,
      position: { x: number; y: number },
      source: ContextMenuSource,
      fromSearch = false,
    ) => {
      void (async () => {
        const api = readLocalApi();
        if (!api) return;
        const threadKey = scopedThreadKey(threadRef);
        const selectionState = useThreadSelectionStore.getState();
        // Search results are not selectable rows, so they always act on their own thread.
        if (
          !fromSearch &&
          selectionState.hasSelection() &&
          selectionState.selectedThreadKeys.has(threadKey)
        ) {
          await handleMultiSelectContextMenu(position, source);
          return;
        }
        // Search results also reach threads in collapsed shelves, which are not rendered rows.
        const thread =
          threadByKeyRef.current.get(threadKey) ??
          searchableThreads.find((candidate) => threadShellKey(candidate) === threadKey);
        if (!thread) return;
        const threadWorkspacePath =
          thread.worktreePath ??
          projectByKey.get(`${thread.environmentId}:${thread.projectId}`)?.workspaceRoot ??
          null;
        const configLoaded = serverConfigs.has(thread.environmentId);
        const supportsAutoSettleOptOut =
          serverConfigs.get(thread.environmentId)?.environment.capabilities
            .threadAutoSettleOptOut === true;
        const isRegeneratingTitle = thread.titleRegeneration != null;
        const isSettled = settledThreadKeysRef.current.has(threadKey);
        const isSnoozed = snoozedThreadKeysRef.current.has(threadKey);
        const isPinned = thread.pinnedAt != null;
        const snoozePresets = resolveSnoozePresets(
          new Date(),
          timestampFormat,
          thread.environmentId,
        );
        const sidebarSectionsState = sidebarSectionMoveState({
          sections: sidebarSections,
          thread,
          supportsSections:
            serverConfigs.get(thread.environmentId)?.environment.capabilities
              .threadSidebarSections === true,
        });
        const threadProjectGroup =
          projectGroupsRef.current.find((project) =>
            project.memberProjectRefs.some(
              (projectRef) =>
                projectRef.environmentId === thread.environmentId &&
                projectRef.projectId === thread.projectId,
            ),
          ) ?? null;
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            buildThreadActionMenuItems({
              canOperate: readEnvironmentScope(
                threadRef.environmentId,
                AuthOrchestrationOperateScope,
              ),
              canTriage: threadTriagePermitted(threadRef.environmentId),
              branch: thread.branch ?? null,
              // An archived project is not a filter choice.
              projectFilter:
                threadProjectGroup && !threadProjectGroup.archived
                  ? {
                      label: threadProjectGroup.displayName,
                      isActive: projectScopeKeys.includes(threadProjectGroup.projectKey),
                    }
                  : null,
              isPinned,
              isSettled,
              autoSettleEnabled: thread.autoSettleDisabledAt == null,
              isSnoozed,
              ...readThreadQueueMenuState(thread),
              sidebarSections: sidebarSectionsState,
              canSnoozeNow: canSnooze(thread, { now: new Date().toISOString() }),
              isRegeneratingTitle,
              isRunning: !threadRuntimeCanArchive(thread.runtime),
              hasCompletedRun: canMarkLatestRunUnread(thread.latestRun),
              canShareWithGuest: appAtomRegistry.get(
                canShareWithGuestAtom(threadRef.environmentId),
              ),
              canMoveWorkspace:
                thread.lineage.relationshipToParent !== "subagent" &&
                threadCanStartHandoff(thread.handoff) &&
                readCanMoveThreadWorkspace(threadRef.environmentId),
              canContinueElsewhere:
                threadCanStartHandoff(thread.handoff) &&
                readCanMoveThreads(threadRef.environmentId),
              canTurnIntoProject: canTurnThreadIntoProject(threadRef),
              canRename: !fromSearch,
              supports: {
                settlement: configLoaded,
                autoSettleOptOut: supportsAutoSettleOptOut,
                snooze: configLoaded,
                pinning: configLoaded,
                titleRegeneration: configLoaded,
              },
              snoozePresets,
            }),
            position,
            source,
          ),
        );
        if (clicked._tag === "Failure" || clicked.value === null) return;
        if (
          threadActionRequiresOperate(clicked.value) &&
          !checkThreadOperations([thread], isThreadTriageAction(clicked.value))
        )
          return;
        if (clicked.value?.startsWith("snooze:")) {
          const preset =
            clicked.value === "snooze:custom"
              ? await requestCustomSnooze()
              : pickSnoozePreset(
                  snoozePresets,
                  clicked.value.slice("snooze:".length),
                  timestampFormat,
                  thread.environmentId,
                );
          if (preset) attemptSnooze(threadRef, preset);
          return;
        }
        const moveTarget = resolveSidebarSectionMoveAction(clicked.value, sidebarSections);
        if (moveTarget !== null) {
          await moveThreadToSidebarSection(threadRef, moveTarget.sectionId, moveTarget.sectionName);
          return;
        }
        switch (clicked.value) {
          case "filter-by-project":
            if (threadProjectGroup) {
              setProjectScopeKeys(
                projectScopeKeys.includes(threadProjectGroup.projectKey)
                  ? []
                  : [threadProjectGroup.projectKey],
              );
            }
            return;
          case "project-settings":
            if (threadProjectGroup)
              openProjectSettings(threadProjectGroup, {
                environmentId: threadRef.environmentId,
                projectId: thread.projectId,
              });
            return;
          case "new-thread-on-branch": {
            if (isMobile) setOpenMobile(false);
            const result = await settlePromise(() =>
              handleNewThread(scopeProjectRef(thread.environmentId, thread.projectId), {
                branch: thread.branch,
                worktreePath: thread.worktreePath,
                envMode: thread.worktreePath ? "worktree" : "local",
                startFromOrigin: false,
              }),
            );
            if (result._tag === "Failure") {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt`Could not create thread`,
                  description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
                }),
              );
            }
            return;
          }
          case "settle":
            attemptSettle(threadRef);
            return;
          case "unsettle":
            attemptUnsettle(threadRef);
            return;
          case "unsnooze":
            attemptUnsnooze(threadRef);
            return;
          case "pin":
            attemptPin(threadRef);
            return;
          case "queue":
          case "unqueue":
            await runThreadQueueMenuAction(clicked.value, thread, async () =>
              attemptUnsnooze(threadRef),
            );
            return;
          case "unpin":
            attemptUnpin(threadRef);
            return;
          case "turn-into-project": {
            const result = await turnThreadIntoProject(threadRef);
            if (result._tag === "Success") {
              toastManager.add({
                type: "success",
                title: gt`Project created`,
                description: thread.title,
              });
            } else if (!isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt`Could not turn thread into a project`,
                  description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
                }),
              );
            }
            return;
          }
          case "auto-settle:enabled":
          case "auto-settle:disabled": {
            const result = await setThreadAutoSettle(
              threadRef,
              clicked.value === "auto-settle:enabled",
            );
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt`Failed to update auto-settle`,
                  description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
                }),
              );
            }
            return;
          }
          case "rename":
            startThreadRename(threadRef, thread.title);
            return;
          case "share-guest":
            openGuestShareDialog(threadRef);
            return;
          case "move-workspace":
            openThreadWorkspaceDialog(threadRef, "project");
            return;
          case "continue-elsewhere":
            openThreadHandoffDialog(threadRef);
            return;
          case "regenerate-title": {
            if (isRegeneratingTitle) return;
            const toast = titleRegenerationToast([
              await regenerateThreadTitle({
                environmentId: threadRef.environmentId,
                input: { threadId: threadRef.threadId },
              }),
            ]);
            if (toast) toastManager.add(toast);
            return;
          }
          case "mark-unread":
            markThreadUnread(threadRef);
            return;
          case "copy-path":
            if (!threadWorkspacePath) {
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt`Path unavailable`,
                  description: gt`This thread does not have a workspace path to copy.`,
                }),
              );
              return;
            }
            copyPathToClipboard(threadWorkspacePath, { path: threadWorkspacePath });
            return;
          case "copy-branch":
            if (thread.branch) {
              copyBranchToClipboard(thread.branch, { branch: thread.branch });
            }
            return;
          case "copy-thread":
            void copyThreadReference(
              threadChipCopyTarget(threadRef, thread.title, configuredHostedAppUrl(), m),
            );
            return;
          case "copy-thread-id":
            copyThreadIdToClipboard(thread.id, { threadId: thread.id });
            return;
          case "archive": {
            if (confirmThreadArchive) {
              const confirmed = await settlePromise(() =>
                api.dialogs.confirm(gt`Archive thread "${{ title: thread.title }}"?`),
              );
              if (confirmed._tag === "Failure" || !confirmed.value) return;
            }
            let didArchive = false;
            const result = await archiveThread(threadRef, {
              onArchived: () => {
                didArchive = true;
              },
            });
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: didArchive
                    ? gt`Thread archived, but navigation failed`
                    : gt`Failed to archive thread`,
                  description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
                }),
              );
              return;
            }
            return;
          }
          case "delete": {
            if (confirmThreadDelete) {
              const confirmed = await settlePromise(() =>
                api.dialogs.confirm(
                  [
                    gt`Delete thread "${{ title: thread.title }}"?`,
                    gt`This permanently clears conversation history for this thread.`,
                  ].join("\n"),
                  { variant: "destructive" },
                ),
              );
              if (confirmed._tag === "Failure" || !confirmed.value) return;
            }
            const result = await deleteThread(threadRef);
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt`Failed to delete thread`,
                  description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
                }),
              );
              return;
            }
            return;
          }
          default:
            return;
        }
      })();
    },
  );
  const handleSearchResultContextMenu = useStableCallback(
    (threadRef: ScopedThreadRef, position: { x: number; y: number }, source: ContextMenuSource) =>
      handleThreadContextMenu(threadRef, position, source, true),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to window keydown for thread navigation shortcuts using the current thread list
  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent, capture: boolean) => {
      if (event.defaultPrevented || event.repeat || isCommandPaletteOpen() || isModelPickerOpen()) {
        return;
      }
      if (isInsideKeybindingCapture(event.target)) return;
      const command = resolveShortcutCommand(event, keybindings, {
        platform: navigator.platform,
        context: threadShortcutContext(routeThreadRef),
      });
      const navigateToRowKey = (targetRowKey: string | null) => {
        if (!targetRowKey) return false;
        const targetDraftId = draftIdByRowKey.get(targetRowKey);
        const targetThread = threadByKey.get(targetRowKey);
        if (targetDraftId === undefined && !targetThread) return false;
        event.preventDefault();
        event.stopPropagation();
        if (targetDraftId !== undefined) navigateToDraft(targetDraftId);
        else if (targetThread)
          navigateToThread(scopeThreadRef(targetThread.environmentId, targetThread.id));
        return true;
      };
      // Traversal runs before a focused editor can consume the key. Jumps wait for the
      // bubble phase, because focused widgets (the SSH host suggestions) claim them.
      const traversalDirection = capture ? threadTraversalDirectionFromCommand(command) : null;
      const jumpIndex = capture ? null : threadJumpIndexFromCommand(command ?? "");
      if (traversalDirection === null && jumpIndex === null) return;
      if (blockConfirmationShortcut(event)) return;
      if (traversalDirection !== null) {
        navigateToRowKey(
          resolveAdjacentThreadId({
            threadIds: orderedRowKeys,
            currentThreadId: routeRowKey,
            direction: traversalDirection,
          }),
        );
        return;
      }
      if (jumpIndex === null) return;
      navigateToRowKey(orderedRowKeys[jumpIndex] ?? null);
    };
    const onCaptureKeyDown = (event: KeyboardEvent) => onWindowKeyDown(event, true);
    const onBubbleKeyDown = (event: KeyboardEvent) => onWindowKeyDown(event, false);
    window.addEventListener("keydown", onCaptureKeyDown, true);
    window.addEventListener("keydown", onBubbleKeyDown);
    return () => {
      window.removeEventListener("keydown", onCaptureKeyDown, true);
      window.removeEventListener("keydown", onBubbleKeyDown);
    };
  }, [
    draftIdByRowKey,
    keybindings,
    navigateToDraft,
    navigateToThread,
    orderedRowKeys,
    routeRowKey,
    routeThreadRef,
    threadByKey,
  ]);

  const showJumpHints = useThreadJumpHintsVisible(keybindings, routeThreadRef);
  const draftJumpLabelById = showJumpHints
    ? new Map(
        listedDraftIds.flatMap((id) => {
          const label = jumpLabelByKey.get(`draft:${id}`);
          return label ? [[id, label] as const] : [];
        }),
      )
    : null;

  const handleNewThreadClick = (event?: ReactMouseEvent) => {
    const scopedProjectRef = resolveScopedNewThreadProjectRef({
      shiftKey: event?.shiftKey ?? false,
      // The folder sidebar's header button always opens the picker.
      scopedProjectGroups: boringSidebarEnabled ? [] : scopedProjectGroups,
      viewed: newThreadContext.activeThread ?? newThreadContext.activeDraftThread,
    });
    if (scopedProjectRef) {
      if (isMobile) setOpenMobile(false);
      void handleNewThread(scopedProjectRef);
      return;
    }
    if (
      shouldCreateNewThreadInCurrentProject(
        event?.shiftKey ?? false,
        scopeGroups.length,
        projectGroups.length,
      )
    ) {
      if (isMobile) setOpenMobile(false);
      // With no current or open project, such as when every project is archived, pick one.
      void startNewThreadFromContext({
        activeDraftThread: newThreadContext.activeDraftThread,
        activeThread: newThreadContext.activeThread ?? undefined,
        defaultProjectRef: newThreadContext.defaultProjectRef,
        handleNewThread,
      }).then((started) => {
        if (!started) openCommandPalette({ open: "new-thread-in" });
      });
      return;
    }
    if (isMobile) setOpenMobile(false);
    openCommandPalette({ open: "new-thread-in" });
  };

  const newThreadShortcutLabel =
    shortcutLabelForCommand(keybindings, "chat.new") ??
    (shouldCreateNewThreadInCurrentProject(false, scopeGroups.length, projectGroups.length)
      ? shortcutLabelForCommand(keybindings, "chat.newLocal")
      : undefined);
  const newThreadInProjectShortcutLabel = shortcutLabelForCommand(keybindings, "chat.newLocal");
  // The sidebar list's children and the drag overlay, built together in plain render code. The
  // overlay renders as the list's SIBLING - see the comment at the <ul>. It is position:fixed, so
  // where it mounts costs nothing visually, but mounting it inside role="list" adds a phantom
  // item for the length of a drag.
  const sidebarList = isSearchingThreads
    ? null
    : (() => {
        const overlayVerb =
          dragState === null
            ? null
            : resolveSidebarDropVerb(
                dragState.activeSection,
                dragTargetSection,
                dragState.fromQueue,
                isContextDrag ? null : dragState.overZone,
              );
        // The badge names the section the drop lands in (its target), not the one
        // under the pointer.
        const overlaySectionName =
          overlayVerb !== "move"
            ? null
            : dragTargetSection !== null && isCustomSidebarSection(dragTargetSection)
              ? (sidebarSections?.find(
                  (section) => customSidebarSection(section.id) === dragTargetSection,
                )?.name ?? null)
              : gt({ context: "sidebar section" })`Active`;
        const snoozeOver = !isContextDrag && dragState?.overZone === "snooze";
        const threadRowVariant = (section: SidebarSection): "card" | "slim" =>
          section === "active" ||
          section === "pinned" ||
          section === "working" ||
          isCustomSidebarSection(section)
            ? "card"
            : "slim";
        // One prop set for every copy of a row: the sortable main-list row, a
        // Queue row (which brings its own sortable bag) and the drag overlay copy.
        const threadRowProps = (
          thread: EnvironmentThreadShell,
          section: SidebarSection,
          isOverlayCopy?: boolean,
          queueNote?: string | null,
          // The tree row of the project folder this row sits in.
          folderRow?: string,
        ): Omit<SidebarThreadRowProps, "sortable"> => {
          const threadKey = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
          return {
            isOverlayCopy,
            thread,
            variant: folderRow
              ? folderRowsMultiline
                ? "folder-multiline"
                : "folder"
              : threadRowVariant(section),
            layout: rowLayout,
            navigationParent:
              folderRow ??
              (section === "working" || section === "snoozed" || section === "settled"
                ? `shelf:${section}`
                : undefined),
            queueNote,
            variantAction:
              section === "snoozed" ? "unsnooze" : section === "settled" ? "unsettle" : "settle",
            // Upstream's gate: every server that answers has these thread actions.
            settlementSupported: serverConfigs.has(thread.environmentId),
            snoozeSupported: serverConfigs.has(thread.environmentId),
            pinningSupported: serverConfigs.has(thread.environmentId),
            isPinned: thread.pinnedAt != null,
            multiplePullRequestsSupported: serverConfigs.has(thread.environmentId),
            dropVerb: dragState?.activeKey === threadKey ? overlayVerb : null,
            dropSectionName: dragState?.activeKey === threadKey ? overlaySectionName : null,
            dragOverPinned: dragState?.activeKey === threadKey && dragTargetSection === "pinned",
            sweepAction: actionSweep?.keys.has(threadKey) ? actionSweep.action : null,
            snoozeWakeLabelText:
              section === "snoozed" && thread.snoozedUntil != null
                ? snoozeWakeLabel(thread.snoozedUntil, { now: new Date().toISOString() }, messages)
                : null,
            wokeAt: threadWokeAt(thread, { now: snoozeNow }),
            isActive: routeRowThreadKey === threadKey,
            // The carried copy is not the row in the list, so it never scrolls the list.
            revealRef:
              routeRowThreadKey === threadKey && isOverlayCopy !== true
                ? revealActiveRow
                : undefined,
            isRouteThread: routeThreadKey === threadKey,
            readOpensPullRequestsInRightPanel,
            jumpLabel: showJumpHints ? (jumpLabelByKey.get(threadKey) ?? null) : null,
            environmentLabel: environmentLabelById.get(thread.environmentId) ?? null,
            environmentMachine: environmentMachineById.get(thread.environmentId) ?? "server",
            project: projectByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null,
            projectDisplayName:
              projectDisplayNameByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null,
            providerEntryByInstanceId:
              providerEntriesByEnvironment.get(thread.environmentId) ?? EMPTY_PROVIDER_ENTRIES,
            timestampFormat,
            onThreadClick: handleThreadClickStable,
            onThreadActivate: navigateToThread,
            onStartRename: startThreadRename,
            onRenameTitleChange: setRenamingTitle,
            onCommitRename: commitThreadRename,
            onCancelRename: cancelThreadRename,
            isRenaming: renamingThreadKey === threadKey,
            renamingTitle: renamingThreadKey === threadKey ? renamingTitle : "",
            onContextMenu: handleThreadContextMenu,
            onSettle: attemptSettleStable,
            onActionSweepStart: startActionSweep,
            onUnsettle: attemptUnsettle,
            onSnooze: attemptSnooze,
            onUnsnooze: attemptUnsnooze,
            onUnpin: attemptUnpin,
            onAcknowledgeWoke: acknowledgeWoke,
            onFileDropThreads: handleThreadFileDrop,
          };
        };
        // A Queue row or the overlay copy: the caller owns the sortable bag.
        const renderThreadRowInner = (
          thread: EnvironmentThreadShell,
          section: SidebarSection,
          sortable?: SortableThreadRowBag,
          isOverlayCopy?: boolean,
          queueNote?: string | null,
        ) => {
          const rowProps = threadRowProps(thread, section, isOverlayCopy, queueNote);
          return (
            <SidebarThreadRow
              // Keyed by variant so a card/slim switch remounts the row.
              key={`${scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))}:${rowProps.variant}`}
              {...rowProps}
              sortable={sortable}
            />
          );
        };
        const renderThreadRow = (
          thread: EnvironmentThreadShell,
          section: SidebarSection,
          folderRow?: string,
        ) => {
          const threadKey = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
          return (
            <SortableThreadRow
              key={threadKey}
              sortableId={threadKey}
              contextDrag={isContextDrag}
              sortableDisabled={
                renamingThreadKey === threadKey ||
                !draggableThreadKeys.has(threadKey) ||
                optimisticDrop !== null
              }
              {...threadRowProps(thread, section, undefined, undefined, folderRow)}
            />
          );
        };
        const from = isContextDrag ? null : (dragState?.activeSection ?? null);
        // The row the overlay copy draws, resolved from the drag's own key so a
        // queued row and a main-list row are handled the same way.
        const overlayThread = dragState === null ? undefined : threadByKey.get(dragState.activeKey);
        const overlayRow =
          overlayThread === undefined
            ? null
            : {
                thread: overlayThread,
                section:
                  dragState?.fromQueue === true
                    ? ("active" as SidebarSection)
                    : (dragState?.activeSection ?? ("active" as SidebarSection)),
              };
        const overlayQueuedEntry =
          dragState?.fromQueue === true
            ? queueEntries.find((entry) => threadQueueEntryKey(entry) === dragState.activeKey)
            : undefined;
        const overlayQueueNote =
          overlayQueuedEntry === undefined ? null : queuedOnAnotherDevice(overlayQueuedEntry);
        // A queued row with no thread behind it (a draft, or another device's entry)
        // needs its own overlay copy or the user would drag nothing at all.
        const overlayEntry =
          overlayRow !== null || dragState?.queuedDraft !== true ? undefined : overlayQueuedEntry;
        const overlayDraftId =
          overlayEntry?.draftId != null && overlayEntry.ownerId === queueDeviceId()
            ? overlayEntry.draftId
            : null;
        const overlayForeign =
          overlayEntry !== undefined && overlayDraftId === null && queueMode !== "local"
            ? overlayEntry
            : null;
        // A main-list drag: the Queue collapses to its docked header.
        const queueDropShown = from !== null && dragState?.fromQueue !== true;
        // A Queue row leaves no section behind, so emptiness hints ignore it.
        const leavingSection = dragState?.fromQueue ? null : from;
        const items: ReactNode[] = [
          <SidebarDraftBlock
            key="draft-sessions"
            draftIds={draftIds}
            routeDraftComposer={routeDraftComposer}
            terminalLabels={draftTerminalLabels}
            jumpLabelByDraftId={draftJumpLabelById}
            projectByKey={projectByKey}
            projectDisplayNameByKey={projectDisplayNameByKey}
            routeDraftId={routeDraftIdForRows}
            layout={rowLayout}
            onNavigateToDraft={navigateToDraft}
            onToggleDraftQueue={toggleDraftQueue}
            onDraftContextMenu={handleDraftContextMenu}
          />,
        ];
        // Queue sits between Active and the shelves below it.
        let queueRendered = false;
        const pushQueue = () => {
          if (queueRendered) return;
          queueRendered = true;
          items.push(
            <SidebarQueueBlock
              key="queue"
              entries={sidebarQueueBlockEntries(queuePlacement, shownQueueEntries)}
              isEntryActive={isQueueEntryActive}
              routeKey={routeThreadKey}
              routeDraftId={routeDraftIdForRows}
              expanded={queueExpanded}
              onToggleExpanded={toggleQueueExpanded}
              dragging={queueDropShown}
              collapse={queuePlacement.collapse}
              heldDrop={optimisticDrop}
              renderEntry={(
                entry: ThreadQueueEntry,
                bag: QueueRowSortableBag,
                note: string | null,
              ) => {
                const thread = threadByKey.get(threadQueueEntryKey(entry));
                if (thread !== undefined) {
                  return renderThreadRowInner(thread, "active", bag, undefined, note);
                }
                if (entry.draftId !== null && entry.ownerId === queueDeviceId()) {
                  return (
                    <QueuedDraftRow
                      draftId={entry.draftId}
                      layout={rowLayout}
                      projectByKey={projectByKey}
                      projectDisplayNameByKey={projectDisplayNameByKey}
                      isActive={entry.draftId === routeDraftIdForRows}
                      onNavigate={navigateToDraft}
                      onToggleQueue={toggleDraftQueue}
                      onContextMenu={handleDraftContextMenu}
                      sortable={bag}
                    />
                  );
                }
                // Local mode has no other device; a missing thread there is pruned.
                return queueMode === "local" ? null : (
                  <ForeignQueueRow entry={entry} sortable={bag} />
                );
              }}
            />,
          );
        };
        for (const item of sidebarListItems) {
          if (item.kind === "thread") {
            // Folders draw active rows in their own place below.
            if (projectFolders !== null && item.section === "active") continue;
            items.push(renderThreadRow(threadByKey.get(item.key)!, item.section));
            continue;
          }
          // An empty Queue docks with the shelves: inline above the custom sections its
          // drop zone would push them down at pickup. Placed after every row
          // (`belowShelves`), no marker renders it: the trailing call does.
          if (
            !queuePlacement.belowShelves &&
            ((item.marker === "custom-header" && !queuePlacement.docksWithShelves) ||
              item.marker === "working-header" ||
              item.marker === "snoozed-header" ||
              item.marker === "snoozed-placeholder" ||
              item.marker === "settled-header")
          ) {
            pushQueue();
          }
          if (projectFolders !== null && item.marker === "active-placeholder") {
            for (const folder of projectFolders) {
              const folderRow = sidebarFolderRowId(folder.group.projectKey);
              const showMore = !folder.collapsed && folder.hiddenThreads.length > 0;
              items.push(
                <SidebarProjectFolderHeader
                  key={`project-folder:${folder.group.projectKey}`}
                  group={folder.group}
                  collapsed={folder.collapsed}
                  hiddenThreads={folder.hiddenThreads}
                  onToggle={toggleProjectFolder}
                  onNewThread={startThreadInProjectFolder}
                  onContextMenu={handleProjectFolderContextMenu}
                />,
              );
              for (const thread of folder.threads) {
                items.push(renderThreadRow(thread, "active", folderRow));
              }
              if (showMore || folder.canShowLess) {
                items.push(
                  <li key={`project-folder-more:${folder.group.projectKey}`} className="list-none">
                    <button
                      type="button"
                      data-sidebar-row={`${folderRow}:more`}
                      data-sidebar-parent={folderRow}
                      onClick={() => toggleProjectFolderShowAll(folder.group.projectKey)}
                      className={REVEAL_ROW_CLASS_NAME}
                    >
                      <ChevronDownIcon
                        aria-hidden
                        className={cn("size-4 shrink-0", !showMore && "rotate-180")}
                      />
                      {showMore
                        ? gt`${plural(
                            { count: folder.hiddenThreads.length },
                            {
                              one: part`Show ${{ count: folder.hiddenThreads.length }} more`,
                              other: part`Show ${{ count: folder.hiddenThreads.length }} more`,
                            },
                          )}`
                        : gt`Show less`}
                    </button>
                  </li>,
                );
              }
            }
            continue;
          }
          switch (item.marker) {
            case "pinned-header":
              items.push(
                <SidebarDragBoundary
                  key="pinned-header"
                  marker="pinned-header"
                  label={gt({ context: "sidebar section" })`Pinned`}
                  visible={from !== null && !dragState?.fromQueue}
                  isDropTarget={dragTargetSection === "pinned"}
                />,
              );
              break;
            case "pinned-divider":
              items.push(
                <SidebarDragBoundary
                  key="pinned-divider"
                  marker="pinned-divider"
                  label={gt({ context: "sidebar section" })`Active`}
                  visible={from !== null && !dragState?.fromQueue}
                  isDropTarget={dragTargetSection === "active"}
                />,
              );
              break;
            case "active-placeholder":
              items.push(
                <SidebarSectionPlaceholder
                  key="active-placeholder"
                  marker="active-placeholder"
                  label={gt({ context: "sidebar section" })`Active`}
                  showHint={
                    from !== null &&
                    (activeThreads.length === 0 ||
                      (leavingSection === "active" &&
                        activeThreads.length === 1 &&
                        dragTargetSection !== null &&
                        dragTargetSection !== "active"))
                  }
                  isDropTarget={dragTargetSection === "active"}
                />,
              );
              break;
            case "custom-header": {
              const block = visibleCustomThreads.find(
                (candidate) => candidate.section.id === item.sectionId,
              );
              if (block === undefined) break;
              const expanded = !collapsedCustomSectionIds.includes(item.sectionId);
              items.push(
                <SidebarCustomSectionHeader
                  key={customSectionHeaderId(item.sectionId)}
                  sectionId={item.sectionId}
                  name={block.section.name}
                  count={sectionCounts.custom.get(item.sectionId) ?? "0/0"}
                  dragging={from !== null}
                  isDropTarget={dragTargetSection === customSidebarSection(item.sectionId)}
                  toggle={{
                    expanded,
                    onToggle: () => toggleCustomSection(item.sectionId),
                  }}
                  onContextMenu={
                    sectionCommands.canEdit
                      ? (position) => handleCustomSectionContextMenu(block.section, position)
                      : undefined
                  }
                />,
              );
              break;
            }
            case "working-header":
              items.push(
                <SidebarSectionHeader
                  key="working-shelf-header"
                  marker="working-header"
                  className="mt-auto"
                  label={gt({ context: "sidebar section" })`Working`}
                  count={sectionCounts.working}
                  toggle={{
                    expanded: workingShelfExpanded,
                    onToggle: toggleWorkingShelf,
                  }}
                />,
              );
              break;
            case "snoozed-header":
              items.push(
                <SidebarSectionHeader
                  key="snoozed-shelf-header"
                  marker="snoozed-header"
                  className={cn(workingThreads.length === 0 && "mt-auto")}
                  isDropTarget={snoozeOver}
                  label={gt({ context: "sidebar section" })`Snoozed`}
                  count={sectionCounts.snoozed}
                  toggle={{
                    expanded: snoozedShelfExpanded,
                    onToggle: toggleSnoozedShelf,
                  }}
                />,
              );
              break;
            case "snoozed-placeholder":
              items.push(
                <SidebarSnoozedPlaceholder
                  key="snoozed-placeholder"
                  firstShelf={workingThreads.length === 0}
                  // One decision for the paint, the zone and the preview.
                  showHint={from !== null && snoozeHint !== "closed"}
                  atEnd={snoozeHint === "at-end"}
                  isDropTarget={snoozeOver}
                />,
              );
              break;
            case "settled-header":
              items.push(
                <SidebarSectionHeader
                  key="settled-shelf-header"
                  marker="settled-header"
                  label={gt({ context: "sidebar section" })`Settled`}
                  count={sectionCounts.settled}
                  dragging={from !== null}
                  isDropTarget={dragTargetSection === "settled"}
                  toggle={{
                    expanded: settledShelfExpanded,
                    onToggle: toggleSettledShelf,
                  }}
                />,
              );
              break;
            case "settled-placeholder":
              items.push(
                <SidebarSectionPlaceholder
                  key="settled-placeholder"
                  marker="settled-placeholder"
                  label={gt({ context: "sidebar section" })`Settled`}
                  showHint={
                    from !== null &&
                    (renderedSettledThreads.length === 0 ||
                      (leavingSection === "settled" &&
                        renderedSettledThreads.length === 1 &&
                        dragTargetSection !== null &&
                        dragTargetSection !== "settled"))
                  }
                  isDropTarget={dragTargetSection === "settled"}
                />,
              );
              break;
          }
        }
        pushQueue();
        // The dragged row travels as an overlay copy (the only path carrying pointer and scroll
        // delta across SortableContexts), wrapped in a <ul> as a legal <li> parent. Built here, not
        // via renderThreadRowInner, a Queue render prop the React Compiler would treat as a ref
        // access when called in render; the key comes from the section for the same reason.
        const overlayRowNode =
          overlayRow === null ? null : (
            <SidebarThreadRow
              // Keyed by variant like every other copy of a row, so a card/slim switch remounts it.
              key={`${scopedThreadKey(scopeThreadRef(overlayRow.thread.environmentId, overlayRow.thread.id))}:${threadRowVariant(overlayRow.section)}`}
              {...threadRowProps(overlayRow.thread, overlayRow.section, true, overlayQueueNote)}
              sortable={overlaySortableBag}
            />
          );
        const dragOverlayNode = (
          <DragOverlay dropAnimation={null}>
            {overlayRow === null && overlayDraftId === null && overlayForeign === null ? null : (
              <ul className="list-none" data-testid="sidebar-drag-overlay" aria-hidden inert>
                {overlayRow !== null ? (
                  overlayRowNode
                ) : overlayForeign !== null ? (
                  <ForeignQueueRow
                    entry={overlayForeign}
                    sortable={overlaySortableBag}
                    isOverlayCopy
                  />
                ) : (
                  <QueuedDraftRow
                    draftId={overlayDraftId!}
                    layout={rowLayout}
                    projectByKey={projectByKey}
                    projectDisplayNameByKey={projectDisplayNameByKey}
                    isActive={overlayDraftId === routeDraftIdForRows}
                    onNavigate={navigateToDraft}
                    onToggleQueue={toggleDraftQueue}
                    onContextMenu={handleDraftContextMenu}
                    sortable={overlaySortableBag}
                    isOverlayCopy
                  />
                )}
              </ul>
            )}
          </DragOverlay>
        );
        return { items, dragOverlayNode };
      })();
  return (
    <SidebarFolderDrop>
      <SidebarChromeHeader isElectron={isElectron} />
      <SidebarContent
        ref={sidebarContentRef}
        className="min-h-full"
        fixedHeader={
          <SidebarGroup className="z-[1]">
            <SidebarThreadHeader
              hasProjects={projectGroups.length > 0}
              projectScope={
                <Combobox
                  items={projectScopeItems}
                  filteredItems={filteredProjectScopeItems}
                  autoHighlight
                  itemToStringLabel={(item) => item.label}
                  isItemEqualToValue={(a, b) => a.value === b.value}
                  open={projectScopeMenuState.open}
                  onOpenChange={(open, eventDetails) => {
                    if (eventDetails.isCanceled) return;
                    if (open) suppressNextScopeChangeRef.current = false;
                    dispatchProjectScopeMenu({ type: "open-changed", open });
                  }}
                  onItemHighlighted={(item) => {
                    highlightedProjectScopeKeyRef.current = item?.value ?? null;
                  }}
                  value={selectedProjectScopeItem}
                  onValueChange={(item, eventDetails) => {
                    if (suppressNextScopeChangeRef.current) {
                      suppressNextScopeChangeRef.current = false;
                      return;
                    }
                    if (!item) return;
                    if (item.value === ADD_PROJECT_SCOPE_ITEM_VALUE) {
                      dispatchProjectScopeMenu({ type: "open-changed", open: false });
                      openAddProjectCommandPalette();
                    } else if (item.value === "all") {
                      setProjectScopeKeys([]);
                    } else if (
                      eventDetails.event instanceof MouseEvent &&
                      eventDetails.event.shiftKey
                    ) {
                      // Canceling skips Base UI's commit, which would freeze the search query, and its close.
                      eventDetails.cancel();
                      toggleProjectScopeKey(item.value);
                    } else {
                      setProjectScopeKeys([item.value]);
                    }
                  }}
                >
                  <ComboboxTrigger
                    render={
                      <SidebarHeaderIconButton
                        label={
                          scopedProjectGroups.length > 0
                            ? gt`Projects: ${{
                                projects: scopedProjectGroups
                                  .map((project) => project.displayName)
                                  .join(", "),
                              }}`
                            : gt`Projects`
                        }
                      />
                    }
                  >
                    {scopedProjectGroups.length > 1 ? (
                      <span className="flex shrink-0">
                        {scopedProjectGroups.slice(0, 2).map((project, index) => (
                          <span
                            key={project.projectKey}
                            className={
                              index === 0
                                ? "flex"
                                : "-ml-1 flex rounded-[25%] bg-sidebar ring-2 ring-sidebar"
                            }
                          >
                            <ProjectFavicon
                              project={project}
                              fallbackProjects={groupIconFallbacks(project.memberProjects, project)}
                              className="size-3.5"
                            />
                          </span>
                        ))}
                      </span>
                    ) : scopedProjectGroups[0] ? (
                      <span className="flex shrink-0">
                        <ProjectFavicon
                          project={scopedProjectGroups[0]}
                          fallbackProjects={groupIconFallbacks(
                            scopedProjectGroups[0].memberProjects,
                            scopedProjectGroups[0],
                          )}
                          className="size-4"
                        />
                      </span>
                    ) : (
                      <FolderIcon className="size-4" />
                    )}
                  </ComboboxTrigger>
                  {/* Refocusing the trigger after a pointer close shows its focus ring and opens its tooltip. */}
                  <ComboboxPopup
                    align="start"
                    collisionAvoidance={{ side: "flip", align: "shift" }}
                    className="w-[min(18rem,var(--available-width))] overflow-hidden"
                    finalFocus={(closeType) => closeType === "keyboard"}
                    render={<TooltipScrollDismissArea holdPositionOnExit />}
                  >
                    <ComboboxSearchInput
                      aria-label={gt`Search projects`}
                      placeholder={gt`Search projects...`}
                      value={projectScopeMenuState.query}
                      onKeyDown={(event) => {
                        if (
                          event.defaultPrevented ||
                          event.nativeEvent.isComposing ||
                          event.keyCode === 229
                        ) {
                          return;
                        }
                        const scopeKey = highlightedProjectScopeKeyRef.current;
                        const project = scopeKey ? projectGroupByScopeKey.get(scopeKey) : null;
                        // The thread pin shortcut pins the highlighted project here.
                        if (
                          project &&
                          canPinProject(project) &&
                          isProjectPinShortcut(event, keybindings)
                        ) {
                          event.preventDefault();
                          event.stopPropagation();
                          toggleProjectGroupPin(project);
                          return;
                        }
                        if (event.ctrlKey || event.altKey || event.metaKey) return;
                        if (event.shiftKey && event.key === "Enter") {
                          if (!project) return;
                          event.preventDefault();
                          toggleProjectScopeKey(project.projectKey);
                          return;
                        }
                        if (
                          event.key !== "ContextMenu" &&
                          !(event.shiftKey && event.key === "F10")
                        ) {
                          return;
                        }
                        if (project) handleProjectSettings(event, project);
                      }}
                      onChange={(event) =>
                        dispatchProjectScopeMenu({
                          type: "query-changed",
                          query: event.target.value,
                        })
                      }
                    />
                    <ComboboxEmpty>
                      <T>No matching projects.</T>
                    </ComboboxEmpty>
                    <ComboboxList aria-multiselectable>
                      {(item: (typeof projectScopeItems)[number]) => {
                        if (item.value === ADD_PROJECT_SCOPE_ITEM_VALUE) {
                          return (
                            <ComboboxItem key={item.value} hideIndicator value={item}>
                              <FolderPlusIcon className="size-4 shrink-0" />
                              <span className="min-w-0 truncate text-sm">{item.label}</span>
                              {/* Keeps "Add project" as tall as the project rows. */}
                              <span className="ml-auto size-7 shrink-0 sm:size-6" />
                            </ComboboxItem>
                          );
                        }
                        const project = projectGroupByScopeKey.get(item.value) ?? null;
                        const isSelected = project
                          ? projectScopeKeys.includes(item.value)
                          : projectScopeKeys.length === 0;
                        return (
                          <ComboboxItem
                            key={item.value}
                            hideIndicator
                            value={item}
                            aria-selected={isSelected}
                            // The icon badge marks selection; Base UI's single value would shade one row.
                            data-selected={undefined}
                            onContextMenu={(event) => {
                              if (project) handleProjectSettings(event, project);
                            }}
                          >
                            <ProjectScopeRowIcon isSelected={isSelected}>
                              {project ? (
                                <ProjectFavicon
                                  project={project}
                                  fallbackProjects={groupIconFallbacks(
                                    project.memberProjects,
                                    project,
                                  )}
                                  className="size-4 shrink-0"
                                />
                              ) : (
                                <FolderIcon className="size-4 shrink-0" />
                              )}
                            </ProjectScopeRowIcon>
                            <span className="min-w-0 truncate text-sm">{item.label}</span>
                            {project && showProjectEnvironments ? (
                              <ProjectEnvironmentBadge
                                group={project}
                                primaryEnvironmentId={primaryEnvironmentId}
                                machineByEnvironmentId={environmentMachineById}
                              />
                            ) : null}
                            {project ? (
                              <ProjectRowActions
                                pin={
                                  canPinProject(project) ? (
                                    <ProjectPinButton
                                      name={project.displayName}
                                      pinned={project.pinned}
                                      shortcutLabel={shortcutLabelForCommand(
                                        keybindings,
                                        "thread.pin",
                                      )}
                                      onToggle={() => toggleProjectGroupPin(project)}
                                    />
                                  ) : null
                                }
                                settings={
                                  <Button
                                    size="icon-xs"
                                    variant="ghost-muted"
                                    tabIndex={-1}
                                    aria-hidden="true"
                                    title={gt`Project settings for ${{ project: project.displayName }}`}
                                    onPointerDown={(event) => event.stopPropagation()}
                                    onClick={(event) => {
                                      void handleProjectSettings(event, project);
                                    }}
                                  >
                                    <SettingsIcon className="size-3.5" />
                                  </Button>
                                }
                              />
                            ) : (
                              // Keeps "All projects" as tall as the project rows.
                              <span className="ml-auto size-7 shrink-0 sm:size-6" />
                            )}
                          </ComboboxItem>
                        );
                      }}
                    </ComboboxList>
                  </ComboboxPopup>
                </Combobox>
              }
              onNewThread={handleNewThreadClick}
              {...(sidebarSections !== null && sectionCommands.canEdit
                ? { onNewSection: () => void sectionCommands.create() }
                : {})}
              newThreadDisabled={projects.length === 0}
              newThreadShortcutLabel={newThreadShortcutLabel}
              newThreadInProjectShortcutLabel={newThreadInProjectShortcutLabel}
              showNewThreadInProjectHint={
                !shouldCreateNewThreadInCurrentProject(
                  false,
                  scopeGroups.length,
                  projectGroups.length,
                )
              }
              searchInputRef={threadSearchInputRef}
              searchQuery={threadSearchQuery}
              onSearchQueryChange={(value) => {
                setThreadSearchQuery(value);
                setSearchHighlightKey(null);
              }}
              onSearchKeyDown={handleThreadSearchKeyDown}
              isSearching={isSearchingThreads}
              searchResultCount={threadSearchResults.length}
              activeSearchResultIndex={activeSearchResultIndex}
              onClearSearch={clearThreadSearch}
            />
          </SidebarGroup>
        }
      >
        <SidebarGroup className="flex-1" role="presentation">
          {isSearchingThreads ? (
            threadSearchResults.length > 0 ? (
              <DndContext
                sensors={dndSensors}
                autoScroll={false}
                onDragStart={(event) => {
                  contextDragKeyRef.current = String(event.active.id);
                }}
              >
                <ul
                  ref={searchResultsListRef}
                  id="sidebar-thread-search-results"
                  role="listbox"
                  aria-label={gt`Thread search results`}
                  className="flex flex-col gap-px"
                >
                  {threadSearchResults.map((thread, index) => {
                    const threadKey = scopedThreadKey(
                      scopeThreadRef(thread.environmentId, thread.id),
                    );
                    return (
                      <SidebarSearchResultRow
                        isSettled={settledThreadKeys.has(threadKey)}
                        key={threadKey}
                        thread={thread}
                        project={
                          projectByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null
                        }
                        projectDisplayName={
                          projectDisplayNameByKey.get(
                            `${thread.environmentId}:${thread.projectId}`,
                          ) ?? null
                        }
                        environmentLabel={environmentLabelById.get(thread.environmentId) ?? null}
                        environmentMachine={
                          environmentMachineById.get(thread.environmentId) ?? "server"
                        }
                        providerEntryByInstanceId={
                          providerEntriesByEnvironment.get(thread.environmentId) ??
                          EMPTY_PROVIDER_ENTRIES
                        }
                        isHighlighted={activeSearchResultIndex === index}
                        isRouteActive={routeRowThreadKey === threadKey}
                        resultId={threadSearchResultId(index)}
                        searchMatch={
                          threadSearchMatchByKey.get(
                            threadSearchMatchKey({
                              environmentId: thread.environmentId,
                              threadId: thread.id,
                            }),
                          ) ?? null
                        }
                        searchQuery={threadSearchQuery}
                        searchMatchQuery={threadSearch.query}
                        onHighlight={() => setActiveSearchResultIndex(index)}
                        onSelect={() => selectThreadSearchResult(thread)}
                        onContextMenu={handleSearchResultContextMenu}
                        onFileDropThreads={handleThreadFileDrop}
                      />
                    );
                  })}
                </ul>
              </DndContext>
            ) : (
              <p
                role="status"
                className="px-2 py-6 text-center text-xs text-sidebar-muted-foreground"
              >
                {threadSearch.isPending
                  ? gt`Searching thread messages…`
                  : threadSearch.failed
                    ? gt`Couldn't search thread messages`
                    : gt`No threads found`}
              </p>
            )
          ) : null}
          {/* A scope can hide every active thread; say so even when its project still has settled ones. */}
          {!isSearchingThreads &&
          !hasProjectFolders &&
          visibleDraftSessionCount === 0 &&
          queueEntries.length === 0 &&
          countSidebarThreads({
            lists: [pinnedThreads, activeThreads, workingThreads, snoozedThreads],
            customThreads,
          }) === 0 &&
          (settledCount === 0 || scopedProjectGroups.length > 0) ? (
            <div className="flex flex-col items-center gap-2 px-2 py-6 text-center text-xs text-muted-foreground/60">
              {projects.length === 0 ? (
                <>
                  <span>
                    <T>No projects yet</T>
                  </span>
                  <button
                    type="button"
                    onClick={openAddProjectCommandPalette}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                  >
                    <PlusIcon className="-mx-0.5 size-3" />
                    <T>Add project</T>
                  </button>
                </>
              ) : scopedProjectGroups.length > 0 ? (
                <>
                  <span>
                    {settledCount > 0
                      ? scopedProjectGroups.length > 1
                        ? gt`No active threads in these projects`
                        : gt`No active threads in ${{ project: scopedProjectGroups[0]!.displayName }}`
                      : scopedProjectGroups.length > 1
                        ? gt`No threads in these projects yet`
                        : gt`No threads in ${{ project: scopedProjectGroups[0]!.displayName }} yet`}
                  </span>
                  <button
                    type="button"
                    onClick={() => setProjectScopeKeys([])}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                  >
                    <T>Show all projects</T>
                  </button>
                </>
              ) : (
                <T>No threads yet</T>
              )}
            </div>
          ) : null}
          {!isSearchingThreads ? (
            <DndContext
              sensors={dndSensors}
              autoScroll={isContextDrag ? false : SIDEBAR_AUTO_SCROLL}
              collisionDetection={dndCollisionDetection}
              modifiers={dndModifiers}
              onDragStart={handleThreadDragStart}
              onDragOver={handleThreadDragOver}
              onDragEnd={handleThreadDragEnd}
            >
              <SortableContext items={sortableIds} strategy={sidebarSortingStrategy}>
                {/* The drag overlay is position:fixed and must NOT live inside the list: as a
                    child of role="list" its wrapper is announced as an extra empty item for the
                    length of every drag. It is built with the list's children (`sidebarList`,
                    above the return) and rendered below as the list's sibling. */}
                <ul
                  ref={attachTreeRef}
                  // Presentation flattens VoiceOver's list interaction boundary while preserving descendant
                  // controls.
                  role="presentation"
                  className={cn(
                    "relative flex flex-col gap-px",
                    sidebarListItems.length > 0 && "flex-1",
                    actionSweep !== null && "**:pointer-events-none",
                    // Projected rows (two boundary labels, two hints) extend the scroll range; a range that
                    // shrinks as the target changes clamps scrollTop and flips the target under a still pointer.
                    dragState !== null &&
                      "after:pointer-events-none after:absolute after:inset-x-0 after:-bottom-30 after:h-px after:content-['']",
                  )}
                >
                  {sidebarList?.items}
                  {settledShelfExpanded && hiddenSettledCount > 0 ? (
                    <SidebarSettledShowMore
                      count={Math.min(hiddenSettledCount, SETTLED_TAIL_PAGE_COUNT)}
                      loading={olderSettledShelf.loading}
                      failed={olderSettledShelf.failed}
                      onClick={() => {
                        olderSettledShelf.retry();
                        // A failed page was already counted when it was first asked for.
                        if (!olderSettledShelf.failed) showMoreSettled();
                      }}
                    />
                  ) : null}
                </ul>
                {sidebarList?.dragOverlayNode}
              </SortableContext>
            </DndContext>
          ) : null}
        </SidebarGroup>
      </SidebarContent>
      <SidebarChromeFooter />
    </SidebarFolderDrop>
  );
}
