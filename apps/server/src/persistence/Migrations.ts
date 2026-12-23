import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Migrator from "effect/sql/Migrator";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";
import * as Option from "effect/Option";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Ref from "effect/Ref";
import * as DatabaseMigrationProgress from "./DatabaseMigrationProgress.ts";
import {
  DATABASE_MIGRATIONS_FINISHED_MESSAGE,
  DATABASE_MIGRATIONS_STARTED_MESSAGE,
  formatDatabaseMigrationProgress,
} from "@t3tools/shared/databaseMigrationLog";

export const migrationEntries = [
  [1, "OrchestrationEvents", () => import("./Migrations/001_OrchestrationEvents.ts")],
  [
    2,
    "OrchestrationCommandReceipts",
    () => import("./Migrations/002_OrchestrationCommandReceipts.ts"),
  ],
  [3, "CheckpointDiffBlobs", () => import("./Migrations/003_CheckpointDiffBlobs.ts")],
  [4, "ProviderSessionRuntime", () => import("./Migrations/004_ProviderSessionRuntime.ts")],
  [5, "Projections", () => import("./Migrations/005_Projections.ts")],
  [
    6,
    "ProjectionThreadSessionRuntimeModeColumns",
    () => import("./Migrations/006_ProjectionThreadSessionRuntimeModeColumns.ts"),
  ],
  [
    7,
    "ProjectionThreadMessageAttachments",
    () => import("./Migrations/007_ProjectionThreadMessageAttachments.ts"),
  ],
  [
    8,
    "ProjectionThreadActivitySequence",
    () => import("./Migrations/008_ProjectionThreadActivitySequence.ts"),
  ],
  [9, "ProviderSessionRuntimeMode", () => import("./Migrations/009_ProviderSessionRuntimeMode.ts")],
  [
    10,
    "ProjectionThreadsRuntimeMode",
    () => import("./Migrations/010_ProjectionThreadsRuntimeMode.ts"),
  ],
  [
    11,
    "OrchestrationThreadCreatedRuntimeMode",
    () => import("./Migrations/011_OrchestrationThreadCreatedRuntimeMode.ts"),
  ],
  [
    12,
    "ProjectionThreadsInteractionMode",
    () => import("./Migrations/012_ProjectionThreadsInteractionMode.ts"),
  ],
  [
    13,
    "ProjectionThreadProposedPlans",
    () => import("./Migrations/013_ProjectionThreadProposedPlans.ts"),
  ],
  [
    14,
    "ProjectionThreadProposedPlanImplementation",
    () => import("./Migrations/014_ProjectionThreadProposedPlanImplementation.ts"),
  ],
  [
    15,
    "ProjectionTurnsSourceProposedPlan",
    () => import("./Migrations/015_ProjectionTurnsSourceProposedPlan.ts"),
  ],
  [
    16,
    "CanonicalizeModelSelections",
    () => import("./Migrations/016_CanonicalizeModelSelections.ts"),
  ],
  [
    17,
    "ProjectionThreadsArchivedAt",
    () => import("./Migrations/017_ProjectionThreadsArchivedAt.ts"),
  ],
  [
    18,
    "ProjectionThreadsArchivedAtIndex",
    () => import("./Migrations/018_ProjectionThreadsArchivedAtIndex.ts"),
  ],
  [
    19,
    "ProjectionSnapshotLookupIndexes",
    () => import("./Migrations/019_ProjectionSnapshotLookupIndexes.ts"),
  ],
  [20, "AuthAccessManagement", () => import("./Migrations/020_AuthAccessManagement.ts")],
  [21, "AuthSessionClientMetadata", () => import("./Migrations/021_AuthSessionClientMetadata.ts")],
  [
    22,
    "AuthSessionLastConnectedAt",
    () => import("./Migrations/022_AuthSessionLastConnectedAt.ts"),
  ],
  [
    23,
    "ProjectionThreadShellSummary",
    () => import("./Migrations/023_ProjectionThreadShellSummary.ts"),
  ],
  [
    24,
    "BackfillProjectionThreadShellSummary",
    () => import("./Migrations/024_BackfillProjectionThreadShellSummary.ts"),
  ],
  [
    25,
    "CleanupInvalidProjectionPendingApprovals",
    () => import("./Migrations/025_CleanupInvalidProjectionPendingApprovals.ts"),
  ],
  [
    26,
    "CanonicalizeModelSelectionOptions",
    () => import("./Migrations/026_CanonicalizeModelSelectionOptions.ts"),
  ],
  [
    27,
    "ProviderSessionRuntimeInstanceId",
    () => import("./Migrations/027_ProviderSessionRuntimeInstanceId.ts"),
  ],
  [
    28,
    "ProjectionThreadSessionInstanceId",
    () => import("./Migrations/028_ProjectionThreadSessionInstanceId.ts"),
  ],
  [
    29,
    "ProjectionThreadDetailOrderingIndexes",
    () => import("./Migrations/029_ProjectionThreadDetailOrderingIndexes.ts"),
  ],
  [
    30,
    "ProjectionThreadShellArchiveIndexes",
    () => import("./Migrations/030_ProjectionThreadShellArchiveIndexes.ts"),
  ],
  [31, "AuthAuthorizationScopes", () => import("./Migrations/031_AuthAuthorizationScopes.ts")],
  [
    32,
    "AuthPairingProofKeyThumbprint",
    () => import("./Migrations/032_AuthPairingProofKeyThumbprint.ts"),
  ],
  [33, "PendingBackgroundTasks", () => import("./Migrations/033_PendingBackgroundTasks.ts")],
  // Web Push background notifications. First applied as fork id 34, re-ported as 37
  // when upstream took 33-36; real databases record both. CREATE TABLE IF NOT EXISTS
  // makes whichever runs second a no-op.
  [34, "PushSubscriptions", () => import("./Migrations/037_PushSubscriptions.ts")],
  // Fork migration 33 keeps its id. Id 34 is the fork's first PushSubscriptions migration,
  // still recorded on real databases, so it is registered with 37's idempotent body. Upstream's
  // 033/034 files take ids 35/36 so already-deployed ids are never renumbered.
  [35, "ProjectionThreadsSettled", () => import("./Migrations/033_ProjectionThreadsSettled.ts")],
  [36, "ProjectionThreadsSnoozed", () => import("./Migrations/034_ProjectionThreadsSnoozed.ts")],
  [37, "PushSubscriptions", () => import("./Migrations/037_PushSubscriptions.ts")],
  // Upstream's 035 arrives after the fork already deployed ids 35-37, so it takes the
  // next free id (38) rather than its filename number. Renumbering an applied id would
  // re-run or skip migrations on live fork DBs.
  [
    38,
    "ProjectionThreadTitleRegeneration",
    () => import("./Migrations/035_ProjectionThreadTitleRegeneration.ts"),
  ],
  // Adds projection_projects.members_json (workspace members), the next unused
  // migration id after 38. File is named 038 for the feature it introduces;
  // the id is 39 because 38 is already taken by the entry above.
  [39, "ProjectionProjectMembers", () => import("./Migrations/038_ProjectionProjectMembers.ts")],
  [
    40,
    "ProjectionCheckpointMemberStates",
    () => import("./Migrations/039_ProjectionCheckpointMemberStates.ts"),
  ],
  // Upstream's 036 (thread pinning) arrives after the fork already deployed ids
  // 33-40, so it takes the next free id (41) rather than its filename number.
  [41, "ProjectionThreadsPinned", () => import("./Migrations/036_ProjectionThreadsPinned.ts")],
  // Upstream's 037 (V1 turns keyset index backing windowed thread
  // pagination) arrives after the fork already deployed ids 33-41, so it takes
  // the next free id (42) rather than its filename number.
  [
    42,
    "ProjectionTurnsKeysetIndex",
    () => import("./Migrations/037_ProjectionTurnsKeysetIndex.ts"),
  ],
  // Upstream's 038 (manual pin ordering key) arrives after the fork already
  // deployed ids 33-42, so it takes the next free id (43) rather than its
  // filename number.
  [
    43,
    "ProjectionThreadsPinOrderKey",
    () => import("./Migrations/038_ProjectionThreadsPinOrderKey.ts"),
  ],
  // Upstream's 039 (projection_projects.default_thread_env_mode) takes the next free id (44).
  // Its filename collides with the fork's 039 (id 40); filenames may repeat, applied ids not.
  [
    44,
    "ProjectionProjectsDefaultThreadEnvMode",
    () => import("./Migrations/039_ProjectionProjectsDefaultThreadEnvMode.ts"),
  ],
  // Upstream's 040 (projection_projects.favicon_path) likewise takes the next free
  // id (45) rather than its filename number.
  [
    45,
    "ProjectionProjectFaviconPath",
    () => import("./Migrations/040_ProjectionProjectFaviconPath.ts"),
  ],
  // Fork migration. Its filename continues upstream's 0NN sequence, but the
  // applied id is the next free one (46) — filename numbers and applied ids
  // diverged long ago and must not be reconciled.
  [
    46,
    "ProjectionThreadsTitleRegenerationFailedAt",
    () => import("./Migrations/041_ProjectionThreadsTitleRegenerationFailedAt.ts"),
  ],
  [
    47,
    "DropUnusedCommandReceiptIndexes",
    () => import("./Migrations/042_DropUnusedCommandReceiptIndexes.ts"),
  ],
  // Upstream's 041 (auth_sessions client connection columns) takes the next free id (48). Its
  // filename collides with the fork's 041 (id 46); filenames may repeat, applied ids not.
  [
    48,
    "AuthSessionClientConnection",
    () => import("./Migrations/041_AuthSessionClientConnection.ts"),
  ],
  // Upstream's 042 (V1 threads.linked_pull_request_json) takes the next free id (49). Its
  // filename collides with the fork's 042 (id 47); filenames may repeat, applied ids not.
  [
    49,
    "ProjectionThreadLinkedPullRequest",
    () => import("./Migrations/042_ProjectionThreadLinkedPullRequest.ts"),
  ],
  // Upstream's 043 (V1 threads.unsettled_at) likewise takes the next
  // free id (50) rather than its filename number.
  [
    50,
    "ProjectionThreadsUnsettledAt",
    () => import("./Migrations/043_ProjectionThreadsUnsettledAt.ts"),
  ],
  // Crew orchestration was removed; 51 stays registered (ids are positional) and its tables are unused.
  [51, "CrewTasks", () => import("./Migrations/051_CrewTasks.ts")],
  // Upstream's 044 (clear automatic project model defaults) and 045
  // (projection_projects auto-pull columns) arrive after the fork already deployed
  // ids 33-51, so they take the next free ids (52, 53) rather than their filename
  // numbers. Filenames are free to repeat and to lag; applied ids are not.
  [
    52,
    "ClearAutomaticProjectModelDefaults",
    () => import("./Migrations/044_ClearAutomaticProjectModelDefaults.ts"),
  ],
  [
    53,
    "ProjectionProjectsAutoPull",
    () => import("./Migrations/045_ProjectionProjectsAutoPull.ts"),
  ],
  // Upstream's 046 (repair automatic settlement timestamps) and 047
  // (projection_projects.project_icon_json) arrive after the fork already deployed
  // ids 33-53, so they take the next free ids (54, 55) rather than their filename
  // numbers. Their tests are retargeted to those applied ids.
  [
    54,
    "RepairAutomaticSettlementTimestamps",
    () => import("./Migrations/046_RepairAutomaticSettlementTimestamps.ts"),
  ],
  [55, "ProjectionProjectIcon", () => import("./Migrations/047_ProjectionProjectIcon.ts")],
  // Upstream's 048 (V1 threads.branch_pull_request) arrives after the fork
  // already deployed ids 33-55, so it takes the next free id (56) rather than its
  // filename number. It backs `branchPullRequest`, which replaced the fork's
  // client-side pull-request derivation in the command palette.
  [
    56,
    "ProjectionThreadBranchPullRequest",
    () => import("./Migrations/048_ProjectionThreadBranchPullRequest.ts"),
  ],
  // Fork-authored. Applied id 57, filename 052: 52-56 were already taken by
  // upstream migrations that kept their own filename numbers, so the next free
  // filename and the next free id have diverged (registry section 1).
  [
    57,
    "ProjectionThreadActivityKindIndex",
    () => import("./Migrations/052_ProjectionThreadActivityKindIndex.ts"),
  ],
  // Upstream-authored. Applied id 58, filename 049: upstream numbered it 49, but ids 49-57
  // are already spent on live fork databases, so it takes the next free id and keeps its
  // own filename (registry section 1).
  [
    58,
    "ProjectionThreadsActiveOrderKey",
    () => import("./Migrations/049_ProjectionThreadsActiveOrderKey.ts"),
  ],
  // Upstream's 050 (V1 thread pull requests, multi-PR links) arrives after
  // the fork already deployed ids 33-58, so it takes the next free id (59) rather
  // than its filename number.
  [
    59,
    "ProjectionThreadPullRequests",
    () => import("./Migrations/050_ProjectionThreadPullRequests.ts"),
  ],
  // Upstream's 051 (V1 thread messages.context_json, composer context records)
  // arrives after the fork already deployed ids 33-59, so it takes the next free id (60)
  // rather than its filename number.
  [
    60,
    "ProjectionThreadMessageContext",
    () => import("./Migrations/051_ProjectionThreadMessageContext.ts"),
  ],
  // Upstream's 052 (V1 threads.title_state_json) takes the next free id (61). Its filename
  // collides with the fork's 052 (id 57); filenames may repeat, applied ids not.
  [
    61,
    "ProjectionThreadTitleState",
    () => import("./Migrations/052_ProjectionThreadTitleState.ts"),
  ],
  // Upstream's 053 (pull request files marked as viewed) arrives after the fork
  // already deployed ids 33-61, so it takes the next free id (62) rather than its filename
  // number.
  [62, "PullRequestFilesViewed", () => import("./Migrations/053_PullRequestFilesViewed.ts")],
  // Upstream's 054 (V1 threads.auto_settle_disabled_at) arrives after the
  // fork already deployed ids 33-62, so it takes the next free id (63) rather than its
  // filename number.
  [
    63,
    "ProjectionThreadsAutoSettleDisabledAt",
    () => import("./Migrations/054_ProjectionThreadsAutoSettleDisabledAt.ts"),
  ],
  // Upstream's 055/056 are ids 64/65 (registry section 1). Preserve this migration's schema;
  // future V2 schema changes need new migrations. Upstream's reconcileV2PreviewMigration is not
  // taken: no fork database ran a V2 preview, and its renumbering targets ids already spent.
  [64, "OrchestrationV2", () => import("./Migrations/055_OrchestrationV2.ts")],
  [
    65,
    "RemoveRedundantProjectionIndexes",
    () => import("./Migrations/056_RemoveRedundantProjectionIndexes.ts"),
  ],
  // Upstream's 057/058 (scheduled-task webhooks) arrive after the fork
  // already deployed ids 33-65, so they take the next free ids (66, 67) rather than their
  // filename numbers (registry section 1).
  [66, "ScheduledTaskWebhooks", () => import("./Migrations/057_ScheduledTaskWebhooks.ts")],
  [67, "WebhookRelayDeliveries", () => import("./Migrations/058_WebhookRelayDeliveries.ts")],
  // Upstream's 059/060 (MCP app model context, thread snapshot window indexes) arrive after
  // the fork already deployed ids 33-67, so they take the next free ids (68, 69) rather than
  // their filename numbers (registry section 1).
  [68, "McpAppModelContext", () => import("./Migrations/059_McpAppModelContext.ts")],
  [
    69,
    "ThreadSnapshotWindowIndexes",
    () => import("./Migrations/060_ThreadSnapshotWindowIndexes.ts"),
  ],
  // Upstream's 061 (pull request review guides) arrives after the fork already
  // deployed ids 33-69, so it takes the next free id (70) rather than its filename
  // number (registry section 1).
  [70, "PullRequestReviewGuides", () => import("./Migrations/061_PullRequestReviewGuides.ts")],
  // Upstream's 062 (thread failure lookup index) arrives after the fork already
  // deployed ids 33-70, so it takes the next free id (71) rather than its filename
  // number (registry section 1).
  [71, "ThreadFailureLookupIndex", () => import("./Migrations/062_ThreadFailureLookupIndex.ts")],
  // Upstream's 063/064 (drop unused V1 projections; canonicalize thread pull
  // request links) arrive after the fork already deployed ids 33-71, so they take
  // the next free ids (72, 73) rather than their filename numbers (registry section 1).
  [72, "DropUnusedV1Projections", () => import("./Migrations/063_DropUnusedV1Projections.ts")],
  [
    73,
    "CanonicalizeThreadPullRequestLinks",
    () => import("./Migrations/064_CanonicalizeThreadPullRequestLinks.ts"),
  ],
  // Upstream's 065-067 (Codex native turn index, client settlement timestamp repair, webhook
  // dedupe) arrive after the fork already deployed ids 33-73, so they take the next free ids
  // (74, 75, 76) rather than their filename numbers (registry section 1).
  [74, "CodexUsageNativeTurnIndex", () => import("./Migrations/065_CodexUsageNativeTurnIndex.ts")],
  [
    75,
    "RepairClientSettlementTimestamps",
    () => import("./Migrations/066_RepairClientSettlementTimestamps.ts"),
  ],
  [76, "WebhookDedupe", () => import("./Migrations/067_WebhookDedupe.ts")],
  // Upstream's 068 (shell stop request index) arrives after the fork already deployed ids
  // 33-76, so it takes the next free id (77) rather than its filename number (registry section 1).
  [77, "ShellStopRequestIndex", () => import("./Migrations/068_ShellStopRequestIndex.ts")],
  // Upstream's 069 (thread message search) arrives after the fork already deployed ids
  // 33-77, so it takes the next free id (78) rather than its filename number (registry section 1).
  [78, "ThreadMessageSearch", () => import("./Migrations/069_ThreadMessageSearch.ts")],
  // Upstream's 070-072 (environment links, link fence, waiting link request index) arrive after
  // the fork already deployed ids 33-78, so they take the next free ids (79, 80, 81) rather than
  // their filename numbers (registry section 1).
  [79, "PeerLinks", () => import("./Migrations/070_PeerLinks.ts")],
  [80, "PeerLinkFence", () => import("./Migrations/071_PeerLinkFence.ts")],
  [81, "WaitingLinkRequestIndex", () => import("./Migrations/072_WaitingLinkRequestIndex.ts")],
  // Upstream's 073-079 arrived after the fork deployed ids 33-81, so they take the next free
  // ids (82-88) rather than their filename numbers (registry section 1).
  [82, "ActiveTurnItemIndexes", () => import("./Migrations/073_ActiveTurnItemIndexes.ts")],
  [
    83,
    "ExcludeAttachmentPlaceholdersFromSearch",
    () => import("./Migrations/074_ExcludeAttachmentPlaceholdersFromSearch.ts"),
  ],
  [84, "SubagentDeliveryState", () => import("./Migrations/075_SubagentDeliveryState.ts")],
  [
    85,
    "ProjectionProjectsPinArchive",
    () => import("./Migrations/076_ProjectionProjectsPinArchive.ts"),
  ],
  [
    86,
    "RepairBooleanSettledOverride",
    () => import("./Migrations/077_RepairBooleanSettledOverride.ts"),
  ],
  [
    87,
    "DropOrchestrationEventCorrelationIndex",
    () => import("./Migrations/078_DropOrchestrationEventCorrelationIndex.ts"),
  ],
  [88, "DelegatedRecoveryIndexes", () => import("./Migrations/079_DelegatedRecoveryIndexes.ts")],
  // Upstream's 080 (scheduled task thread mode) arrives after the fork already deployed ids
  // 33-88, so it takes the next free id (89) rather than its filename number (registry section 1).
  [89, "ScheduledTaskThreadMode", () => import("./Migrations/080_ScheduledTaskThreadMode.ts")],
  // Re-registered for databases whose history an upstream build started, which skipped ids 34/37.
  [90, "PushSubscriptions", () => import("./Migrations/037_PushSubscriptions.ts")],
  // Upstream's 081 (projection message search text) arrives after the fork already deployed ids
  // 33-90, so it takes the next free id (91) rather than its filename number (registry section 1).
  [
    91,
    "ProjectionMessageSearchText",
    () => import("./Migrations/081_ProjectionMessageSearchText.ts"),
  ],
  // Upstream's 082-089 arrive after the fork already deployed ids 33-91, so they take the next
  // free ids (92-99), a flat +10, rather than their filename numbers (registry section 1).
  [92, "TurnItemConversationIndex", () => import("./Migrations/082_TurnItemConversationIndex.ts")],
  [93, "CommandReadIndexes", () => import("./Migrations/083_CommandReadIndexes.ts")],
  [94, "LastExecutedRunIndex", () => import("./Migrations/084_LastExecutedRunIndex.ts")],
  [95, "TurnItemCounts", () => import("./Migrations/085_TurnItemCounts.ts")],
  [96, "QueuedTurnInputIndex", () => import("./Migrations/086_QueuedTurnInputIndex.ts")],
  [
    97,
    "ProjectionProjectsCustomTitle",
    () => import("./Migrations/087_ProjectionProjectsCustomTitle.ts"),
  ],
  [98, "TurnItemTypeStatusIndex", () => import("./Migrations/088_TurnItemTypeStatusIndex.ts")],
  [99, "ShellThreadReadIndexes", () => import("./Migrations/089_ShellThreadReadIndexes.ts")],
  // Upstream's 090-098 arrive after the fork already deployed ids 33-99, so they take the next
  // free ids (100-108), a flat +10, rather than their filename numbers (registry section 1).
  [100, "AuthConnectDevices", () => import("./Migrations/090_AuthConnectDevices.ts")],
  [101, "AuthConnectDeniedRequests", () => import("./Migrations/091_AuthConnectDeniedRequests.ts")],
  [
    102,
    "QueuedTurnInputIndexJsonValid",
    () => import("./Migrations/092_QueuedTurnInputIndexJsonValid.ts"),
  ],
  [103, "ProviderTurnAttemptIndex", () => import("./Migrations/093_ProviderTurnAttemptIndex.ts")],
  [
    104,
    "TurnItemMessageOrdinalIndex",
    () => import("./Migrations/094_TurnItemMessageOrdinalIndex.ts"),
  ],
  [105, "TurnItemInlineWorkOutput", () => import("./Migrations/095_TurnItemInlineWorkOutput.ts")],
  [
    106,
    "RepairStaleTitleRegeneration",
    () => import("./Migrations/096_RepairStaleTitleRegeneration.ts"),
  ],
  [107, "IssueTrackerBindings", () => import("./Migrations/097_IssueTrackerBindings.ts")],
  [108, "ActiveShellIndexIndexes", () => import("./Migrations/098_ActiveShellIndexIndexes.ts")],
  // Upstream's 099-110 arrive after the fork already deployed ids 33-108, so they take the next
  // free ids (109-120), a flat +10, rather than their filename numbers (registry section 1).
  [109, "BackgroundRecoveryIndexes", () => import("./Migrations/099_BackgroundRecoveryIndexes.ts")],
  [110, "TurnStartReadIndexes", () => import("./Migrations/100_TurnStartReadIndexes.ts")],
  [111, "DelegatedTaskReadIndexes", () => import("./Migrations/101_DelegatedTaskReadIndexes.ts")],
  [112, "ThreadItemCounts", () => import("./Migrations/102_ThreadItemCounts.ts")],
  [
    113,
    "IssueTrackerAdditionalScopes",
    () => import("./Migrations/103_IssueTrackerAdditionalScopes.ts"),
  ],
  [
    114,
    "ProjectionProjectsTrackedFolders",
    () => import("./Migrations/104_ProjectionProjectsTrackedFolders.ts"),
  ],
  [115, "TaskFolders", () => import("./Migrations/105_TaskFolders.ts")],
  [116, "WorktreePathKeyIndex", () => import("./Migrations/106_WorktreePathKeyIndex.ts")],
  [117, "DeferredSlashCommandIndex", () => import("./Migrations/107_DeferredSlashCommandIndex.ts")],
  [118, "AgentFeedback", () => import("./Migrations/108_AgentFeedback.ts")],
  [119, "IssueTrackerAccounts", () => import("./Migrations/109_IssueTrackerAccounts.ts")],
  [120, "Workflows", () => import("./Migrations/110_Workflows.ts")],
  // Upstream's 111-119 take ids 121-129 (the same +10).
  [121, "SupersededRunAttemptIndex", () => import("./Migrations/111_SupersededRunAttemptIndex.ts")],
  [122, "LayoutCommandApprovals", () => import("./Migrations/112_LayoutCommandApprovals.ts")],
  [123, "WorkflowSkippedRuns", () => import("./Migrations/113_WorkflowSkippedRuns.ts")],
  [124, "WorkflowRunIndexes", () => import("./Migrations/114_WorkflowRunIndexes.ts")],
  [125, "WorkflowRunTags", () => import("./Migrations/115_WorkflowRunTags.ts")],
  [126, "ForkHistoryMembership", () => import("./Migrations/116_ForkHistoryMembership.ts")],
  [127, "WorkflowMailSender", () => import("./Migrations/117_WorkflowMailSender.ts")],
  [128, "WorkflowPools", () => import("./Migrations/118_WorkflowPools.ts")],
  [129, "WorkflowRunSubject", () => import("./Migrations/119_WorkflowRunSubject.ts")],
  // Upstream's 120-121 take ids 130-131 (the same +10).
  [
    130,
    "PeerLinkReachabilityErrors",
    () => import("./Migrations/120_PeerLinkReachabilityErrors.ts"),
  ],
  [131, "AgentFeedbackErrorCode", () => import("./Migrations/121_AgentFeedbackErrorCode.ts")],
  // Upstream's 122-127 take ids 132-137 (the same +10).
  [132, "WorkflowOpenedRunReceipts", () => import("./Migrations/122_WorkflowOpenedRunReceipts.ts")],
  [133, "WorkflowRunTagIndex", () => import("./Migrations/123_WorkflowRunTagIndex.ts")],
  [134, "PullRequestThreadIndex", () => import("./Migrations/124_PullRequestThreadIndex.ts")],
  [
    135,
    "WorkflowRunReferenceLookup",
    () => import("./Migrations/125_WorkflowRunReferenceLookup.ts"),
  ],
  [
    136,
    "ScheduledTaskPendingOutcome",
    () => import("./Migrations/126_ScheduledTaskPendingOutcome.ts"),
  ],
  [137, "ScheduledRunPromptIndex", () => import("./Migrations/127_ScheduledRunPromptIndex.ts")],
  // Since the 65th reconcile upstream's 128-133 are ids 138-143 (the same +10).
  [
    138,
    "RunRestartContinuationIndex",
    () => import("./Migrations/128_RunRestartContinuationIndex.ts"),
  ],
  [139, "PendingSettleScripts", () => import("./Migrations/129_PendingSettleScripts.ts")],
  [140, "CleanMessageSearchIndex", () => import("./Migrations/130_CleanMessageSearchIndex.ts")],
  [141, "WorkflowRunResultPreviews", () => import("./Migrations/131_WorkflowRunResultPreviews.ts")],
  [
    142,
    "DropCommandReceiptSequenceIndex",
    () => import("./Migrations/132_DropCommandReceiptSequenceIndex.ts"),
  ],
  [
    143,
    "StripStoredToolOutputImageBytes",
    () => import("./Migrations/133_StripStoredToolOutputImageBytes.ts"),
  ],
  // Since the 66th reconcile upstream's 134-149 are ids 144-159 (the same +10).
  [
    144,
    "RefreshLinkLabelSearchText",
    () => import("./Migrations/134_RefreshLinkLabelSearchText.ts"),
  ],
  [145, "ScheduledTaskGateScript", () => import("./Migrations/135_ScheduledTaskGateScript.ts")],
  [
    146,
    "DropUnusedNodeAndTurnItemIndexes",
    () => import("./Migrations/136_DropUnusedNodeAndTurnItemIndexes.ts"),
  ],
  [147, "EffectClaimIndex", () => import("./Migrations/137_EffectClaimIndex.ts")],
  [
    148,
    "ActiveShellIndexDelegatedFrom",
    () => import("./Migrations/138_ActiveShellIndexDelegatedFrom.ts"),
  ],
  [
    149,
    "TurnItemFoldPlanningIndexes",
    () => import("./Migrations/139_TurnItemFoldPlanningIndexes.ts"),
  ],
  [150, "LimitRecoveryWakeIndex", () => import("./Migrations/140_LimitRecoveryWakeIndex.ts")],
  [151, "PendingHandoffIndex", () => import("./Migrations/141_PendingHandoffIndex.ts")],
  [152, "ThreadWorktreeLookupIndex", () => import("./Migrations/142_ThreadWorktreeLookupIndex.ts")],
  [153, "IssueThreadIndex", () => import("./Migrations/143_IssueThreadIndex.ts")],
  [154, "ScheduledTaskSendMode", () => import("./Migrations/144_ScheduledTaskSendMode.ts")],
  [
    155,
    "SubagentResultTransferIndex",
    () => import("./Migrations/145_SubagentResultTransferIndex.ts"),
  ],
  [156, "EffectOutboxPruneIndex", () => import("./Migrations/146_EffectOutboxPruneIndex.ts")],
  [157, "WorkflowStepThreadIndex", () => import("./Migrations/147_WorkflowStepThreadIndex.ts")],
  [158, "HomeWidgets", () => import("./Migrations/148_HomeWidgets.ts")],
  [
    159,
    "HomeWidgetInlineWorkOutput",
    () => import("./Migrations/149_HomeWidgetInlineWorkOutput.ts"),
  ],
  // Since the 67th reconcile upstream's 150-180 are ids 160-190 (the same +10).
  [160, "ActiveThreadGroupIndex", () => import("./Migrations/150_ActiveThreadGroupIndex.ts")],
  [161, "WebhookTaskDueIndex", () => import("./Migrations/151_WebhookTaskDueIndex.ts")],
  [162, "GuestShareLookupIndex", () => import("./Migrations/152_GuestShareLookupIndex.ts")],
  [163, "RunUpdatedEventIndex", () => import("./Migrations/153_RunUpdatedEventIndex.ts")],
  [
    164,
    "WorkflowRunsByWorkflowIndex",
    () => import("./Migrations/154_WorkflowRunsByWorkflowIndex.ts"),
  ],
  [165, "WorkflowExpiryIndexes", () => import("./Migrations/155_WorkflowExpiryIndexes.ts")],
  [166, "WorkflowRunningStepIndex", () => import("./Migrations/156_WorkflowRunningStepIndex.ts")],
  [167, "FreshContextRunIndex", () => import("./Migrations/157_FreshContextRunIndex.ts")],
  [
    168,
    "WorkflowRunsParentWaitIndex",
    () => import("./Migrations/158_WorkflowRunsParentWaitIndex.ts"),
  ],
  [169, "LiveRunForkIndex", () => import("./Migrations/159_LiveRunForkIndex.ts")],
  [
    170,
    "ProjectSettledThreadsIndex",
    () => import("./Migrations/160_ProjectSettledThreadsIndex.ts"),
  ],
  [
    171,
    "TimelineHistoryReadIndexes",
    () => import("./Migrations/161_TimelineHistoryReadIndexes.ts"),
  ],
  [
    172,
    "LegacyCommandReceiptsIndex",
    () => import("./Migrations/162_LegacyCommandReceiptsIndex.ts"),
  ],
  [173, "ThreadMessageCjkSearch", () => import("./Migrations/163_ThreadMessageCjkSearch.ts")],
  [
    174,
    "ProviderThreadNativeIdIndex",
    () => import("./Migrations/164_ProviderThreadNativeIdIndex.ts"),
  ],
  [175, "ProviderTurnUsageIndex", () => import("./Migrations/165_ProviderTurnUsageIndex.ts")],
  [
    176,
    "PendingMergeBackTransferIndex",
    () => import("./Migrations/166_PendingMergeBackTransferIndex.ts"),
  ],
  [177, "RemoteDelegatedTaskIndex", () => import("./Migrations/167_RemoteDelegatedTaskIndex.ts")],
  [178, "TurnPlanningIndexes", () => import("./Migrations/168_TurnPlanningIndexes.ts")],
  [179, "LiveWindowReadIndexes", () => import("./Migrations/169_LiveWindowReadIndexes.ts")],
  [180, "TaskFolderBaseBranch", () => import("./Migrations/170_TaskFolderBaseBranch.ts")],
  [
    181,
    "DeletedThreadWorktreeIndex",
    () => import("./Migrations/171_DeletedThreadWorktreeIndex.ts"),
  ],
  [
    182,
    "PullRequestWatchCandidateIndex",
    () => import("./Migrations/172_PullRequestWatchCandidateIndex.ts"),
  ],
  [183, "RemoteResultIndex", () => import("./Migrations/173_RemoteResultIndex.ts")],
  [184, "DeletedThreadIndex", () => import("./Migrations/174_DeletedThreadIndex.ts")],
  [185, "RunProviderInstanceIndex", () => import("./Migrations/175_RunProviderInstanceIndex.ts")],
  [186, "WorkflowStepThreadIndexes", () => import("./Migrations/176_WorkflowStepThreadIndexes.ts")],
  [
    187,
    "ProviderAutoUpdateReleases",
    () => import("./Migrations/177_ProviderAutoUpdateReleases.ts"),
  ],
  [188, "ScheduledTaskCreatedFrom", () => import("./Migrations/178_ScheduledTaskCreatedFrom.ts")],
  [189, "ContextHandoffWindowIndex", () => import("./Migrations/179_ContextHandoffWindowIndex.ts")],
  [
    190,
    "ScopedMessageSearchThreadTriggers",
    () => import("./Migrations/180_ScopedMessageSearchThreadTriggers.ts"),
  ],
] as const;

