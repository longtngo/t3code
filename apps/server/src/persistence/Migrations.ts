import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Migrator from "effect/sql/Migrator";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as DatabaseMigrationProgress from "./DatabaseMigrationProgress.ts";
import {
  DATABASE_MIGRATIONS_FINISHED_MESSAGE,
  DATABASE_MIGRATIONS_STARTED_MESSAGE,
  formatDatabaseMigrationProgress,
} from "@t3tools/shared/databaseMigrationLog";

import Migration0001 from "./Migrations/001_OrchestrationEvents.ts";
import Migration0002 from "./Migrations/002_OrchestrationCommandReceipts.ts";
import Migration0003 from "./Migrations/003_CheckpointDiffBlobs.ts";
import Migration0004 from "./Migrations/004_ProviderSessionRuntime.ts";
import Migration0005 from "./Migrations/005_Projections.ts";
import Migration0006 from "./Migrations/006_ProjectionThreadSessionRuntimeModeColumns.ts";
import Migration0007 from "./Migrations/007_ProjectionThreadMessageAttachments.ts";
import Migration0008 from "./Migrations/008_ProjectionThreadActivitySequence.ts";
import Migration0009 from "./Migrations/009_ProviderSessionRuntimeMode.ts";
import Migration0010 from "./Migrations/010_ProjectionThreadsRuntimeMode.ts";
import Migration0011 from "./Migrations/011_OrchestrationThreadCreatedRuntimeMode.ts";
import Migration0012 from "./Migrations/012_ProjectionThreadsInteractionMode.ts";
import Migration0013 from "./Migrations/013_ProjectionThreadProposedPlans.ts";
import Migration0014 from "./Migrations/014_ProjectionThreadProposedPlanImplementation.ts";
import Migration0015 from "./Migrations/015_ProjectionTurnsSourceProposedPlan.ts";
import Migration0016 from "./Migrations/016_CanonicalizeModelSelections.ts";
import Migration0017 from "./Migrations/017_ProjectionThreadsArchivedAt.ts";
import Migration0018 from "./Migrations/018_ProjectionThreadsArchivedAtIndex.ts";
import Migration0019 from "./Migrations/019_ProjectionSnapshotLookupIndexes.ts";
import Migration0020 from "./Migrations/020_AuthAccessManagement.ts";
import Migration0021 from "./Migrations/021_AuthSessionClientMetadata.ts";
import Migration0022 from "./Migrations/022_AuthSessionLastConnectedAt.ts";
import Migration0023 from "./Migrations/023_ProjectionThreadShellSummary.ts";
import Migration0024 from "./Migrations/024_BackfillProjectionThreadShellSummary.ts";
import Migration0025 from "./Migrations/025_CleanupInvalidProjectionPendingApprovals.ts";
import Migration0026 from "./Migrations/026_CanonicalizeModelSelectionOptions.ts";
import Migration0027 from "./Migrations/027_ProviderSessionRuntimeInstanceId.ts";
import Migration0028 from "./Migrations/028_ProjectionThreadSessionInstanceId.ts";
import Migration0029 from "./Migrations/029_ProjectionThreadDetailOrderingIndexes.ts";
import Migration0030 from "./Migrations/030_ProjectionThreadShellArchiveIndexes.ts";
import Migration0031 from "./Migrations/031_AuthAuthorizationScopes.ts";
import Migration0032 from "./Migrations/032_AuthPairingProofKeyThumbprint.ts";
import Migration0033 from "./Migrations/033_PendingBackgroundTasks.ts";
// Fork migration 33 keeps its id. Id 34 is the fork's first PushSubscriptions migration,
// still recorded on real databases, so it is registered with 37's idempotent body. Upstream's
// 033/034 files take ids 35/36 so already-deployed ids are never renumbered.
import Migration0035 from "./Migrations/033_ProjectionThreadsSettled.ts";
import Migration0036 from "./Migrations/034_ProjectionThreadsSnoozed.ts";
// Web Push background notifications. First applied as fork id 34, re-ported as 37
// when upstream took 33-36; real databases record both. CREATE TABLE IF NOT EXISTS
// makes whichever runs second a no-op.
import Migration0037 from "./Migrations/037_PushSubscriptions.ts";
// Upstream's 035 arrives after the fork already deployed ids 35-37, so it takes the
// next free id (38) rather than its filename number. Renumbering an applied id would
// re-run or skip migrations on live fork DBs.
import Migration0038 from "./Migrations/035_ProjectionThreadTitleRegeneration.ts";
// Adds projection_projects.members_json (workspace members), the next unused
// migration id after 38. File is named 038 for the feature it introduces;
// the id is 39 because 38 is already taken by the entry above.
import Migration0039 from "./Migrations/038_ProjectionProjectMembers.ts";
import Migration0040 from "./Migrations/039_ProjectionCheckpointMemberStates.ts";
// Upstream's 036 (thread pinning) arrives after the fork already deployed ids
// 33-40, so it takes the next free id (41) rather than its filename number.
import Migration0041 from "./Migrations/036_ProjectionThreadsPinned.ts";
// Upstream's 037 (V1 turns keyset index backing windowed thread
// pagination) arrives after the fork already deployed ids 33-41, so it takes
// the next free id (42) rather than its filename number.
import Migration0042 from "./Migrations/037_ProjectionTurnsKeysetIndex.ts";
// Upstream's 038 (manual pin ordering key) arrives after the fork already
// deployed ids 33-42, so it takes the next free id (43) rather than its
// filename number.
import Migration0043 from "./Migrations/038_ProjectionThreadsPinOrderKey.ts";
// Upstream's 039 (projection_projects.default_thread_env_mode) takes the next free id (44).
// Its filename collides with the fork's 039 (id 40); filenames may repeat, applied ids not.
import Migration0044 from "./Migrations/039_ProjectionProjectsDefaultThreadEnvMode.ts";
// Upstream's 040 (projection_projects.favicon_path) likewise takes the next free
// id (45) rather than its filename number.
import Migration0045 from "./Migrations/040_ProjectionProjectFaviconPath.ts";
// Fork migration. Its filename continues upstream's 0NN sequence, but the
// applied id is the next free one (46) — filename numbers and applied ids
// diverged long ago and must not be reconciled.
import Migration0046 from "./Migrations/041_ProjectionThreadsTitleRegenerationFailedAt.ts";
import Migration0047 from "./Migrations/042_DropUnusedCommandReceiptIndexes.ts";
// Upstream's 041 (auth_sessions client connection columns) takes the next free id (48). Its
// filename collides with the fork's 041 (id 46); filenames may repeat, applied ids not.
import Migration0048 from "./Migrations/041_AuthSessionClientConnection.ts";
// Upstream's 042 (V1 threads.linked_pull_request_json) takes the next free id (49). Its
// filename collides with the fork's 042 (id 47); filenames may repeat, applied ids not.
import Migration0049 from "./Migrations/042_ProjectionThreadLinkedPullRequest.ts";
// Upstream's 043 (V1 threads.unsettled_at) likewise takes the next
// free id (50) rather than its filename number.
import Migration0050 from "./Migrations/043_ProjectionThreadsUnsettledAt.ts";
// Crew orchestration was removed; 51 stays registered (ids are positional) and its tables are unused.
import Migration0051 from "./Migrations/051_CrewTasks.ts";
// Upstream's 044 (clear automatic project model defaults) and 045
// (projection_projects auto-pull columns) arrive after the fork already deployed
// ids 33-51, so they take the next free ids (52, 53) rather than their filename
// numbers. Filenames are free to repeat and to lag; applied ids are not.
import Migration0052 from "./Migrations/044_ClearAutomaticProjectModelDefaults.ts";
import Migration0053 from "./Migrations/045_ProjectionProjectsAutoPull.ts";
// Upstream's 046 (repair automatic settlement timestamps) and 047
// (projection_projects.project_icon_json) arrive after the fork already deployed
// ids 33-53, so they take the next free ids (54, 55) rather than their filename
// numbers. Their tests are retargeted to those applied ids.
import Migration0054 from "./Migrations/046_RepairAutomaticSettlementTimestamps.ts";
import Migration0055 from "./Migrations/047_ProjectionProjectIcon.ts";
// Upstream's 048 (V1 threads.branch_pull_request) arrives after the fork
// already deployed ids 33-55, so it takes the next free id (56) rather than its
// filename number. It backs `branchPullRequest`, which replaced the fork's
// client-side pull-request derivation in the command palette.
import Migration0056 from "./Migrations/048_ProjectionThreadBranchPullRequest.ts";

