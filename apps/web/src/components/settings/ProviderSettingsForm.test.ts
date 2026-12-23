import { describe, expect, it } from "vite-plus/test";
import {
  CLAUDE_OUTPUT_STYLES,
  makeProviderSettingsSchema,
  ProviderDriverKind,
  SettingsSecretValue,
  TrimmedString,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";

import { providerClients } from "./providerDriverMeta";
import {
  deriveProviderSettingsFields,
  nextProviderConfigWithFieldValue,
  reconcileRowsDraft,
  seedRowsDraft,
  selectedOptionValue,
  toCommandArgumentRows,
} from "./ProviderSettingsForm";

describe("ProviderSettingsForm helpers", () => {
  it("links the Bitbucket API token description to token creation with the required scopes", () => {
    const settingsSchema = sourceControlClients.get("bitbucket").settings;
    if (settingsSchema === undefined) throw new Error("Bitbucket has no settings schema");
    const field = deriveProviderSettingsFields({ settingsSchema }).find(
      (candidate) => candidate.key === "apiToken",
    );
    const link = field?.descriptionLink;
    if (link === undefined) throw new Error("The API token description has no creation link");
    const url = new URL(link.href);

    expect(field).toMatchObject({
      control: "password",
      secret: true,
      description: "Reaches every repository your Atlassian account can.",
    });
    expect(link.label).toBe("Create an API token");
    expect(`${url.origin}${url.pathname}`).toBe(
      "https://id.atlassian.com/manage-profile/security/api-tokens",
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      autofillToken: "",
      appId: "bitbucket",
      expiryDays: "30",
      selectedScopes: JSON.stringify([
        "read:user:bitbucket",
        "read:workspace:bitbucket",
        "read:repository:bitbucket",
        "write:repository:bitbucket",
        "admin:repository:bitbucket",
        "read:pullrequest:bitbucket",
        "write:pullrequest:bitbucket",
        "read:pipeline:bitbucket",
        "write:pipeline:bitbucket",
      ]),
    });
  });

  it("keeps every masked field as a stored secret and offers a reference only where typed so", () => {
    const settingsSchema = makeProviderSettingsSchema({
      token: TrimmedString.pipe(
        Schema.annotateKey({ providerSettingsForm: { control: "password" } }),
      ),
      apiKey: SettingsSecretValue,
    });

    expect(
      deriveProviderSettingsFields({ settingsSchema }).map(
        ({ key, secret, acceptsSecretReference }) => ({ key, secret, acceptsSecretReference }),
      ),
    ).toEqual([
      { key: "token", secret: true, acceptsSecretReference: undefined },
      { key: "apiKey", secret: true, acceptsSecretReference: true },
    ]);
  });

  it("offers the output style as a closed set of choices", () => {
    const claude = providerClients.get(ProviderDriverKind.make("claudeAgent"));
    expect(claude).toBeDefined();

    // The key list above would pass on a field whose options never reached the
    // renderer, which is exactly how `folder` behaves today. The renderer
    // branches on `options` being present, so that is what has to be asserted.
    const outputStyle = deriveProviderSettingsFields(claude!).find(
      (field) => field.key === "outputStyle",
    );
    expect(outputStyle?.options?.map((option) => option.value)).toEqual([
      "",
      ...CLAUDE_OUTPUT_STYLES,
    ]);
    expect(outputStyle?.options?.map((option) => option.label)).toEqual([
      "Use ~/.claude/settings.json",
      ...CLAUDE_OUTPUT_STYLES,
    ]);
    expect(outputStyle?.clearWhenEmpty).toBe("omit");
  });

  it("shows the empty choice for a stored value that is not on the list", () => {
    const claude = providerClients.get(ProviderDriverKind.make("claudeAgent"));
    const outputStyle = deriveProviderSettingsFields(claude!).find(
      (field) => field.key === "outputStyle",
    );
    expect(outputStyle).toBeDefined();

    // The config blob is `Schema.Unknown`, so a hand-edited file or one written
    // by a build with more choices can hold a value this build does not offer.
    // The dropdown shows the clear row for that, which for `outputStyle` is what
    // the driver will do: `catchDecoding` recovers an unreadable value at spawn.
    expect(selectedOptionValue({ outputStyle: "Explanatory" }, outputStyle!)).toBe("Explanatory");
    expect(selectedOptionValue({ outputStyle: "Creative" }, outputStyle!)).toBe("");
    expect(selectedOptionValue({}, outputStyle!)).toBe("");
    // Matched on value, not label. The empty row is the only option whose label
    // differs from its value, so it is the only case that can tell them apart.
    expect(selectedOptionValue({ outputStyle: "Use ~/.claude/settings.json" }, outputStyle!)).toBe(
      "",
    );
  });

  it("writes a chosen style and omits the key for the clear row, for both select fields", () => {
    const claude = providerClients.get(ProviderDriverKind.make("claudeAgent"));
    const outputStyle = deriveProviderSettingsFields(claude!).find(
      (field) => field.key === "outputStyle",
    )!;
    // The dropdown maps "picked the first row" to "" before calling this, so the
    // first row and an explicit "" both omit the key.
    expect(
      nextProviderConfigWithFieldValue({ binaryPath: "claude" }, outputStyle, "Concise"),
    ).toEqual({ binaryPath: "claude", outputStyle: "Concise" });
    expect(
      nextProviderConfigWithFieldValue(
        { binaryPath: "claude", outputStyle: "Concise" },
        outputStyle,
        "",
      ),
    ).toEqual({ binaryPath: "claude" });

    const antigravity = providerClients.get(ProviderDriverKind.make("antigravity"));
    const authMethod = deriveProviderSettingsFields(antigravity!).find(
      (field) => field.key === "authMethod",
    )!;
    expect(authMethod.options?.[0]?.value).not.toBe("");
    // An all-empty config collapses to no config at all.
    expect(nextProviderConfigWithFieldValue({}, authMethod, "")).toBeUndefined();
    expect(nextProviderConfigWithFieldValue({}, authMethod, authMethod.options![1]!.value)).toEqual(
      { authMethod: authMethod.options![1]!.value },
    );
  });

  it("preserves unknown config keys while omitting empty configurable fields", () => {
    const opencode = providerClients.get(ProviderDriverKind.make("opencode"));
    expect(opencode).toBeDefined();

    const serverUrl = deriveProviderSettingsFields(opencode!).find(
      (field) => field.key === "serverUrl",
    );
    expect(serverUrl).toBeDefined();

    const next = nextProviderConfigWithFieldValue(
      { forkOwned: 1, serverUrl: "http://127.0.0.1:4096" },
      serverUrl!,
      "",
    );

    expect(next).toEqual({ forkOwned: 1 });
  });

  it("does not store a text value its field's schema rejects", () => {
    const claude = providerClients.get(ProviderDriverKind.make("claudeAgent"));
    expect(claude).toBeDefined();
    const autoCompactWindow = deriveProviderSettingsFields(claude!).find(
      (field) => field.key === "autoCompactWindow",
    );
    expect(autoCompactWindow).toBeDefined();

    for (const invalid of ["300k", "50000"]) {
      expect(
        nextProviderConfigWithFieldValue({ launchArgs: "--x" }, autoCompactWindow!, invalid),
      ).toEqual({ launchArgs: "--x" });
    }
    expect(
      nextProviderConfigWithFieldValue({ launchArgs: "--x" }, autoCompactWindow!, "300000"),
    ).toEqual({ launchArgs: "--x", autoCompactWindow: "300000" });
  });
});

