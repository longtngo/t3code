import { NodeId, PlanId, RunId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { TaskListPlan } from "../../session-logic";
import { taskListToggleSummary } from "./taskListToggleSummary";

const RUN = RunId.make("run-2");

function plan(
  statuses: ReadonlyArray<TaskListPlan["steps"][number]["status"]>,
  runId: RunId | null = RUN,
): TaskListPlan {
  return {
    id: PlanId.make("plan-1"),
    threadId: ThreadId.make("thread-1"),
    runId,
    nodeId: NodeId.make("node-1"),
    kind: "todo_list",
    status: "active",
    steps: statuses.map((status, index) => ({
      id: `step-${index}`,
      text: `Step ${index}`,
      status,
    })),
  };
}

describe("taskListToggleSummary", () => {
  it("shows the working run's own list fraction", () => {
    expect(taskListToggleSummary(plan(["completed", "running", "pending"]), RUN, true, false)).toBe(
      "1/3",
    );
  });

  it("is absent while the thread resyncs or once the run settles", () => {
    const list = plan(["completed", "pending"]);
    expect(taskListToggleSummary(list, RUN, true, true)).toBeNull();
    expect(taskListToggleSummary(list, RUN, false, false)).toBeNull();
    expect(taskListToggleSummary(list, RUN, true, false)).toBe("1/2");
  });

  it("is absent for an earlier run's list, an empty list, or no list", () => {
    expect(
      taskListToggleSummary(plan(["completed"], RunId.make("run-1")), RUN, true, false),
    ).toBeNull();
    expect(taskListToggleSummary(plan([]), RUN, true, false)).toBeNull();
    expect(taskListToggleSummary(null, RUN, true, false)).toBeNull();
    expect(taskListToggleSummary(plan(["completed"]), null, true, false)).toBeNull();
  });
});