export const migrationManifest = migrationEntries.map(([id, name]) => [id, name] as const);

// Startup screens warn before steps that scan or rewrite every turn item, event, or message.
// Fork ids (registry section 1), mapped from upstream's by migration file.
const LONG_MIGRATION_IDS: ReadonlySet<number> = new Set([
  69, 71, 73, 75, 77, 78, 81, 82, 91, 92, 95, 96, 98, 102, 104, 105, 109, 140, 143, 144, 149, 159,
  163, 171, 173, 175, 178,
]);

// The newest migration that can outlast the fixed 30-minute deadline of older service launchers on
// a large database. Under one, a remote update refuses a large database with it pending. Move this
// to a newer migration that rebuilds indexes over every turn item, event, or message.
export const LATEST_DEADLINE_BREAKING_MIGRATION_ID = 149;

// Node accounts for the process's cgroup limit. Leave room for the WAL and other allocations.
export const migrationPrefetchBytes = (availableBytes: number) => Math.floor(availableBytes * 0.75);

// SQLite skips overflow pages during index builds, defeating filesystem read-ahead.
// Closing another descriptor here would drop SQLite's POSIX locks. Only a child opens the file.
const migrationPrefetch = Effect.fn("migrationPrefetch")(
  function* () {
    const platform = yield* HostProcess.Platform;
    if (platform !== "darwin" && platform !== "linux") return;
    const spawner = yield* Effect.serviceOption(ChildProcessSpawner.ChildProcessSpawner);
    if (Option.isNone(spawner)) return;
    const sql = yield* SqlClient.SqlClient;
    const [db] = yield* sql<{ file: string; bytes: number }>`
      SELECT file, page_count * page_size AS bytes
      FROM pragma_database_list, pragma_page_count, pragma_page_size
      WHERE name = 'main'
    `;
    const MiB = 1024 * 1024;
    if (!db?.file || db.bytes < 128 * MiB) return;
    const readCommand = (skip: number, count: number) =>
      ChildProcess.make(
        "/bin/dd",
        [`if=${db.file}`, "of=/dev/null", `bs=${MiB}`, `skip=${skip}`, `count=${count}`],
        {
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
          ...(platform === "linux" ? { forceKillAfter: "2 seconds" } : {}),
        },
      );

    if (platform === "darwin") {
      const totalMemory = yield* HostProcess.TotalMemoryBytes;
      yield* spawner.value.spawn(readCommand(0, Math.floor(totalMemory() / 2 / MiB)));
      return;
    }

    const available = yield* HostProcess.AvailableMemoryBytes;
    const count = Math.min(
      Math.ceil(db.bytes / (4 * MiB)),
      Math.floor(migrationPrefetchBytes(available()) / (4 * MiB)),
    );
    if (count < 1) return;
    // exitCode scopes each child to its read so a failure stops the other readers before migrations run.
    const read = Effect.fn("Migrations.readRange")(function* (skip: number) {
      const code = yield* spawner.value.exitCode(readCommand(skip, count));
      if (code !== 0) return yield* Effect.fail(code);
    });
    return Effect.forEach([0, count, 2 * count, 3 * count], read, {
      concurrency: "unbounded",
      discard: true,
    }).pipe(Effect.ignore);
  },
  Effect.catch(() => Effect.undefined),
);