describe("reconcileRowsDraft", () => {
  let nextId = 0;
  const toRows = (values: ReadonlyArray<string>) =>
    values.map((value) => ({ id: nextId++, value }));
  const equal = (left: ReadonlyArray<string>, right: ReadonlyArray<string>) =>
    left.length === right.length && left.every((value, index) => value === right[index]);

  it("keeps row ids when the published value echoes back", () => {
    const seeded = seedRowsDraft(["a"], toRows);
    const edited = { rows: [...seeded.rows, { id: 99, value: "" }], seen: seeded.seen };
    const draft = { ...edited, lastPublished: ["a", ""] };
    const next = reconcileRowsDraft(draft, ["a", ""], equal, toRows);
    expect(next.rows).toBe(draft.rows);
    expect(next.seen).toEqual(["a", ""]);
    expect(next.lastPublished).toBeUndefined();
  });

  it("reseeds rows when the value changes from outside", () => {
    const draft = { ...seedRowsDraft(["a"], toRows), lastPublished: ["b"] };
    const next = reconcileRowsDraft(draft, ["c"], equal, toRows);
    expect(next.rows.map((row) => row.value)).toEqual(["c"]);
    expect(next.lastPublished).toBeUndefined();
  });
});

describe("toCommandArgumentRows", () => {
  it("keeps row ids across an outside edit unless a duplicate value lost a copy", () => {
    const rows = toCommandArgumentRows(["--a", "--b", "--x", "--x"]);
    const ids = rows.map((row) => row.id);

    expect(toCommandArgumentRows(["--b", "--x", "--x"], rows).map((row) => row.id)).toEqual(
      ids.slice(1),
    );
    const afterDuplicateRemoved = toCommandArgumentRows(["--a", "--b", "--x"], rows);
    expect(afterDuplicateRemoved.map((row) => row.id).slice(0, 2)).toEqual(ids.slice(0, 2));
    expect(ids).not.toContain(afterDuplicateRemoved[2]!.id);
  });
});
