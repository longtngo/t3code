// oxlint-disable effecttsgo/node-builtin-import -- The invariant is about the source on disk (does the panel render this catalog entry), no Effect runtime here.
import * as NodeFS from "node:fs";

import { NOTIFICATION_CATEGORIES } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { mSource, type Msg } from "gt-react";

import {
  filterAvailableSettingsSearchItems,
  getSettingsSearchTargetScope,
  isSettingsSearchScopeAvailable,
  searchSettings,
  settingsNavGroups,
  SETTINGS_NAV_LABELS,
  SETTINGS_SECTION_LABELS,
  SETTINGS_SEARCH_ITEMS,
  type SettingsSearchItem,
} from "./settingsSearch";
import { SETTINGS_DEVICE_ONLY_PATHS } from "./SettingsScopeSentence";

const ITEMS: ReadonlyArray<SettingsSearchItem> = [
  {
    id: "word-wrap",
    title: "Word wrap",
    to: "/settings/general",
    searchTerms: ["long lines in code previews"],
  },
  {
    id: "network-access",
    title: "Network access",
    to: "/settings/access",
    searchTerms: ["remote pairing backend"],
  },
  {
    id: "providers",
    title: "Providers",
    to: "/settings/providers",
    searchTerms: ["claude codex agents"],
  },
  {
    id: "provider-updates",
    title: "Update checks",
    to: "/settings/general",
  },
  {
    id: "automatic-updates",
    title: "Automatic updates",
    to: "/settings/general",
  },
];

