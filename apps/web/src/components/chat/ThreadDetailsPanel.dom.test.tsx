import {
  NodeId,
  PlanId,
  RunId,
  ThreadId,
  type EnvironmentId,
  type ProjectId,
  type T3ProjectFileScript,
} from "@t3tools/contracts";
import { renderDom } from "../../testing/renderDom";

import { PopoverCreateHandle } from "../ui/popover";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const testState = vi.hoisted(() => ({
  useT3ProjectFileScripts: vi.fn(),
  projectScriptsControl: vi.fn(),
  density: "full" as "full" | "compact" | "essential",
}));

vi.mock("../../hooks/useT3ProjectFileScripts", () => ({
  useT3ProjectFileState: (...args: ReadonlyArray<unknown>) => ({
    status: "valid",
    file: null,
    scripts: testState.useT3ProjectFileScripts(...args),
    refresh: () => {},
  }),
}));
vi.mock("../BranchToolbar", () => ({
  BranchToolbar: () => null,
}));
vi.mock("../ProjectScriptsControl", () => ({
  default: (props: unknown) => {
    testState.projectScriptsControl(props);
    return null;
  },
}));
vi.mock("./ThreadAutomationsPanel", () => ({
  ThreadAutomationsPanel: () => null,
}));
vi.mock("./ThreadRelationshipsControl", () => ({
  ThreadRelationshipsPanel: () => null,
}));
vi.mock("./ThreadServersPanel", () => ({
  ThreadServersPanel: () => null,
}));
vi.mock("./ThreadDetailsUsage", () => ({
  ThreadDetailsUsage: () => null,
}));
// Upstream's draggable blocks portal a drag overlay, which the static server renderer rejects.
vi.mock("./ThreadDetailsBlocks", () => ({
  ThreadDetailsBlocks: ({
    order,
    blocks,
  }: {
    order: ReadonlyArray<string>;
    blocks: Record<string, React.ReactNode>;
  }) =>
    order.map((id) => (
      <div key={id} data-thread-details-block={id}>
        {blocks[id]}
      </div>
    )),
}));
vi.mock("./ThreadDetailsCard", () => ({
  ThreadDetailsCard: ({
    children,
  }: {
    children: (density: typeof testState.density) => React.ReactNode;
  }) => children(testState.density),
}));

import { ThreadDetailsPanel, type ThreadDetailsPanelProps } from "./ThreadDetailsPanel";

// FORK: a real mount, because GT's provider renders nothing under renderToStaticMarkup.
const html = async (node: React.ReactNode) => (await renderDom(node)).container.innerHTML;

const STEP_TEXT = ["Read the code", "Write the fix"];

function taskList(
  statuses: ReadonlyArray<"pending" | "running" | "completed">,
): NonNullable<ThreadDetailsPanelProps["taskList"]> {
  return {
    id: PlanId.make("plan-1"),
    threadId: ThreadId.make("thread-1"),
    runId: RunId.make("run-1"),
    nodeId: NodeId.make("node-1"),
    kind: "todo_list",
    status: "active",
    steps: statuses.map((status, index) => ({
      id: `step-${index}`,
      text: STEP_TEXT[index] ?? `Step ${index}`,
      status,
    })),
  };
}

function panelProps(overrides: Partial<ThreadDetailsPanelProps> = {}): ThreadDetailsPanelProps {
  return {
    anchor: { current: null },
    handle: PopoverCreateHandle(),
    openInShortcutEnabled: false,
    environmentId: "environment:thread-details" as EnvironmentId,
    threadId: "thread:thread-details" as ThreadId,
    projectId: "project:thread-details" as ProjectId,
    composerDraftTarget: {
      environmentId: "environment:thread-details" as EnvironmentId,
      threadId: "thread:thread-details" as ThreadId,
    },
    worktreePath: null,
    isServerThread: true,
    activeProjectName: undefined,
    activeProjectScripts: [],
    preferredScriptId: null,
    keybindings: [],
    availableEditors: [],
    showOpenInPicker: false,
    gitCwd: "/tmp/thread-details-project",
    workspaceMutationId: null,
    isGitRepo: false,
    offersWorkspaceModes: false,
    envLocked: false,
    availableEnvironments: [],
    onEnvironmentChange: vi.fn(),
    onEnvModeChange: vi.fn(),
    envMode: "local",
    startFromOrigin: false,
    onStartFromOriginChange: vi.fn(),
    onComposerFocusRequest: vi.fn(),
    onRunProjectScript: vi.fn(),
    onAddProjectScript: vi.fn() as ThreadDetailsPanelProps["onAddProjectScript"],
    onUpdateProjectScript: vi.fn() as ThreadDetailsPanelProps["onUpdateProjectScript"],
    onDeleteProjectScript: vi.fn() as ThreadDetailsPanelProps["onDeleteProjectScript"],
    taskList: null,
    backgroundTasks: [],
    usage: {
      providerInstanceId: null,
      model: null,
      providers: [],
      sources: [],
      contextWindow: null,
    },
    ...overrides,
  };
}

describe("ThreadDetailsPanel", () => {
  beforeEach(() => {
    testState.useT3ProjectFileScripts.mockReset();
    testState.projectScriptsControl.mockReset();
    testState.density = "full";
  });

  it("passes checked-in t3.json scripts to the project scripts control", async () => {
    const environmentId = "environment:thread-details" as EnvironmentId;
    const gitCwd = "/tmp/thread-details-project";
    const fileScripts = [
      {
        name: "Check project",
        command: "vp check",
        icon: "test",
      },
    ] satisfies ReadonlyArray<T3ProjectFileScript>;
    testState.useT3ProjectFileScripts.mockReturnValue(fileScripts);

    const props = panelProps({ environmentId, gitCwd });

    await html(<ThreadDetailsPanel {...props} />);

    expect(testState.useT3ProjectFileScripts).toHaveBeenCalledWith(environmentId, gitCwd);
    expect(testState.projectScriptsControl).toHaveBeenCalledWith(
      expect.objectContaining({
        displayMode: "panel",
        scripts: [],
        fileScripts,
      }),
    );
  });

  it("shows the agent's task list by default", async () => {
    testState.useT3ProjectFileScripts.mockReturnValue([]);
    const markup = await html(
      <ThreadDetailsPanel {...panelProps({ taskList: taskList(["completed", "running"]) })} />,
    );
    expect(markup).toContain("Write the fix");
    expect(markup).toContain("1/2");
  });

  it("shows the task list at the essential density too", async () => {
    testState.useT3ProjectFileScripts.mockReturnValue([]);
    testState.density = "essential";
    expect(
      await html(<ThreadDetailsPanel {...panelProps({ taskList: taskList(["completed"]) })} />),
    ).toContain("1/1");
  });
});