// Fork-authored. Applied id 57, filename 052: 52-56 were already taken by
// upstream migrations that kept their own filename numbers, so the next free
// filename and the next free id have diverged (registry section 1).
import Migration0057 from "./Migrations/052_ProjectionThreadActivityKindIndex.ts";

// Upstream-authored. Applied id 58, filename 049: upstream numbered it 49, but ids 49-57
// are already spent on live fork databases, so it takes the next free id and keeps its
// own filename (registry section 1).
import Migration0058 from "./Migrations/049_ProjectionThreadsActiveOrderKey.ts";

// Upstream's 050 (V1 thread pull requests, multi-PR links) arrives after
// the fork already deployed ids 33-58, so it takes the next free id (59) rather
// than its filename number.
import Migration0059 from "./Migrations/050_ProjectionThreadPullRequests.ts";
// Upstream's 051 (V1 thread messages.context_json, composer context records)
// arrives after the fork already deployed ids 33-59, so it takes the next free id (60)
// rather than its filename number.
import Migration0060 from "./Migrations/051_ProjectionThreadMessageContext.ts";
// Upstream's 052 (V1 threads.title_state_json) takes the next free id (61). Its filename
// collides with the fork's 052 (id 57); filenames may repeat, applied ids not.
import Migration0061 from "./Migrations/052_ProjectionThreadTitleState.ts";
// Upstream's 053 (pull request files marked as viewed) arrives after the fork
// already deployed ids 33-61, so it takes the next free id (62) rather than its filename
// number.
import Migration0062 from "./Migrations/053_PullRequestFilesViewed.ts";
// Upstream's 054 (V1 threads.auto_settle_disabled_at) arrives after the
// fork already deployed ids 33-62, so it takes the next free id (63) rather than its
// filename number.
import Migration0063 from "./Migrations/054_ProjectionThreadsAutoSettleDisabledAt.ts";
// Upstream's 055 (orchestrator v2 schema) and 056 arrive after the fork
// already deployed ids 33-63, so they take the next free ids (64, 65) rather than
// their filename numbers (registry section 1).
import Migration0064 from "./Migrations/055_OrchestrationV2.ts";
import Migration0065 from "./Migrations/056_RemoveRedundantProjectionIndexes.ts";
// Upstream's 057/058 (scheduled-task webhooks) arrive after the fork
// already deployed ids 33-65, so they take the next free ids (66, 67) rather than their
// filename numbers (registry section 1).
import Migration0066 from "./Migrations/057_ScheduledTaskWebhooks.ts";
import Migration0067 from "./Migrations/058_WebhookRelayDeliveries.ts";
// Upstream's 059/060 (MCP app model context, thread snapshot window indexes) arrive after
// the fork already deployed ids 33-67, so they take the next free ids (68, 69) rather than
// their filename numbers (registry section 1).
import Migration0068 from "./Migrations/059_McpAppModelContext.ts";
import Migration0069 from "./Migrations/060_ThreadSnapshotWindowIndexes.ts";
// Upstream's 061 (pull request review guides) arrives after the fork already
// deployed ids 33-69, so it takes the next free id (70) rather than its filename
// number (registry section 1).
import Migration0070 from "./Migrations/061_PullRequestReviewGuides.ts";
// Upstream's 062 (thread failure lookup index) arrives after the fork already
// deployed ids 33-70, so it takes the next free id (71) rather than its filename
// number (registry section 1).
import Migration0071 from "./Migrations/062_ThreadFailureLookupIndex.ts";
// Upstream's 063/064 (drop unused V1 projections; canonicalize thread pull
// request links) arrive after the fork already deployed ids 33-71, so they take
// the next free ids (72, 73) rather than their filename numbers (registry section 1).
import Migration0072 from "./Migrations/063_DropUnusedV1Projections.ts";
import Migration0073 from "./Migrations/064_CanonicalizeThreadPullRequestLinks.ts";
// Upstream's 065-067 (Codex native turn index, client settlement timestamp repair, webhook
// dedupe) arrive after the fork already deployed ids 33-73, so they take the next free ids
// (74, 75, 76) rather than their filename numbers (registry section 1).
import Migration0074 from "./Migrations/065_CodexUsageNativeTurnIndex.ts";
import Migration0075 from "./Migrations/066_RepairClientSettlementTimestamps.ts";
import Migration0076 from "./Migrations/067_WebhookDedupe.ts";
// Upstream's 068 (shell stop request index) arrives after the fork already deployed ids
// 33-76, so it takes the next free id (77) rather than its filename number (registry section 1).
import Migration0077 from "./Migrations/068_ShellStopRequestIndex.ts";
// Upstream's 069 (thread message search) arrives after the fork already deployed ids
// 33-77, so it takes the next free id (78) rather than its filename number (registry section 1).
import Migration0078 from "./Migrations/069_ThreadMessageSearch.ts";
// Upstream's 070-072 (environment links, link fence, waiting link request index) arrive after
// the fork already deployed ids 33-78, so they take the next free ids (79, 80, 81) rather than
// their filename numbers (registry section 1).
import Migration0079 from "./Migrations/070_PeerLinks.ts";
import Migration0080 from "./Migrations/071_PeerLinkFence.ts";
import Migration0081 from "./Migrations/072_WaitingLinkRequestIndex.ts";
// Upstream's 073-079 arrived after the fork deployed ids 33-81, so they take the next free
// ids (82-88) rather than their filename numbers (registry section 1).
import Migration0082 from "./Migrations/073_ActiveTurnItemIndexes.ts";
import Migration0083 from "./Migrations/074_ExcludeAttachmentPlaceholdersFromSearch.ts";
import Migration0084 from "./Migrations/075_SubagentDeliveryState.ts";
import Migration0085 from "./Migrations/076_ProjectionProjectsPinArchive.ts";
import Migration0086 from "./Migrations/077_RepairBooleanSettledOverride.ts";
import Migration0087 from "./Migrations/078_DropOrchestrationEventCorrelationIndex.ts";
import Migration0088 from "./Migrations/079_DelegatedRecoveryIndexes.ts";
// Upstream's 080 (scheduled task thread mode) arrives after the fork already deployed ids
// 33-88, so it takes the next free id (89) rather than its filename number (registry section 1).
import Migration0089 from "./Migrations/080_ScheduledTaskThreadMode.ts";
// Upstream's 081 (projection message search text) arrives after the fork already deployed ids
// 33-90, so it takes the next free id (91) rather than its filename number (registry section 1).
import Migration0091 from "./Migrations/081_ProjectionMessageSearchText.ts";
// Upstream's 082-089 arrive after the fork already deployed ids 33-91, so they take the next
// free ids (92-99), a flat +10, rather than their filename numbers (registry section 1).
import Migration0092 from "./Migrations/082_TurnItemConversationIndex.ts";
import Migration0093 from "./Migrations/083_CommandReadIndexes.ts";
import Migration0094 from "./Migrations/084_LastExecutedRunIndex.ts";
import Migration0095 from "./Migrations/085_TurnItemCounts.ts";
import Migration0096 from "./Migrations/086_QueuedTurnInputIndex.ts";
import Migration0097 from "./Migrations/087_ProjectionProjectsCustomTitle.ts";
import Migration0098 from "./Migrations/088_TurnItemTypeStatusIndex.ts";
import Migration0099 from "./Migrations/089_ShellThreadReadIndexes.ts";
// Upstream's 090-098 arrive after the fork already deployed ids 33-99, so they take the next
// free ids (100-108), a flat +10, rather than their filename numbers (registry section 1).
import Migration0100 from "./Migrations/090_AuthConnectDevices.ts";
import Migration0101 from "./Migrations/091_AuthConnectDeniedRequests.ts";
import Migration0102 from "./Migrations/092_QueuedTurnInputIndexJsonValid.ts";
import Migration0103 from "./Migrations/093_ProviderTurnAttemptIndex.ts";
import Migration0104 from "./Migrations/094_TurnItemMessageOrdinalIndex.ts";
import Migration0105 from "./Migrations/095_TurnItemInlineWorkOutput.ts";
import Migration0106 from "./Migrations/096_RepairStaleTitleRegeneration.ts";
import Migration0107 from "./Migrations/097_IssueTrackerBindings.ts";
import Migration0108 from "./Migrations/098_ActiveShellIndexIndexes.ts";
// Upstream's 099-110 arrive after the fork already deployed ids 33-108, so they take the next
// free ids (109-120), a flat +10, rather than their filename numbers (registry section 1).
import Migration0109 from "./Migrations/099_BackgroundRecoveryIndexes.ts";
import Migration0110 from "./Migrations/100_TurnStartReadIndexes.ts";
import Migration0111 from "./Migrations/101_DelegatedTaskReadIndexes.ts";
import Migration0112 from "./Migrations/102_ThreadItemCounts.ts";
import Migration0113 from "./Migrations/103_IssueTrackerAdditionalScopes.ts";
import Migration0114 from "./Migrations/104_ProjectionProjectsTrackedFolders.ts";
import Migration0115 from "./Migrations/105_TaskFolders.ts";
import Migration0116 from "./Migrations/106_WorktreePathKeyIndex.ts";
import Migration0117 from "./Migrations/107_DeferredSlashCommandIndex.ts";
import Migration0118 from "./Migrations/108_AgentFeedback.ts";
import Migration0119 from "./Migrations/109_IssueTrackerAccounts.ts";
import Migration0120 from "./Migrations/110_Workflows.ts";
// Upstream's 111-119 take ids 121-129 (the same +10).
import Migration0121 from "./Migrations/111_SupersededRunAttemptIndex.ts";
import Migration0122 from "./Migrations/112_LayoutCommandApprovals.ts";
import Migration0123 from "./Migrations/113_WorkflowSkippedRuns.ts";
import Migration0124 from "./Migrations/114_WorkflowRunIndexes.ts";
import Migration0125 from "./Migrations/115_WorkflowRunTags.ts";
import Migration0126 from "./Migrations/116_ForkHistoryMembership.ts";
import Migration0127 from "./Migrations/117_WorkflowMailSender.ts";
import Migration0128 from "./Migrations/118_WorkflowPools.ts";
import Migration0129 from "./Migrations/119_WorkflowRunSubject.ts";
// Upstream's 120-121 take ids 130-131 (the same +10).
import Migration0130 from "./Migrations/120_PeerLinkReachabilityErrors.ts";
import Migration0131 from "./Migrations/121_AgentFeedbackErrorCode.ts";
// Upstream's 122-127 take ids 132-137 (the same +10).
import Migration0132 from "./Migrations/122_WorkflowOpenedRunReceipts.ts";
import Migration0133 from "./Migrations/123_WorkflowRunTagIndex.ts";
import Migration0134 from "./Migrations/124_PullRequestThreadIndex.ts";
import Migration0135 from "./Migrations/125_WorkflowRunReferenceLookup.ts";
import Migration0136 from "./Migrations/126_ScheduledTaskPendingOutcome.ts";
import Migration0137 from "./Migrations/127_ScheduledRunPromptIndex.ts";
// Since the 65th reconcile upstream's 128-133 are ids 138-143 (the same +10).
import Migration0138 from "./Migrations/128_RunRestartContinuationIndex.ts";
import Migration0139 from "./Migrations/129_PendingSettleScripts.ts";
import Migration0140 from "./Migrations/130_CleanMessageSearchIndex.ts";
import Migration0141 from "./Migrations/131_WorkflowRunResultPreviews.ts";
import Migration0142 from "./Migrations/132_DropCommandReceiptSequenceIndex.ts";
import Migration0143 from "./Migrations/133_StripStoredToolOutputImageBytes.ts";
// Since the 66th reconcile upstream's 134-149 are ids 144-159 (the same +10).
import Migration0144 from "./Migrations/134_RefreshLinkLabelSearchText.ts";
import Migration0145 from "./Migrations/135_ScheduledTaskGateScript.ts";
import Migration0146 from "./Migrations/136_DropUnusedNodeAndTurnItemIndexes.ts";
import Migration0147 from "./Migrations/137_EffectClaimIndex.ts";
import Migration0148 from "./Migrations/138_ActiveShellIndexDelegatedFrom.ts";
import Migration0149 from "./Migrations/139_TurnItemFoldPlanningIndexes.ts";
import Migration0150 from "./Migrations/140_LimitRecoveryWakeIndex.ts";
import Migration0151 from "./Migrations/141_PendingHandoffIndex.ts";
import Migration0152 from "./Migrations/142_ThreadWorktreeLookupIndex.ts";
import Migration0153 from "./Migrations/143_IssueThreadIndex.ts";
import Migration0154 from "./Migrations/144_ScheduledTaskSendMode.ts";
import Migration0155 from "./Migrations/145_SubagentResultTransferIndex.ts";
import Migration0156 from "./Migrations/146_EffectOutboxPruneIndex.ts";
import Migration0157 from "./Migrations/147_WorkflowStepThreadIndex.ts";
import Migration0158 from "./Migrations/148_HomeWidgets.ts";
import Migration0159 from "./Migrations/149_HomeWidgetInlineWorkOutput.ts";