const makeMigrationLoader = (throughId?: number): Migrator.Loader<never> =>
  Effect.succeed(
    migrationEntries
      .filter(([id]) => throughId === undefined || id <= throughId)
      .map(([id, name, load]) => [id, name, Effect.promise(load)] as const),
  );

// V2's schema migrations start at 64 here (upstream's 55; registry section 1).
const FIRST_V2_MIGRATION_ID = 64;
const manifestNames = new Map<number, string>(migrationManifest);
export const BUILD_MIGRATION_HEAD = Math.max(...migrationManifest.map(([id]) => id));
type MigrationRow = { readonly id: number; readonly name: string };

// A track switch is safe only when this build knows the recorded V2 history. Older
// databases can have site-local migrations before V2, so those remain warnings.
export function checkMigrationHistory(
  recorded: ReadonlyArray<MigrationRow>,
  throughId = BUILD_MIGRATION_HEAD,
) {
  const unknown = recorded.findLast(
    ({ id }) => id >= FIRST_V2_MIGRATION_ID && !manifestNames.has(id),
  );
  if (unknown) {
    return {
      reason: `This T3 Code build does not support database migration ${unknown.id}_${unknown.name}. Its latest migration is ${BUILD_MIGRATION_HEAD}. Start the build that wrote the database or update to a release that includes this migration.`,
    };
  }

  // Upstream's V2-preview id reconciliation (reconcileV2PreviewMigration) is not taken: no fork
  // database ran the preview, and its target ids 53/54 are spent here (registry section 1).
  const history = recorded;
  const latest = history.at(-1)?.id ?? 0;
  const names = new Map(history.map(({ id, name }) => [id, name]));
  for (const [id, name] of migrationManifest) {
    if (id < FIRST_V2_MIGRATION_ID || id > latest || id > throughId) continue;
    const actual = names.get(id);
    if (actual !== name) {
      return {
        reason: `This database's migration history would skip ${id}_${name} (recorded: ${actual ?? "nothing"}). Start the build that wrote it, or report this migration history so an upgrade path can be added.`,
      };
    }
  }
  return { history, latest, preview: false };
}

