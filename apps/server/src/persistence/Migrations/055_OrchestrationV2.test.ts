import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { migrationEntries, runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

const layer = it.layer(Layer.mergeAll(NodeSqliteClient.layer({ filename: ":memory:" })));

layer("055_OrchestrationV2", (it) => {
  it.effect("keeps released migrations contiguous", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(
        migrationEntries.map(([id]) => id),
        // Fork ids: upstream's 055-080 apply as 64-89, then 90 is the Web Push repair and upstream's 081-098 are 91-108, then upstream's 099-119 are 109-129 120-121 are 130-131 122-127 are 132-137 128-133 are 138-143 and 134-149 are 144-159 (registry section 1).
        Array.from({ length: 159 }, (_, index) => index + 1),
      );
    }),
  );

  it.effect("upgrades released schema 62 through the latest migrations", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 62 });

      const executed = yield* runMigrations();
      assert.deepStrictEqual(executed, [
        [63, "ProjectionThreadsAutoSettleDisabledAt"],
        [64, "OrchestrationV2"],
        [65, "RemoveRedundantProjectionIndexes"],
        [66, "ScheduledTaskWebhooks"],
        [67, "WebhookRelayDeliveries"],
        [68, "McpAppModelContext"],
        [69, "ThreadSnapshotWindowIndexes"],
        [70, "PullRequestReviewGuides"],
        [71, "ThreadFailureLookupIndex"],
        [72, "DropUnusedV1Projections"],
        [73, "CanonicalizeThreadPullRequestLinks"],
        [74, "CodexUsageNativeTurnIndex"],
        [75, "RepairClientSettlementTimestamps"],
        [76, "WebhookDedupe"],
        [77, "ShellStopRequestIndex"],
        [78, "ThreadMessageSearch"],
        [79, "PeerLinks"],
        [80, "PeerLinkFence"],
        [81, "WaitingLinkRequestIndex"],
        [82, "ActiveTurnItemIndexes"],
        [83, "ExcludeAttachmentPlaceholdersFromSearch"],
        [84, "SubagentDeliveryState"],
        [85, "ProjectionProjectsPinArchive"],
        [86, "RepairBooleanSettledOverride"],
        [87, "DropOrchestrationEventCorrelationIndex"],
        [88, "DelegatedRecoveryIndexes"],
        [89, "ScheduledTaskThreadMode"],
        [90, "PushSubscriptions"],
        [91, "ProjectionMessageSearchText"],
        [92, "TurnItemConversationIndex"],
        [93, "CommandReadIndexes"],
        [94, "LastExecutedRunIndex"],
        [95, "TurnItemCounts"],
        [96, "QueuedTurnInputIndex"],
        [97, "ProjectionProjectsCustomTitle"],
        [98, "TurnItemTypeStatusIndex"],
        [99, "ShellThreadReadIndexes"],
        [100, "AuthConnectDevices"],
        [101, "AuthConnectDeniedRequests"],
        [102, "QueuedTurnInputIndexJsonValid"],
        [103, "ProviderTurnAttemptIndex"],
        [104, "TurnItemMessageOrdinalIndex"],
        [105, "TurnItemInlineWorkOutput"],
        [106, "RepairStaleTitleRegeneration"],
        [107, "IssueTrackerBindings"],
        [108, "ActiveShellIndexIndexes"],
        [109, "BackgroundRecoveryIndexes"],
        [110, "TurnStartReadIndexes"],
        [111, "DelegatedTaskReadIndexes"],
        [112, "ThreadItemCounts"],
        [113, "IssueTrackerAdditionalScopes"],
        [114, "ProjectionProjectsTrackedFolders"],
        [115, "TaskFolders"],
        [116, "WorktreePathKeyIndex"],
        [117, "DeferredSlashCommandIndex"],
        [118, "AgentFeedback"],
        [119, "IssueTrackerAccounts"],
        [120, "Workflows"],
        [121, "SupersededRunAttemptIndex"],
        [122, "LayoutCommandApprovals"],
        [123, "WorkflowSkippedRuns"],
        [124, "WorkflowRunIndexes"],
        [125, "WorkflowRunTags"],
        [126, "ForkHistoryMembership"],
        [127, "WorkflowMailSender"],
        [128, "WorkflowPools"],
        [129, "WorkflowRunSubject"],
        [130, "PeerLinkReachabilityErrors"],
        [131, "AgentFeedbackErrorCode"],
        [132, "WorkflowOpenedRunReceipts"],
        [133, "WorkflowRunTagIndex"],
        [134, "PullRequestThreadIndex"],
        [135, "WorkflowRunReferenceLookup"],
        [136, "ScheduledTaskPendingOutcome"],
        [137, "ScheduledRunPromptIndex"],
        [138, "RunRestartContinuationIndex"],
        [139, "PendingSettleScripts"],
        [140, "CleanMessageSearchIndex"],
        [141, "WorkflowRunResultPreviews"],
        [142, "DropCommandReceiptSequenceIndex"],
        [143, "StripStoredToolOutputImageBytes"],
        [144, "RefreshLinkLabelSearchText"],
        [145, "ScheduledTaskGateScript"],
        [146, "DropUnusedNodeAndTurnItemIndexes"],
        [147, "EffectClaimIndex"],
        [148, "ActiveShellIndexDelegatedFrom"],
        [149, "TurnItemFoldPlanningIndexes"],
        [150, "LimitRecoveryWakeIndex"],
        [151, "PendingHandoffIndex"],
        [152, "ThreadWorktreeLookupIndex"],
        [153, "IssueThreadIndex"],
        [154, "ScheduledTaskSendMode"],
        [155, "SubagentResultTransferIndex"],
        [156, "EffectOutboxPruneIndex"],
        [157, "WorkflowStepThreadIndex"],
        [158, "HomeWidgets"],
        [159, "HomeWidgetInlineWorkOutput"],
      ]);
      assert.deepStrictEqual(yield* runMigrations(), []);

      const migrations = yield* sql<{
        readonly migration_id: number;
        readonly name: string;
      }>`
        SELECT migration_id, name
        FROM effect_sql_migrations
        WHERE migration_id >= 57
        ORDER BY migration_id
      `;
      assert.deepStrictEqual(migrations, [
        { migration_id: 57, name: "ProjectionThreadActivityKindIndex" },
        { migration_id: 58, name: "ProjectionThreadsActiveOrderKey" },
        { migration_id: 59, name: "ProjectionThreadPullRequests" },
        { migration_id: 60, name: "ProjectionThreadMessageContext" },
        { migration_id: 61, name: "ProjectionThreadTitleState" },
        { migration_id: 62, name: "PullRequestFilesViewed" },
        { migration_id: 63, name: "ProjectionThreadsAutoSettleDisabledAt" },
        { migration_id: 64, name: "OrchestrationV2" },
        { migration_id: 65, name: "RemoveRedundantProjectionIndexes" },
        { migration_id: 66, name: "ScheduledTaskWebhooks" },
        { migration_id: 67, name: "WebhookRelayDeliveries" },
        { migration_id: 68, name: "McpAppModelContext" },
        { migration_id: 69, name: "ThreadSnapshotWindowIndexes" },
        { migration_id: 70, name: "PullRequestReviewGuides" },
        { migration_id: 71, name: "ThreadFailureLookupIndex" },
        { migration_id: 72, name: "DropUnusedV1Projections" },
        { migration_id: 73, name: "CanonicalizeThreadPullRequestLinks" },
        { migration_id: 74, name: "CodexUsageNativeTurnIndex" },
        { migration_id: 75, name: "RepairClientSettlementTimestamps" },
        { migration_id: 76, name: "WebhookDedupe" },
        { migration_id: 77, name: "ShellStopRequestIndex" },
        { migration_id: 78, name: "ThreadMessageSearch" },
        { migration_id: 79, name: "PeerLinks" },
        { migration_id: 80, name: "PeerLinkFence" },
        { migration_id: 81, name: "WaitingLinkRequestIndex" },
        { migration_id: 82, name: "ActiveTurnItemIndexes" },
        { migration_id: 83, name: "ExcludeAttachmentPlaceholdersFromSearch" },
        { migration_id: 84, name: "SubagentDeliveryState" },
        { migration_id: 85, name: "ProjectionProjectsPinArchive" },
        { migration_id: 86, name: "RepairBooleanSettledOverride" },
        { migration_id: 87, name: "DropOrchestrationEventCorrelationIndex" },
        { migration_id: 88, name: "DelegatedRecoveryIndexes" },
        { migration_id: 89, name: "ScheduledTaskThreadMode" },
        { migration_id: 90, name: "PushSubscriptions" },
        { migration_id: 91, name: "ProjectionMessageSearchText" },
        { migration_id: 92, name: "TurnItemConversationIndex" },
        { migration_id: 93, name: "CommandReadIndexes" },
        { migration_id: 94, name: "LastExecutedRunIndex" },
        { migration_id: 95, name: "TurnItemCounts" },
        { migration_id: 96, name: "QueuedTurnInputIndex" },
        { migration_id: 97, name: "ProjectionProjectsCustomTitle" },
        { migration_id: 98, name: "TurnItemTypeStatusIndex" },
        { migration_id: 99, name: "ShellThreadReadIndexes" },
        { migration_id: 100, name: "AuthConnectDevices" },
        { migration_id: 101, name: "AuthConnectDeniedRequests" },
        { migration_id: 102, name: "QueuedTurnInputIndexJsonValid" },
        { migration_id: 103, name: "ProviderTurnAttemptIndex" },
        { migration_id: 104, name: "TurnItemMessageOrdinalIndex" },
        { migration_id: 105, name: "TurnItemInlineWorkOutput" },
        { migration_id: 106, name: "RepairStaleTitleRegeneration" },
        { migration_id: 107, name: "IssueTrackerBindings" },
        { migration_id: 108, name: "ActiveShellIndexIndexes" },
        { migration_id: 109, name: "BackgroundRecoveryIndexes" },
        { migration_id: 110, name: "TurnStartReadIndexes" },
        { migration_id: 111, name: "DelegatedTaskReadIndexes" },
        { migration_id: 112, name: "ThreadItemCounts" },
        { migration_id: 113, name: "IssueTrackerAdditionalScopes" },
        { migration_id: 114, name: "ProjectionProjectsTrackedFolders" },
        { migration_id: 115, name: "TaskFolders" },
        { migration_id: 116, name: "WorktreePathKeyIndex" },
        { migration_id: 117, name: "DeferredSlashCommandIndex" },
        { migration_id: 118, name: "AgentFeedback" },
        { migration_id: 119, name: "IssueTrackerAccounts" },
        { migration_id: 120, name: "Workflows" },
        { migration_id: 121, name: "SupersededRunAttemptIndex" },
        { migration_id: 122, name: "LayoutCommandApprovals" },
        { migration_id: 123, name: "WorkflowSkippedRuns" },
        { migration_id: 124, name: "WorkflowRunIndexes" },
        { migration_id: 125, name: "WorkflowRunTags" },
        { migration_id: 126, name: "ForkHistoryMembership" },
        { migration_id: 127, name: "WorkflowMailSender" },
        { migration_id: 128, name: "WorkflowPools" },
        { migration_id: 129, name: "WorkflowRunSubject" },
        { migration_id: 130, name: "PeerLinkReachabilityErrors" },
        { migration_id: 131, name: "AgentFeedbackErrorCode" },
        { migration_id: 132, name: "WorkflowOpenedRunReceipts" },
        { migration_id: 133, name: "WorkflowRunTagIndex" },
        { migration_id: 134, name: "PullRequestThreadIndex" },
        { migration_id: 135, name: "WorkflowRunReferenceLookup" },
        { migration_id: 136, name: "ScheduledTaskPendingOutcome" },
        { migration_id: 137, name: "ScheduledRunPromptIndex" },
        { migration_id: 138, name: "RunRestartContinuationIndex" },
        { migration_id: 139, name: "PendingSettleScripts" },
        { migration_id: 140, name: "CleanMessageSearchIndex" },
        { migration_id: 141, name: "WorkflowRunResultPreviews" },
        { migration_id: 142, name: "DropCommandReceiptSequenceIndex" },
        { migration_id: 143, name: "StripStoredToolOutputImageBytes" },
        { migration_id: 144, name: "RefreshLinkLabelSearchText" },
        { migration_id: 145, name: "ScheduledTaskGateScript" },
        { migration_id: 146, name: "DropUnusedNodeAndTurnItemIndexes" },
        { migration_id: 147, name: "EffectClaimIndex" },
        { migration_id: 148, name: "ActiveShellIndexDelegatedFrom" },
        { migration_id: 149, name: "TurnItemFoldPlanningIndexes" },
        { migration_id: 150, name: "LimitRecoveryWakeIndex" },
        { migration_id: 151, name: "PendingHandoffIndex" },
        { migration_id: 152, name: "ThreadWorktreeLookupIndex" },
        { migration_id: 153, name: "IssueThreadIndex" },
        { migration_id: 154, name: "ScheduledTaskSendMode" },
        { migration_id: 155, name: "SubagentResultTransferIndex" },
        { migration_id: 156, name: "EffectOutboxPruneIndex" },
        { migration_id: 157, name: "WorkflowStepThreadIndex" },
        { migration_id: 158, name: "HomeWidgets" },
        { migration_id: 159, name: "HomeWidgetInlineWorkOutput" },
      ]);

      const tables = yield* sql<{ readonly name: string }>`
        SELECT name
        FROM sqlite_master
        WHERE type = 'table'
          AND name IN (
            'orchestration_v2_projection_threads',
            'orchestration_v2_projection_subagents',
            'orchestration_v2_effect_outbox',
            'orchestration_v2_turn_item_positions',
            'orchestration_v2_projection_metadata',
            'orchestration_v2_projection_provider_session_bindings',
            'orchestration_v2_thread_launch_workflows',
            'orchestration_v2_legacy_imports',
            'scheduled_tasks'
          )
        ORDER BY name
      `;
      assert.deepStrictEqual(
        tables.map(({ name }) => name),
        [
          "orchestration_v2_effect_outbox",
          "orchestration_v2_legacy_imports",
          "orchestration_v2_projection_metadata",
          "orchestration_v2_projection_provider_session_bindings",
          "orchestration_v2_projection_subagents",
          "orchestration_v2_projection_threads",
          "orchestration_v2_thread_launch_workflows",
          "orchestration_v2_turn_item_positions",
          "scheduled_tasks",
        ],
      );

      const eventColumns = yield* sql<{ readonly name: string }>`
        PRAGMA table_info(orchestration_events)
      `;
      const receiptColumns = yield* sql<{ readonly name: string }>`
        PRAGMA table_info(orchestration_command_receipts)
      `;
      const threadColumns = yield* sql<{ readonly name: string }>`
        PRAGMA table_info(orchestration_v2_projection_threads)
      `;
      const subagentColumns = yield* sql<{ readonly name: string }>`
        PRAGMA table_info(orchestration_v2_projection_subagents)
      `;
      assert.ok(eventColumns.some(({ name }) => name === "application_event_version"));
      assert.ok(receiptColumns.some(({ name }) => name === "command_type"));
      assert.ok(threadColumns.some(({ name }) => name === "provider_instance_id"));
      assert.ok(subagentColumns.some(({ name }) => name === "driver"));
      assert.ok(subagentColumns.some(({ name }) => name === "provider_instance_id"));

      const indexes = yield* sql<{ readonly name: string }>`
        SELECT name
        FROM sqlite_master
        WHERE type = 'index'
          AND name IN (
            'idx_orchestration_events_application_high_water',
            'orchestration_events_v2_created_threads_idx',
            'orchestration_v2_projection_turn_items_shell_pending_idx'
          )
        ORDER BY name
      `;
      assert.deepStrictEqual(
        indexes.map(({ name }) => name),
        [
          "idx_orchestration_events_application_high_water",
          "orchestration_events_v2_created_threads_idx",
          "orchestration_v2_projection_turn_items_shell_pending_idx",
        ],
      );
    }),
  );
});