export const migrationEntries = [
  [1, "OrchestrationEvents", Migration0001],
  [2, "OrchestrationCommandReceipts", Migration0002],
  [3, "CheckpointDiffBlobs", Migration0003],
  [4, "ProviderSessionRuntime", Migration0004],
  [5, "Projections", Migration0005],
  [6, "ProjectionThreadSessionRuntimeModeColumns", Migration0006],
  [7, "ProjectionThreadMessageAttachments", Migration0007],
  [8, "ProjectionThreadActivitySequence", Migration0008],
  [9, "ProviderSessionRuntimeMode", Migration0009],
  [10, "ProjectionThreadsRuntimeMode", Migration0010],
  [11, "OrchestrationThreadCreatedRuntimeMode", Migration0011],
  [12, "ProjectionThreadsInteractionMode", Migration0012],
  [13, "ProjectionThreadProposedPlans", Migration0013],
  [14, "ProjectionThreadProposedPlanImplementation", Migration0014],
  [15, "ProjectionTurnsSourceProposedPlan", Migration0015],
  [16, "CanonicalizeModelSelections", Migration0016],
  [17, "ProjectionThreadsArchivedAt", Migration0017],
  [18, "ProjectionThreadsArchivedAtIndex", Migration0018],
  [19, "ProjectionSnapshotLookupIndexes", Migration0019],
  [20, "AuthAccessManagement", Migration0020],
  [21, "AuthSessionClientMetadata", Migration0021],
  [22, "AuthSessionLastConnectedAt", Migration0022],
  [23, "ProjectionThreadShellSummary", Migration0023],
  [24, "BackfillProjectionThreadShellSummary", Migration0024],
  [25, "CleanupInvalidProjectionPendingApprovals", Migration0025],
  [26, "CanonicalizeModelSelectionOptions", Migration0026],
  [27, "ProviderSessionRuntimeInstanceId", Migration0027],
  [28, "ProjectionThreadSessionInstanceId", Migration0028],
  [29, "ProjectionThreadDetailOrderingIndexes", Migration0029],
  [30, "ProjectionThreadShellArchiveIndexes", Migration0030],
  [31, "AuthAuthorizationScopes", Migration0031],
  [32, "AuthPairingProofKeyThumbprint", Migration0032],
  [33, "PendingBackgroundTasks", Migration0033],
  [34, "PushSubscriptions", Migration0037],
  [35, "ProjectionThreadsSettled", Migration0035],
  [36, "ProjectionThreadsSnoozed", Migration0036],
  [37, "PushSubscriptions", Migration0037],
  [38, "ProjectionThreadTitleRegeneration", Migration0038],
  [39, "ProjectionProjectMembers", Migration0039],
  [40, "ProjectionCheckpointMemberStates", Migration0040],
  [41, "ProjectionThreadsPinned", Migration0041],
  [42, "ProjectionTurnsKeysetIndex", Migration0042],
  [43, "ProjectionThreadsPinOrderKey", Migration0043],
  [44, "ProjectionProjectsDefaultThreadEnvMode", Migration0044],
  [45, "ProjectionProjectFaviconPath", Migration0045],
  [46, "ProjectionThreadsTitleRegenerationFailedAt", Migration0046],
  [47, "DropUnusedCommandReceiptIndexes", Migration0047],
  [48, "AuthSessionClientConnection", Migration0048],
  [49, "ProjectionThreadLinkedPullRequest", Migration0049],
  [50, "ProjectionThreadsUnsettledAt", Migration0050],
  [51, "CrewTasks", Migration0051],
  [52, "ClearAutomaticProjectModelDefaults", Migration0052],
  [53, "ProjectionProjectsAutoPull", Migration0053],
  [54, "RepairAutomaticSettlementTimestamps", Migration0054],
  [55, "ProjectionProjectIcon", Migration0055],
  [56, "ProjectionThreadBranchPullRequest", Migration0056],
  [57, "ProjectionThreadActivityKindIndex", Migration0057],
  [58, "ProjectionThreadsActiveOrderKey", Migration0058],
  [59, "ProjectionThreadPullRequests", Migration0059],
  [60, "ProjectionThreadMessageContext", Migration0060],
  [61, "ProjectionThreadTitleState", Migration0061],
  [62, "PullRequestFilesViewed", Migration0062],
  [63, "ProjectionThreadsAutoSettleDisabledAt", Migration0063],
  // Upstream's 55/56. Preserve this migration's schema; future V2 schema changes need
  // new migrations. Upstream's reconcileV2PreviewMigration is not taken: no fork database
  // ran a V2 preview, and its renumbering targets ids the fork already spent.
  [64, "OrchestrationV2", Migration0064],
  [65, "RemoveRedundantProjectionIndexes", Migration0065],
  [66, "ScheduledTaskWebhooks", Migration0066],
  [67, "WebhookRelayDeliveries", Migration0067],
  [68, "McpAppModelContext", Migration0068],
  [69, "ThreadSnapshotWindowIndexes", Migration0069],
  [70, "PullRequestReviewGuides", Migration0070],
  [71, "ThreadFailureLookupIndex", Migration0071],
  [72, "DropUnusedV1Projections", Migration0072],
  [73, "CanonicalizeThreadPullRequestLinks", Migration0073],
  [74, "CodexUsageNativeTurnIndex", Migration0074],
  [75, "RepairClientSettlementTimestamps", Migration0075],
  [76, "WebhookDedupe", Migration0076],
  [77, "ShellStopRequestIndex", Migration0077],
  [78, "ThreadMessageSearch", Migration0078],
  [79, "PeerLinks", Migration0079],
  [80, "PeerLinkFence", Migration0080],
  [81, "WaitingLinkRequestIndex", Migration0081],
  [82, "ActiveTurnItemIndexes", Migration0082],
  [83, "ExcludeAttachmentPlaceholdersFromSearch", Migration0083],
  [84, "SubagentDeliveryState", Migration0084],
  [85, "ProjectionProjectsPinArchive", Migration0085],
  [86, "RepairBooleanSettledOverride", Migration0086],
  [87, "DropOrchestrationEventCorrelationIndex", Migration0087],
  [88, "DelegatedRecoveryIndexes", Migration0088],
  [89, "ScheduledTaskThreadMode", Migration0089],
  // Re-registered for databases whose history an upstream build started, which skipped ids 34/37.
  [90, "PushSubscriptions", Migration0037],
  [91, "ProjectionMessageSearchText", Migration0091],
  [92, "TurnItemConversationIndex", Migration0092],
  [93, "CommandReadIndexes", Migration0093],
  [94, "LastExecutedRunIndex", Migration0094],
  [95, "TurnItemCounts", Migration0095],
  [96, "QueuedTurnInputIndex", Migration0096],
  [97, "ProjectionProjectsCustomTitle", Migration0097],
  [98, "TurnItemTypeStatusIndex", Migration0098],
  [99, "ShellThreadReadIndexes", Migration0099],
  [100, "AuthConnectDevices", Migration0100],
  [101, "AuthConnectDeniedRequests", Migration0101],
  [102, "QueuedTurnInputIndexJsonValid", Migration0102],
  [103, "ProviderTurnAttemptIndex", Migration0103],
  [104, "TurnItemMessageOrdinalIndex", Migration0104],
  [105, "TurnItemInlineWorkOutput", Migration0105],
  [106, "RepairStaleTitleRegeneration", Migration0106],
  [107, "IssueTrackerBindings", Migration0107],
  [108, "ActiveShellIndexIndexes", Migration0108],
  [109, "BackgroundRecoveryIndexes", Migration0109],
  [110, "TurnStartReadIndexes", Migration0110],
  [111, "DelegatedTaskReadIndexes", Migration0111],
  [112, "ThreadItemCounts", Migration0112],
  [113, "IssueTrackerAdditionalScopes", Migration0113],
  [114, "ProjectionProjectsTrackedFolders", Migration0114],
  [115, "TaskFolders", Migration0115],
  [116, "WorktreePathKeyIndex", Migration0116],
  [117, "DeferredSlashCommandIndex", Migration0117],
  [118, "AgentFeedback", Migration0118],
  [119, "IssueTrackerAccounts", Migration0119],
  [120, "Workflows", Migration0120],
  [121, "SupersededRunAttemptIndex", Migration0121],
  [122, "LayoutCommandApprovals", Migration0122],
  [123, "WorkflowSkippedRuns", Migration0123],
  [124, "WorkflowRunIndexes", Migration0124],
  [125, "WorkflowRunTags", Migration0125],
  [126, "ForkHistoryMembership", Migration0126],
  [127, "WorkflowMailSender", Migration0127],
  [128, "WorkflowPools", Migration0128],
  [129, "WorkflowRunSubject", Migration0129],
  [130, "PeerLinkReachabilityErrors", Migration0130],
  [131, "AgentFeedbackErrorCode", Migration0131],
  [132, "WorkflowOpenedRunReceipts", Migration0132],
  [133, "WorkflowRunTagIndex", Migration0133],
  [134, "PullRequestThreadIndex", Migration0134],
  [135, "WorkflowRunReferenceLookup", Migration0135],
  [136, "ScheduledTaskPendingOutcome", Migration0136],
  [137, "ScheduledRunPromptIndex", Migration0137],
  [138, "RunRestartContinuationIndex", Migration0138],
  [139, "PendingSettleScripts", Migration0139],
  [140, "CleanMessageSearchIndex", Migration0140],
  [141, "WorkflowRunResultPreviews", Migration0141],
  [142, "DropCommandReceiptSequenceIndex", Migration0142],
  [143, "StripStoredToolOutputImageBytes", Migration0143],
  [144, "RefreshLinkLabelSearchText", Migration0144],
  [145, "ScheduledTaskGateScript", Migration0145],
  [146, "DropUnusedNodeAndTurnItemIndexes", Migration0146],
  [147, "EffectClaimIndex", Migration0147],
  [148, "ActiveShellIndexDelegatedFrom", Migration0148],
  [149, "TurnItemFoldPlanningIndexes", Migration0149],
  [150, "LimitRecoveryWakeIndex", Migration0150],
  [151, "PendingHandoffIndex", Migration0151],
  [152, "ThreadWorktreeLookupIndex", Migration0152],
  [153, "IssueThreadIndex", Migration0153],
  [154, "ScheduledTaskSendMode", Migration0154],
  [155, "SubagentResultTransferIndex", Migration0155],
  [156, "EffectOutboxPruneIndex", Migration0156],
  [157, "WorkflowStepThreadIndex", Migration0157],
  [158, "HomeWidgets", Migration0158],
  [159, "HomeWidgetInlineWorkOutput", Migration0159],
] as const;