export const checkMigrations = Effect.fn("checkMigrations")(function* (throughId?: number) {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  if (tables.length === 0) return { latest: 0, preview: false };
  const recorded = yield* sql<MigrationRow>`
    SELECT migration_id AS id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  const result = checkMigrationHistory(recorded, throughId);
  if (result.reason !== undefined) {
    return yield* new Migrator.MigrationError({ kind: "BadState", message: result.reason });
  }
  const divergent = result.history.flatMap(({ id, name }) => {
    const expected = manifestNames.get(id);
    return expected === name ? [] : [`${id}:${name} (this build: ${expected ?? "unknown"})`];
  });
  if (divergent.length > 0) {
    yield* Effect.logWarning(
      "Database migration history diverges from this build; recorded migration ids are skipped, not reconciled by name.",
    ).pipe(Effect.annotateLogs({ divergent }));
  }
  return { latest: result.latest, preview: result.preview };
});

export const isDatabaseBusy = (cause: unknown) =>
  SqlError.isSqlError(cause) && cause.reason._tag === "LockTimeoutError";

// Closing a writer can checkpoint a WAL left by a crashed server, even without a single write.
export const checkDatabaseFile = Effect.fn("checkDatabaseFile")(function* (
  filename: string,
  options?: {
    readonly writerWorker?: boolean;
    readonly sqliteClientLayer?: typeof NodeSqliteClient.layer;
  },
) {
  const clientLayer = options?.sqliteClientLayer ?? NodeSqliteClient.layer;
  yield* checkMigrations().pipe(
    Effect.provide(
      clientLayer({
        ...(options?.writerWorker === undefined ? {} : { writerWorker: options.writerWorker }),
        filename,
        readonly: true,
      }),
    ),
  );
});

const run = Migrator.make({});

export interface RunMigrationsOptions {
  readonly toMigrationInclusive?: number | undefined;
}

export const runMigrations = Effect.fn("runMigrations")(function* ({
  toMigrationInclusive,
}: RunMigrationsOptions = {}) {
  const progress = yield* Effect.serviceOption(DatabaseMigrationProgress.DatabaseMigrationProgress);
  const { latest: latestRecordedId, preview } = yield* checkMigrations(toMigrationInclusive);
  // The desktop waits past its readiness budget until the finished line follows this one.
  if (preview || latestRecordedId < (toMigrationInclusive ?? BUILD_MIGRATION_HEAD)) {
    yield* Effect.log(DATABASE_MIGRATIONS_STARTED_MESSAGE);
  }
  const pending = migrationEntries.filter(
    ([id]) =>
      id > latestRecordedId && (toMigrationInclusive === undefined || id <= toMigrationInclusive),
  );
  // One transaction per migration: an index build on a large database can take minutes, and a
  // restart then resumes after the last finished migration instead of rolling all of them back.
  const executedMigrations: Array<readonly [id: number, name: string]> = [];
  yield* Effect.gen(function* () {
    const prefetch =
      latestRecordedId > 0 && pending.some(([id]) => id === 149 || id === 159 || id === 163)
        ? yield* migrationPrefetch()
        : undefined;
    for (const [index, [id, name]] of pending.entries()) {
      const step = {
        current: index + 1,
        total: pending.length,
        ...(LONG_MIGRATION_IDS.has(id) || (index === 0 && prefetch) ? { long: true } : {}),
      };
      if (Option.isSome(progress)) {
        yield* Ref.set(progress.value.current, step);
      }
      if (latestRecordedId > 0) {
        yield* Effect.log(formatDatabaseMigrationProgress(step)).pipe(
          Effect.annotateLogs({
            migration: `${id}_${name}`,
            progress: `${index + 1} of ${pending.length}`,
          }),
        );
      }
      if (index === 0 && prefetch) yield* prefetch;
      executedMigrations.push(...(yield* run({ loader: makeMigrationLoader(id) })));
    }
  }).pipe(
    Effect.scoped,
    Effect.ensuring(Option.isSome(progress) ? Ref.set(progress.value.current, null) : Effect.void),
  );
  const migrations = executedMigrations.map(([id, name]) => `${id}_${name}`);
  yield* migrations.length === 0
    ? Effect.logDebug("Database schema is current")
    : Effect.log(DATABASE_MIGRATIONS_FINISHED_MESSAGE).pipe(Effect.annotateLogs({ migrations }));

  return executedMigrations;
});