describe("searchSettings", () => {
  it("matches titles, sections, and remembered setting details", () => {
    expect(searchSettings("word", ITEMS).map((item) => item.id)).toEqual(["word-wrap"]);
    expect(searchSettings("network", ITEMS).map((item) => item.id)).toEqual(["network-access"]);
    expect(searchSettings("sharing", ITEMS).map((item) => item.id)).toEqual(["network-access"]);
    expect(searchSettings("claude", ITEMS).map((item) => item.id)).toEqual(["providers"]);
    expect(searchSettings("long lines", ITEMS).map((item) => item.id)).toEqual(["word-wrap"]);
    const spanish = (message: string | Msg) =>
      message === "Word wrap" ? "Ajuste de línea" : mSource(message);
    expect(searchSettings("ajuste", ITEMS, spanish).map((item) => item.id)).toEqual(["word-wrap"]);
    const sourceControlItems: ReadonlyArray<SettingsSearchItem> = [
      { id: "commit-style", title: "Commit style", to: "/settings/source-control" },
    ];
    for (const [section, nav] of [
      ["Versionshantering och ärenden", "Versioner och ärenden"],
      ["Page title", "Navigation: localized suffix"],
    ] as const) {
      const translate = (message: string | Msg) =>
        message === SETTINGS_NAV_LABELS["/settings/source-control"]
          ? nav
          : message === SETTINGS_SECTION_LABELS["/settings/source-control"]
            ? section
            : mSource(message);
      for (const query of [section, nav]) {
        expect(
          searchSettings(query, sourceControlItems, translate).map((item) => item.id),
          query,
        ).toEqual(["commit-style"]);
      }
    }
    for (const query of ["fallback", "fallback agent", "fallback model"]) {
      expect(searchSettings(query)[0]).toMatchObject({
        id: "fallback-model",
        to: "/settings/threads",
        scope: "environment-defaults",
      });
    }
  });

  // Fork: upstream's explicit nav groups replaced the label-derived nav and silently unlinked
  // the fork's Notifications and Queue pages (reconcile 54). Every labelled page is in the nav
  // unless it is deliberately hidden.
  it("lists every labelled settings page in the nav except the deliberately hidden ones", () => {
    // With secret providers and the MCP gateway enabled every group is listed, Secrets and Tools included.
    const hidden = new Set(["/settings/diagnostics"]);
    const navPaths = settingsNavGroups(true, true).flatMap((group) => group.paths);
    const missing = Object.keys(SETTINGS_SECTION_LABELS).filter(
      (path) => !hidden.has(path) && !navPaths.includes(path as (typeof navPaths)[number]),
    );
    expect(missing).toEqual([]);
  });

  // Otherwise the page shows a scope picker, and an unavailable scope replaces it (and its Web
  // Push switch) with a message.
  it("keeps the Notifications page out of the scope picker, like Queue", () => {
    expect(SETTINGS_DEVICE_ONLY_PATHS.has("/settings/notifications")).toBe(true);
    expect(SETTINGS_DEVICE_ONLY_PATHS.has("/settings/queue")).toBe(true);
  });
  it("shows the Tools page in nav and search only when an environment has the Labs MCP gateway on", () => {
    for (const enabled of [false, true]) {
      const navPaths = settingsNavGroups(false, enabled).flatMap((group) => group.paths);
      const searchPaths = searchSettings(
        "mcp",
        filterAvailableSettingsSearchItems({
          hasCloudPublicConfig: false,
          hasEnvironment: true,
          hasProviderSettingsEnvironment: true,
          canManageLocalBackend: false,
          isWslSettingsRowVisible: false,
          hasThreadAutoSettlement: false,
          hasAllowSpendingCredits: false,
          hasJiraTicketLinks: false,
          hasMcpGatewayEnvironment: enabled,
        }),
      ).map((item) => item.to);
      expect(navPaths.includes("/settings/tools")).toBe(enabled);
      expect(searchPaths.includes("/settings/tools")).toBe(enabled);
    }
  });

  it("finds settings by the section heading they sit under", () => {
    const ids = (query: string) => searchSettings(query).map((item) => item.id);
    expect(ids("creation")).toEqual(
      expect.arrayContaining([
        "storage-worktrees-location",
        "worktree-submodules",
        "start-from-origin",
      ]),
    );
    expect(ids("confirmations")).toEqual(
      expect.arrayContaining(["unpin-confirmation", "terminal-close-confirmation"]),
    );
    expect(ids("opening threads")).toEqual(["open-threads-at-last-user-message"]);
  });

  it("matches query words across fields and ranks the strongest result first", () => {
    expect(searchSettings("pairing remote", ITEMS).map((item) => item.id)).toEqual([
      "network-access",
    ]);
    expect(
      searchSettings("remote pairing")
        .slice(0, 2)
        .map((item) => item.id),
    ).toEqual(["network-access", "connections-environment"]);
  });

  it("hides settings whose controls are unavailable", () => {
    const available = filterAvailableSettingsSearchItems({
      hasCloudPublicConfig: false,
      hasEnvironment: false,
      hasProviderSettingsEnvironment: false,
      canManageLocalBackend: false,
      isWslSettingsRowVisible: false,
      hasThreadAutoSettlement: false,
      hasAllowSpendingCredits: false,
      hasJiraTicketLinks: false,
    });

    const gatedIds = new Set<string>([
      "follow-change-request-templates",
      "git-fetch-interval",
      "network-access",
      "publish-agent-activity",
      "provider-health-check-interval",
      "source-control-writer-model",
      "review-guide-model",
      "review-guide-instructions",
      "source-control-writing-style",
      "t3-connect",
      "hold-webhooks-while-offline",
      "tailscale-https",
      "wsl-backend",
      "auto-settle-inactive-threads",
      "auto-settle-merged-threads",
      "days-before-auto-settle",
      "linked-environments",
      "agent-feedback",
    ]);
    expect(available.map((item) => item.id).filter((id) => gatedIds.has(id))).toEqual([]);
  });

  it("hides the allow-spending-credits switch on servers without the capability", () => {
    const without = filterAvailableSettingsSearchItems({
      hasCloudPublicConfig: false,
      hasEnvironment: true,
      hasProviderSettingsEnvironment: true,
      canManageLocalBackend: false,
      isWslSettingsRowVisible: false,
      hasThreadAutoSettlement: true,
      hasAllowSpendingCredits: false,
      hasJiraTicketLinks: false,
    });
    const with_ = filterAvailableSettingsSearchItems({
      hasCloudPublicConfig: false,
      hasEnvironment: true,
      hasProviderSettingsEnvironment: true,
      canManageLocalBackend: false,
      isWslSettingsRowVisible: false,
      hasThreadAutoSettlement: true,
      hasAllowSpendingCredits: true,
      hasJiraTicketLinks: false,
    });
    // The silent-snap-back gate: an older server strips the unknown
    // `allowSpendingCredits` key from the patch, so an ungated row would accept the flip
    // and revert with no error — and here the direction it reverts to is "keep spending".
    expect(without.some((item) => item.id === "allow-spending-credits")).toBe(false);
    expect(with_.some((item) => item.id === "allow-spending-credits")).toBe(true);
  });

  it("shows Jira ticket links only when an environment supports them", () => {
    const base = {
      hasCloudPublicConfig: false,
      hasEnvironment: true,
      hasProviderSettingsEnvironment: true,
      canManageLocalBackend: false,
      isWslSettingsRowVisible: false,
      hasThreadAutoSettlement: true,
      hasAllowSpendingCredits: false,
    };
    expect(
      filterAvailableSettingsSearchItems({ ...base, hasJiraTicketLinks: false }).some(
        (item) => item.id === "jira-ticket-links",
      ),
    ).toBe(false);
    expect(
      filterAvailableSettingsSearchItems({ ...base, hasJiraTicketLinks: true }).some(
        (item) => item.id === "jira-ticket-links",
      ),
    ).toBe(true);
  });

  it("finds keybinding commands by label, command id, and default key", () => {
    expect(searchSettings("toggle sidebar")[0]?.id).toBe("keybinding-sidebar.toggle");
    expect(searchSettings("sidebar.toggle")[0]?.id).toBe("keybinding-sidebar.toggle");
    expect(searchSettings("mod+b")[0]?.id).toBe("keybinding-sidebar.toggle");
    expect(searchSettings("copy link")[0]).toMatchObject({
      id: "keybinding-thread.copyReference",
      to: "/settings/keybindings",
    });
  });

  it("opens Labs search results under All environments", () => {
    const labsItems = filterAvailableSettingsSearchItems({
      hasCloudPublicConfig: true,
      hasEnvironment: true,
      hasProviderSettingsEnvironment: true,
      canManageLocalBackend: true,
      isWslSettingsRowVisible: true,
      hasThreadAutoSettlement: true,
      hasAllowSpendingCredits: true,
      hasJiraTicketLinks: true,
      hasPrimaryEnvironment: true,
      managedTunnelActive: true,
      hasPeerLinkHost: true,
      hasFastWorktreeCheckoutEnvironment: true,
      hasAgentFeedbackEnvironment: true,
      hasTextGeneratorsEnvironment: true,
      hasSecretProvidersEnvironment: true,
      hasMcpGatewayEnvironment: true,
    }).filter((item) => item.to === "/settings/labs");

    const blockedInAllScope = labsItems
      .filter(
        (item) =>
          !isSettingsSearchScopeAvailable(getSettingsSearchTargetScope(item.id)!.scope, "all"),
      )
      .map((item) => item.id);

    expect(blockedInAllScope).toEqual(["worktree-fast-checkout"]);
  });

  it("opens commit and pull request writing targets from project and checkout scopes", () => {
    for (const id of ["source-control-writing-style", "follow-change-request-templates"]) {
      const scope = getSettingsSearchTargetScope(id)!.scope;
      expect(isSettingsSearchScopeAvailable(scope, "project")).toBe(true);
      expect(isSettingsSearchScopeAvailable(scope, "checkout")).toBe(true);
    }
  });
});

