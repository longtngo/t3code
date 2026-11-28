import type { RunId } from "@t3tools/contracts";

import type { TaskListPlan } from "../../session-logic";

/**
 * FORK: the thread details toggle's task fraction. Only the working run's own list lights it, so a
 * stale list from an earlier run never does, and nothing shows while the thread resyncs.
 */
export function taskListToggleSummary(
  plan: TaskListPlan | null,
  activeRunId: RunId | null,
  active: boolean,
  resyncing: boolean,
): string | null {
  if (resyncing || !active || plan === null || activeRunId === null) return null;
  if (plan.runId !== activeRunId || plan.steps.length === 0) return null;
  const done = plan.steps.filter((step) => step.status === "completed").length;
  return `${done}/${plan.steps.length}`;
}