export const migrationManifest = migrationEntries.map(([id, name]) => [id, name] as const);

// Each of these scans or rewrites every turn item, event, or message: upstream's 139 took 38s on a
// 10 GB database while the rest took milliseconds. Startup screens warn before these, so tag new
// ones. Fork ids (registry section 1), mapped from upstream's by migration name.
const LONG_MIGRATION_IDS: ReadonlySet<number> = new Set([
  69, 71, 73, 75, 77, 78, 81, 82, 91, 92, 95, 96, 98, 102, 104, 105, 109, 140, 143, 144, 149, 159,
]);

const makeMigrationLoader = (throughId?: number) =>
  Migrator.fromRecord(
    Object.fromEntries(
      migrationEntries
        .filter(([id]) => throughId === undefined || id <= throughId)
        .map(([id, name, migration]) => [`${id}_${name}`, migration]),
    ),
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
    for (const [index, [id, name]] of pending.entries()) {
      const step = {
        current: index + 1,
        total: pending.length,
        ...(LONG_MIGRATION_IDS.has(id) ? { long: true } : {}),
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
      executedMigrations.push(...(yield* run({ loader: makeMigrationLoader(id) })));
    }
  }).pipe(
    Effect.ensuring(Option.isSome(progress) ? Ref.set(progress.value.current, null) : Effect.void),
  );
  const migrations = executedMigrations.map(([id, name]) => `${id}_${name}`);
  yield* migrations.length === 0
    ? Effect.logDebug("Database schema is current")
    : Effect.log(DATABASE_MIGRATIONS_FINISHED_MESSAGE).pipe(Effect.annotateLogs({ migrations }));

  return executedMigrations;
});
