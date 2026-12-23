import { describe, expect, it } from "vite-plus/test";

import {
  emptyHostAccountGroup,
  groupHostAccounts,
  hostAccountPickerState,
  newOverrideAccount,
  nextAccountRules,
  nextHostAccountChoices,
  withSavedRuleHosts,
} from "./SourceControlAccountSettings.logic";

describe("groupHostAccounts", () => {
  it("keeps gh's active login even when it is broken, and says it cannot be used", () => {
    const [group] = groupHostAccounts([
      { host: "github.com", account: "work", active: false, authenticated: true },
      { host: "github.com", account: "old", active: true, authenticated: false, error: "bad" },
    ]);
    expect(group).toMatchObject({ activeAccount: "old", activeUsable: false });
  });
});

describe("nextHostAccountChoices", () => {
  it("pins an account, keeps other hosts, and drops a host back on the CLI defaults", () => {
    const other = { "ghe.acme.test": { enabled: false } };
    const pinned = nextHostAccountChoices(other, "github.com", { account: "work" });
    expect(pinned).toEqual({ ...other, "github.com": { enabled: true, account: "work" } });

    const disabled = nextHostAccountChoices(pinned, "github.com", { enabled: false });
    expect(disabled["github.com"]).toEqual({ enabled: false, account: "work" });

    expect(
      nextHostAccountChoices(disabled, "github.com", { enabled: true, account: null }),
    ).toEqual(other);
  });
});

describe("hostAccountPickerState", () => {
  const group = {
    selectable: ["a", "b"],
    broken: [{ host: "github.com", account: "old", active: false, authenticated: false }],
    environmentVariable: null,
  };
  const state = (
    pin: string | undefined,
    overrides: { enabled?: boolean; savedToken?: boolean; environmentVariable?: string } = {},
  ) =>
    hostAccountPickerState({
      pin,
      enabled: overrides.enabled ?? true,
      savedToken: overrides.savedToken ?? false,
      group: { ...group, environmentVariable: overrides.environmentVariable ?? null },
    });

  it("selects per folder with no pin and the pin when gh holds it", () => {
    expect(state(undefined)).toEqual({ pinProblem: null, warning: null, override: null });
    expect(state("b")).toEqual({ pinProblem: null, warning: null, override: null });
  });

  it("tells a signed-out pin from one gh holds but GitHub rejects", () => {
    expect(state("gone")).toEqual({
      pinProblem: "signedOut",
      warning: "signedOut",
      override: null,
    });
    expect(state("old")).toEqual({ pinProblem: "broken", warning: "broken", override: null });
  });

  it("warns about the pin only when it is what requests use", () => {
    expect(state("gone", { enabled: false })).toEqual({
      pinProblem: "signedOut",
      warning: null,
      override: null,
    });
    expect(state("old", { environmentVariable: "GH_TOKEN" })).toEqual({
      pinProblem: "broken",
      warning: null,
      override: "environment",
    });
    expect(state("gone", { savedToken: true })).toEqual({
      pinProblem: "signedOut",
      warning: null,
      override: "savedToken",
    });
  });

  it("names no override for a host turned off", () => {
    expect(state("b", { enabled: false, environmentVariable: "GH_TOKEN" }).override).toBeNull();
    expect(state("b", { enabled: false, savedToken: true }).override).toBeNull();
  });

  it("names a saved token over GH_TOKEN, since the saved token is used first", () => {
    expect(state(undefined, { savedToken: true, environmentVariable: "GH_TOKEN" }).override).toBe(
      "savedToken",
    );
  });
});

describe("account rules", () => {
  it("keeps owner and repository rules through a host change, and drops the host once all go", () => {
    const owners = nextAccountRules(undefined, "Acme", "work");
    const repositories = nextAccountRules(undefined, "Acme/Handbook", "docs");
    const ruled = nextHostAccountChoices(
      nextHostAccountChoices({}, "github.com", { owners }),
      "github.com",
      { repositories },
    );
    const pinned = nextHostAccountChoices(ruled, "github.com", { account: "personal" });
    expect(pinned).toEqual({
      "github.com": {
        enabled: true,
        account: "personal",
        owners: { acme: "work" },
        repositories: { "acme/handbook": "docs" },
      },
    });

    const cleared = nextHostAccountChoices(pinned, "github.com", {
      account: null,
      owners: nextAccountRules(owners, "acme", null),
      repositories: nextAccountRules(repositories, "acme/handbook", null),
    });
    expect(cleared).toEqual({});
  });

  it("starts a new override on a login other than the one it reads as now", () => {
    const group = {
      ...emptyHostAccountGroup("github.com"),
      activeAccount: "personal",
      selectable: ["personal", "work"],
    };
    const choice = { enabled: true, owners: { acme: "work" } };
    expect(newOverrideAccount(group, choice, "owner", "other")).toBe("work");
    expect(newOverrideAccount(group, choice, "repository", "acme/web")).toBe("personal");
  });
});

describe("withSavedRuleHosts", () => {
  it("keeps a host gh no longer lists while it has rules, so they can be cleared", () => {
    const discovered = [{ ...emptyHostAccountGroup("github.com"), selectable: ["personal"] }];
    expect(
      withSavedRuleHosts(discovered, {
        "github.com": { enabled: true, owners: { acme: "work" } },
        "ghe.acme.test": { enabled: true, repositories: { "acme/web": "work" } },
        "ghe.other.test": { enabled: true, account: "pinned" },
      }).map((group) => group.host),
    ).toEqual(["github.com", "ghe.acme.test"]);
  });
});