describe("settings search targets", () => {
  // FORK: the queue slots row is not scoped to a server selection.
  it("treats the queue slots row as reachable from every selection", () => {
    const setting = getSettingsSearchTargetScope("queue-slots")!;
    expect(setting).toMatchObject({ scope: null });
    expect(isSettingsSearchScopeAvailable(setting.scope, "project")).toBe(true);
  });
});

describe("notification settings search entries", () => {
  it("routes every notification category to the notifications tab", () => {
    for (const category of NOTIFICATION_CATEGORIES) {
      const [hit] = searchSettings(category.label);
      expect(hit).toMatchObject({ id: `notify-${category.key}`, to: "/settings/notifications" });
    }
  });

  it("keeps the relocated delivery rows pointing at their new home", () => {
    // These two rows moved out of General; their anchor ids are unchanged so
    // existing deep links keep working, but the section must follow the move.
    expect(searchSettings("task completion notifications")[0]).toMatchObject({
      id: "task-completion-notifications",
      to: "/settings/notifications",
    });
    expect(searchSettings("background notifications")[0]).toMatchObject({
      id: "background-notifications",
      to: "/settings/notifications",
    });
  });
});

describe("General panel catalog coverage", () => {
  // The General panel mounts some anchors itself (`searchableSetting`) and some
  // through a child that computes its own `SettingsSection id` - upstream's
  // `project-defaults` is the second kind, and grepping only the panel reports
  // it missing while the anchor is really there.
  const panelSource = NodeFS.readFileSync(new URL("./SettingsPanels.tsx", import.meta.url), "utf8");
  const generalPanelSources = [
    panelSource,
    // One level deep: the sibling components the panel mounts. Deeper nesting
    // would need a real render, which this coverage check deliberately is not.
    ...[...panelSource.matchAll(/from "\.\/([A-Za-z0-9_]+)"/g)]
      .map((match) => new URL(`./${match[1]}.tsx`, import.meta.url))
      .filter((url) => NodeFS.existsSync(url))
      .map((url) => NodeFS.readFileSync(url, "utf8")),
  ].join("\n");

  const anchorIsMounted = (id: string) =>
    generalPanelSources.includes(`searchableSetting("${id}")`) ||
    generalPanelSources.includes(`"${id}"`);

  it("mounts every General catalog entry in the General panel", () => {
    for (const item of SETTINGS_SEARCH_ITEMS.filter((item) => item.to === "/settings/general")) {
      expect(anchorIsMounted(item.id), item.id).toBe(true);
    }
  });

  it("reports an unmounted anchor as missing", () => {
    // Guards the guard: a substring search over two whole files matches a lot,
    // so prove it can still say no.
    expect(anchorIsMounted("not-a-real-settings-anchor")).toBe(false);
  });
});

describe("queue settings search", () => {
  it("routes the queue items to the Queue tab", () => {
    expect(SETTINGS_SECTION_LABELS["/settings/queue"]).toBe("Queue");
    for (const id of ["queue-slots", "queue-per-provider"]) {
      expect(SETTINGS_SEARCH_ITEMS.find((item) => item.id === id)).toMatchObject({
        to: "/settings/queue",
      });
    }
  });

  it("titles the queue items like the rows they land on", () => {
    const title = (id: string) => SETTINGS_SEARCH_ITEMS.find((item) => item.id === id)?.title;
    expect(title("queue-slots")).toBe("Active slots");
    expect(title("queue-per-provider")).toBe("Per provider");
  });
});
