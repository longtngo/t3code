import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Redacted from "effect/Redacted";
import { HttpClient } from "effect/http";
import { ChildProcessSpawner } from "effect/process";
import * as TestClock from "effect/testing/TestClock";

import {
  DEFAULT_SERVER_SETTINGS,
  SecretProviderId,
  SecretProviderKind,
  VcsProcessTimeoutError,
} from "@t3tools/contracts";
import * as SourceControlHost from "@t3tools/source-control-core/server/SourceControlHost";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";
import * as GitHubCredentials from "./GitHubCredentials.ts";

const TOKEN_VARIABLES = [
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GH_ENTERPRISE_TOKEN",
  "GITHUB_ENTERPRISE_TOKEN",
] as const;

const ENTERPRISE_TOKEN_VARIABLES = ["GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"] as const;

/** Settings keep `enabled` explicit; a host the test leaves it off is enabled. */
type HostChoice = {
  readonly account?: string;
  readonly enabled?: boolean;
  readonly owners?: Record<string, string>;
  readonly repositories?: Record<string, string>;
};

const hostSettings = (hosts: Record<string, HostChoice>) =>
  Object.fromEntries(
    Object.entries(hosts).map(([host, choice]) => [host, { enabled: true, ...choice }]),
  );

/** What git's credential helpers answer for a folder: output, or a run that never finishes. */
type FillAnswer =
  | { readonly stdout: string; readonly stderr?: string; readonly exitCode?: number }
  | "hang";

function harness(
  hosts: Record<string, HostChoice> = {},
  signedOut: ReadonlyArray<string> = [],
  tokens: Record<string, string> = {},
  fills: Record<string, FillAnswer> = {},
  /** `activeSignedOut`: gh holds no active login. `stored`: what `gh auth status` lists. */
  options: {
    readonly activeSignedOut?: boolean;
    readonly stored?: ReadonlyArray<string>;
    /** How many `gh auth status` runs fail (the spawn dies) before one succeeds. */
    readonly statusFailures?: number;
    /** gh's active login, as `gh config get user` names it; `null` when it names none. */
    readonly activeLogin?: string | null;
    /** The `gh auth token` run dies with a timeout, as a hung gh does, or rejects a flag. */
    readonly tokenFailure?: "timeout" | "--hostname" | "--user";
    /** gh's active login from its first unnamed token read on, for one that switched meanwhile. */
    readonly loginAtDefaultLookup?: string;
  } = {},
) {
  let statusFailures = options.statusFailures ?? 0;
  const { tokenFailure } = options;
  let activeLogin =
    options.activeLogin !== undefined
      ? options.activeLogin
      : options.activeSignedOut === true
        ? null
        : "personal";
  const loginAtDefaultLookup = options.loginAtDefaultLookup ?? activeLogin;
  const calls: Array<ReadonlyArray<string>> = [];
  const gitCalls: Array<SourceControlHost.SourceControlProcessInput> = [];
  const ghCalls: Array<SourceControlHost.SourceControlProcessInput> = [];
  const answer: SourceControlHost.SourceControlHost["Service"]["process"]["run"] = (input) => {
    if (input.command === "git") {
      gitCalls.push(input);
      const answer = fills[input.cwd] ?? { stdout: "", exitCode: 128 };
      if (answer === "hang") {
        // Honours timeoutMs the way the real runner does.
        return Effect.sleep("10 seconds").pipe(
          Effect.andThen(Effect.die("a hung helper finished")),
          Effect.timeoutOrElse({
            duration: input.timeoutMs ?? 0,
            orElse: () =>
              Effect.fail(
                new VcsProcessTimeoutError({
                  operation: input.operation,
                  command: input.command,
                  cwd: input.cwd,
                  timeoutMs: input.timeoutMs ?? 0,
                }),
              ),
          }),
        );
      }
      return Effect.succeed(
        TestSourceControlHost.processOutput(answer.stdout, {
          stderr: answer.stderr ?? "",
          exitCode: ChildProcessSpawner.ExitCode(answer.exitCode ?? 0),
        }),
      );
    }
    if (input.args[1] === "status" && statusFailures > 0) {
      statusFailures--;
      ghCalls.push(input);
      return Effect.fail(
        new VcsProcessTimeoutError({
          operation: input.operation,
          command: input.command,
          cwd: input.cwd,
          timeoutMs: input.timeoutMs ?? 0,
        }),
      );
    }
    return Effect.sync(() => {
      calls.push(input.args);
      ghCalls.push(input);
      if (input.args[0] === "config") {
        return {
          exitCode: ChildProcessSpawner.ExitCode(0),
          stdout: activeLogin === null ? "" : `${activeLogin}\n`,
          stderr: "",
          stdoutTruncated: false,
          stderrTruncated: false,
        };
      }
      if (input.args[1] === "status") {
        const logins = (options.stored ?? []).map((login) => ({
          state: "success",
          active: false,
          host: "github.com",
          login,
          tokenSource: "keyring",
          gitProtocol: "https",
        }));
        return {
          exitCode: ChildProcessSpawner.ExitCode(0),
          stdout: JSON.stringify({ hosts: { "github.com": logins } }),
          stderr: "",
          stdoutTruncated: false,
          stderrTruncated: false,
        };
      }
      if (tokenFailure && input.args.includes(tokenFailure)) {
        expect(input.allowNonZeroExit).toBe(true);
        return {
          exitCode: ChildProcessSpawner.ExitCode(1),
          stdout: "",
          stderr: `unknown flag: ${tokenFailure}\n\nUsage:  gh auth <command> [flags]\n`,
          stdoutTruncated: false,
          stderrTruncated: false,
        };
      }
      if (!input.args.includes("--user")) activeLogin = loginAtDefaultLookup;
      const user = input.args[input.args.indexOf("--user") + 1];
      const missing = input.args.includes("--user")
        ? user !== undefined && signedOut.includes(user)
        : options.activeSignedOut === true;
      if (missing) {
        return {
          exitCode: ChildProcessSpawner.ExitCode(1),
          stdout: "",
          stderr: "no oauth token found",
          stdoutTruncated: false,
          stderrTruncated: false,
        };
      }
      // gh hands the enterprise variables to every host but github.com.
      const fromEnterpriseEnv = input.args.includes("github.com")
        ? undefined
        : ENTERPRISE_TOKEN_VARIABLES.map(
            (name) =>
              (input.env !== undefined && name in input.env ? input.env : process.env)[name],
          ).find(Boolean);
      if (fromEnterpriseEnv !== undefined) {
        return {
          exitCode: ChildProcessSpawner.ExitCode(0),
          stdout: `${fromEnterpriseEnv}\n`,
          stderr: "",
          stdoutTruncated: false,
          stderrTruncated: false,
        };
      }
      return {
        exitCode: ChildProcessSpawner.ExitCode(0),
        // The active login's token is the one gh hands over when no login is named.
        stdout:
          !input.args.includes("--user") || user === activeLogin
            ? "active-token\n"
            : `token-for-${user}\n`,
        stderr: "",
        stdoutTruncated: false,
        stderrTruncated: false,
      };
    });
  };
  const settingsReads = { count: 0 };
  // Counts every settings read the service makes.
  const countedHost = Layer.effect(
    SourceControlHost.SourceControlHost,
    Effect.map(Effect.service(SourceControlHost.SourceControlHost), (host) => ({
      ...host,
      settings: {
        ...host.settings,
        get: Effect.sync(() => settingsReads.count++).pipe(Effect.andThen(host.settings.get)),
        // Credentials read settings with their secrets resolved.
        getWithSecrets: (kind) =>
          Effect.sync(() => settingsReads.count++).pipe(
            Effect.andThen(host.settings.getWithSecrets(kind)),
          ),
      },
    })),
  );
  const run: typeof answer = (input) =>
    tokenFailure === "timeout" && input.command === "gh" && input.args[1] === "token"
      ? Effect.sync(() => {
          calls.push(input.args);
          ghCalls.push(input);
        }).pipe(
          Effect.andThen(
            Effect.fail(
              new VcsProcessTimeoutError({
                operation: input.operation,
                command: "gh",
                cwd: "/",
                timeoutMs: 10_000,
              }),
            ),
          ),
        )
      : answer(input);
  const layer = GitHubCredentials.layer.pipe(
    Layer.provide(countedHost),
    Layer.provideMerge(
      TestSourceControlHost.layer({
        settings: applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
          sourceControlHosts: { github: { hosts: hostSettings(hosts), tokens } },
        }),
        process: { run },
      }),
    ),
    Layer.provide(NodeCrypto.layer),
    Layer.provide(FileSystem.layerNoop({})),
    Layer.provide(
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) => Effect.die(`Unexpected request to ${request.url}`)),
      ),
    ),
  );
  return { layer, calls, gitCalls, ghCalls, settingsReads };
}

/** What finding the active login asks gh. */
const activeCalls = (host: string) => [
  ["config", "get", "user", "--host", host],
  ["auth", "token", "--hostname", host],
  ["config", "get", "user", "--host", host],
];
const userCall = (user: string) => ["auth", "token", "--hostname", "github.com", "--user", user];

/** Every log message a test's effect writes. */
const capturingLogs = () => {
  const messages: Array<string> = [];
  const logger = Logger.make(({ message }) => {
    messages.push(Array.isArray(message) ? message.join(" ") : String(message));
  });
  return { messages, layer: Logger.layer([logger]) };
};

describe("GitHubCredentials", () => {
  beforeEach(() => {
    for (const name of TOKEN_VARIABLES) vi.stubEnv(name, "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.effect("asks gh for the active login when Settings pin nothing", () => {
    const { layer, calls } = harness();
    return Effect.gen(function* () {
      const credentials = yield* GitHubCredentials.GitHubCredentials;
      const credential = yield* credentials.get("GitHub.com", null, null);
      expect(Redacted.value(credential.token)).toBe("active-token");
      // gh is asked for its active login before and after, so the name belongs to the token.
      expect(calls).toEqual(activeCalls("github.com"));
    }).pipe(Effect.provide(layer));
  });

  it.effect("reads settings once per request", () => {
    const { layer, settingsReads } = harness({ "github.com": { account: "work" } });
    return Effect.gen(function* () {
      const credentials = yield* GitHubCredentials.GitHubCredentials;
      yield* credentials.get("github.com", "/x", null);
      expect(settingsReads.count).toBe(1);
    }).pipe(Effect.provide(layer));
  });

  it.effect("never hands gh an environment token for a host it is not for", () => {
    vi.stubEnv("GH_ENTERPRISE_TOKEN", "enterprise-token");
    vi.stubEnv("GH_HOST", "ghe.example.com");
    const { layer, ghCalls } = harness();
    return Effect.gen(function* () {
      const credentials = yield* GitHubCredentials.GitHubCredentials;
      const credential = yield* credentials.get("evil.example.com", null, null);
      expect(Redacted.value(credential.token)).toBe("active-token");
      // The config read hands over no token; the token read blanks every token variable.
      expect(ghCalls.map((call) => call.args)).toEqual(activeCalls("evil.example.com"));
      for (const name of TOKEN_VARIABLES) {
        expect(Object.hasOwn(ghCalls[1]?.env ?? {}, name)).toBe(true);
        expect(ghCalls[1]?.env?.[name]).toBe("");
      }
    }).pipe(Effect.provide(layer));
  });

  it.effect("passes --user for an account pinned in Settings", () => {
    const { layer, calls } = harness({ "github.com": { account: "work" } });
    return Effect.gen(function* () {
      const credentials = yield* GitHubCredentials.GitHubCredentials;
      const credential = yield* credentials.get("github.com", null, null);
      expect(Redacted.value(credential.token)).toBe("token-for-work");
      expect(calls).toEqual([["auth", "token", "--hostname", "github.com", "--user", "work"]]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("fails a host turned off in Settings without asking gh", () => {
    const { layer, calls } = harness({ "github.com": { enabled: false } });
    return Effect.gen(function* () {
      const credentials = yield* GitHubCredentials.GitHubCredentials;
      const error = yield* Effect.flip(credentials.get("github.com", null, null));
      expect(error._tag).toBe("GitHubHostDisabledError");
      expect(error.message).toBe(
        "GitHub host github.com is turned off in Settings → Source control & issues.",
      );
      expect(calls).toEqual([]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("lets an environment token win over a pinned account, as gh does", () => {
    vi.stubEnv("GH_TOKEN", "from-env");
    const { layer, calls } = harness({ "github.com": { account: "work" } });
    return Effect.gen(function* () {
      const credentials = yield* GitHubCredentials.GitHubCredentials;
      const credential = yield* credentials.get("github.com", null, null);
      expect(Redacted.value(credential.token)).toBe("from-env");
      expect(credential.source).toBe("env");
      expect(calls).toEqual([]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("picks up a changed account on the next request without a restart", () => {
    const { layer, calls } = harness();
    return Effect.gen(function* () {
      const credentials = yield* GitHubCredentials.GitHubCredentials;
      const settings = yield* TestSourceControlHost.TestSourceControlHostSettings;
      const active = yield* credentials.get("github.com", null, null);
      expect(Redacted.value(active.token)).toBe("active-token");
      expect(calls.filter((args) => args[0] === "auth")).toEqual([
        ["auth", "token", "--hostname", "github.com"],
      ]);
      // gh names its active login, so an error can say whose token was refused.
      expect(active.account).toBe("personal");
      expect(GitHubCredentials.credentialAccessHint(active)).toContain(
        "the gh account personal for github.com",
      );

      yield* settings.update({
        sourceControlHosts: {
          github: { hosts: { "github.com": { account: "work", enabled: true } } },
        },
      });
      const picked = yield* credentials.get("github.com", null, null);
      expect(Redacted.value(picked.token)).toBe("token-for-work");
      expect(picked.account).toBe("work");
      const hint = GitHubCredentials.credentialAccessHint(picked);
      expect(hint).toContain("the gh account work for github.com");
      expect(hint).not.toContain(Redacted.value(picked.token));

      yield* settings.update({
        sourceControlHosts: { github: { hosts: { "github.com": { enabled: false } } } },
      });
      expect((yield* Effect.flip(credentials.get("github.com", null, null)))._tag).toBe(
        "GitHubHostDisabledError",
      );

      yield* settings.update({ sourceControlHosts: { github: { hosts: {} } } });
      expect(Redacted.value((yield* credentials.get("github.com", null, null)).token)).toBe(
        "active-token",
      );
      expect(calls).toHaveLength(4);
    }).pipe(Effect.provide(layer));
  });

  it.effect(
    "resolves repository, owner, host and active credentials in order, skipping stale rules",
    () => {
      const { layer } = harness(
        {
          "github.com": {
            account: "personal",
            owners: { acme: "work", departed: "gone", same: "personal" },
            repositories: { "acme/handbook": "docs", "acme/legacy": "gone" },
          },
          "ghe.example.test": { account: "gone", owners: { acme: "gone" } },
        },
        ["gone"],
        {},
        {},
        { activeLogin: "me" },
      );
      return Effect.gen(function* () {
        const credentials = yield* GitHubCredentials.GitHubCredentials;
        const tokenFor = (host: string, repository: string) =>
          credentials
            .get(host, null, repository)
            .pipe(Effect.map((credential) => Redacted.value(credential.token)));
        expect(yield* tokenFor("GitHub.com", "Acme/Handbook")).toBe("token-for-docs");
        expect(yield* tokenFor("github.com", "acme/web")).toBe("token-for-work");
        expect(yield* tokenFor("github.com", "acme/legacy")).toBe("token-for-work");
        expect(yield* tokenFor("github.com", "departed/web")).toBe("token-for-personal");
        expect(yield* tokenFor("github.com", "other/web")).toBe("token-for-personal");
        expect(yield* tokenFor("github.com", "constructor/repo")).toBe("token-for-personal");
        expect(yield* tokenFor("ghe.example.test", "acme/web")).toBe("active-token");
        // A rule is the reason a login acts, even one naming the host's own login.
        const ruledFor = (repository: string) =>
          credentials
            .get("github.com", null, repository)
            .pipe(Effect.map((held) => held.ruled === true));
        expect(yield* ruledFor("acme/web")).toBe(true);
        expect(yield* ruledFor("departed/web")).toBe(false);
        expect(yield* ruledFor("other/web")).toBe(false);
        expect(yield* ruledFor("same/web")).toBe(true);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("recommends updating gh when auth token rejects --hostname", () => {
    const { layer } = harness({}, [], {}, {}, { tokenFailure: "--hostname" });
    return Effect.gen(function* () {
      const credentials = yield* GitHubCredentials.GitHubCredentials;
      const error = yield* Effect.flip(credentials.get("github.com", null, null));
      expect(error._tag).toBe("GitHubCliOutdatedError");
      expect(error.message).toMatch(/update|upgrade/i);
    }).pipe(Effect.provide(layer));
  });

  it.effect("uses the active login when gh rejects --user for a repository rule", () => {
    const { layer } = harness(
      { "github.com": { repositories: { "acme/web": "work" } } },
      [],
      {},
      {},
      { tokenFailure: "--user" },
    );
    return Effect.gen(function* () {
      const credentials = yield* GitHubCredentials.GitHubCredentials;
      const credential = yield* credentials.get("github.com", null, "acme/web");
      expect(Redacted.value(credential.token)).toBe("active-token");
      expect(credential.account).toBe("personal");
      expect(credential.ruled).toBeUndefined();
    }).pipe(Effect.provide(layer));
  });

  it.effect("falls back to the active login when the pinned one is no longer signed in", () => {
    const { layer, calls } = harness({ "github.com": { account: "gone" } }, ["gone"]);
    return Effect.gen(function* () {
      const credentials = yield* GitHubCredentials.GitHubCredentials;
      const credential = yield* credentials.get("github.com", null, null);
      expect(Redacted.value(credential.token)).toBe("active-token");
      // The active login served the token, so the pinned one must not be reported as used.
      expect(credential.account).toBe("personal");
      expect(calls).toEqual([
        ["auth", "token", "--hostname", "github.com", "--user", "gone"],
        ["config", "get", "user", "--host", "github.com"],
        ["auth", "token", "--hostname", "github.com"],
        ["config", "get", "user", "--host", "github.com"],
      ]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("does not attribute a fallback token to a rule if gh switches accounts", () => {
    const { layer } = harness(
      { "github.com": { owners: { acme: "work" } } },
      ["work"],
      {},
      {},
      { activeLogin: "work", loginAtDefaultLookup: "personal" },
    );
    return Effect.gen(function* () {
      const credentials = yield* GitHubCredentials.GitHubCredentials;
      const credential = yield* credentials.get("github.com", null, "acme/web");
      expect(Redacted.value(credential.token)).toBe("active-token");
      expect(credential.account).toBeUndefined();
      expect(credential.ruled).toBeUndefined();
    }).pipe(Effect.provide(layer));
  });

  it.effect.each(["active-token", "ghp_0123456789abcdefghijklmnopqrstuvwxyz"])(
    "hands over the token without a name when gh answers %s for its active login",
    (answer) => {
      const { layer } = harness({}, [], {}, {}, { activeLogin: answer });
      return Effect.gen(function* () {
        const credentials = yield* GitHubCredentials.GitHubCredentials;
        const credential = yield* credentials.get("github.com", null, null);
        expect(credential.account).toBeUndefined();
        expect(GitHubCredentials.credentialAccessHint(credential)).toContain(
          "the active gh account for github.com",
        );
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("remembers a gh that timed out, so the next readers do not each wait on it", () => {
    const { layer, calls } = harness({}, [], {}, {}, { tokenFailure: "timeout" });
    const tokenRuns = () => calls.filter((args) => args[1] === "token").length;
    return Effect.gen(function* () {
      const credentials = yield* GitHubCredentials.GitHubCredentials;
      for (let i = 0; i < 3; i++) {
        const error = yield* Effect.flip(credentials.get("github.com", null, null));
        expect(error._tag).toBe("GitHubCliTimeoutError");
      }
      expect(tokenRuns()).toBe(1);

      yield* TestClock.adjust("10 seconds");
      yield* Effect.flip(credentials.get("github.com", null, null));
      expect(tokenRuns()).toBe(2);
    }).pipe(Effect.provide(layer));
  });

  it.effect("uses a token saved in Settings before GH_TOKEN and gh", () => {
    vi.stubEnv("GH_TOKEN", "env-token");
    const { layer, calls } = harness({}, [], { "github.com": "saved-token" });
    return Effect.gen(function* () {
      const credentials = yield* GitHubCredentials.GitHubCredentials;
      const settings = yield* TestSourceControlHost.TestSourceControlHostSettings;
      const credential = yield* credentials.get("github.com", null, null);
      expect(Redacted.value(credential.token)).toBe("saved-token");
      expect(credential.source).toBe("settings");

      // A reference left in place by getWithSecrets is one its secret provider could not read.
      yield* settings.update({
        secretProviders: {
          [SecretProviderId.make("vault")]: {
            kind: SecretProviderKind.make("one_password"),
            label: "Work vault",
            config: {},
          },
        },
        sourceControlHosts: {
          github: {
            tokens: {
              "github.com": { provider: SecretProviderId.make("vault"), reference: "gh#token" },
            },
          },
        },
      });
      const error = yield* Effect.flip(credentials.get("github.com", null, null));
      expect(error._tag).toBe("SettingsSecretUnresolvedError");
      expect(error.message).toContain('"Work vault"');
      expect(calls).toEqual([]);
    }).pipe(Effect.provide(layer));
  });

  describe("folder account", () => {
    const alice = { stdout: "protocol=https\nhost=github.com\nusername=alice\npassword=pw\n" };

    it.effect("uses the account git's config names for the folder", () => {
      const { layer, calls } = harness({}, [], {}, { "/x": alice });
      return Effect.gen(function* () {
        const credentials = yield* GitHubCredentials.GitHubCredentials;
        const credential = yield* credentials.get("github.com", "/x", null);
        expect(Redacted.value(credential.token)).toBe("token-for-alice");
        expect(credential.source).toBe("folder");
        expect(credential.account).toBe("alice");
        expect(calls).toEqual([userCall("alice")]);
      }).pipe(Effect.provide(layer));
    });

    it.effect("asks git without prompts, outside any inherited repository", () => {
      const { layer, gitCalls } = harness({}, [], {}, { "/x": alice });
      return Effect.gen(function* () {
        const credentials = yield* GitHubCredentials.GitHubCredentials;
        yield* credentials.get("github.com", "/x", null);
        expect(gitCalls).toHaveLength(1);
        const call = gitCalls[0]!;
        expect(call.args).toEqual([
          "-c",
          "credential.interactive=never",
          "-C",
          "/x",
          "credential",
          "fill",
        ]);
        expect(call.cwd).toBe("/x");
        expect(call.stdin).toBe("protocol=https\nhost=github.com\n\n");
        expect(call.timeoutMs).toBe(2_000);
        expect(call.env).toMatchObject(SourceControlHost.GIT_REMOTE_PROMPT_ENV);
        for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR"]) {
          expect(Object.hasOwn(call.env ?? {}, name)).toBe(true);
          expect(call.env?.[name]).toBeUndefined();
        }
      }).pipe(Effect.provide(layer));
    });

    it.effect(
      "never runs git when a saved token, an environment token, or no folder decides",
      () => {
        return Effect.gen(function* () {
          const saved = harness({}, [], { "github.com": "saved-token" }, { "/x": alice });
          const fromSaved = yield* GitHubCredentials.GitHubCredentials.pipe(
            Effect.flatMap((credentials) => credentials.get("github.com", "/x", null)),
            Effect.provide(saved.layer),
          );
          expect(fromSaved.source).toBe("settings");
          expect([saved.calls, saved.gitCalls]).toEqual([[], []]);

          const unscoped = harness({}, [], {}, { "/x": alice });
          const fromActive = yield* GitHubCredentials.GitHubCredentials.pipe(
            Effect.flatMap((credentials) => credentials.get("github.com", null, null)),
            Effect.provide(unscoped.layer),
          );
          expect(Redacted.value(fromActive.token)).toBe("active-token");
          expect(unscoped.gitCalls).toEqual([]);

          vi.stubEnv("GH_TOKEN", "from-env");
          const env = harness({}, [], {}, { "/x": alice });
          const fromEnv = yield* GitHubCredentials.GitHubCredentials.pipe(
            Effect.flatMap((credentials) => credentials.get("github.com", "/x", null)),
            Effect.provide(env.layer),
          );
          expect(fromEnv.source).toBe("env");
          expect([env.calls, env.gitCalls]).toEqual([[], []]);
        });
      },
    );

    it.effect("lets an account pinned in Settings outrank the folder's", () => {
      const { layer, calls, gitCalls } = harness(
        { "github.com": { account: "work" } },
        [],
        {},
        { "/x": alice },
      );
      return Effect.gen(function* () {
        const credentials = yield* GitHubCredentials.GitHubCredentials;
        const credential = yield* credentials.get("github.com", "/x", null);
        expect(credential.source).toBe("gh");
        expect(credential.account).toBe("work");
        expect(calls).toEqual([userCall("work")]);
        expect(gitCalls).toEqual([]);
      }).pipe(Effect.provide(layer));
    });

    it.effect("lets an owner rule outrank the folder's account, for that owner alone", () => {
      const { layer, calls, gitCalls } = harness(
        { "github.com": { owners: { acme: "work" } } },
        [],
        {},
        { "/x": alice },
        { stored: ["alice", "work", "bob"] },
      );
      return Effect.gen(function* () {
        const credentials = yield* GitHubCredentials.GitHubCredentials;
        const ruled = yield* credentials.get("github.com", "/x", "acme/web");
        expect(ruled).toMatchObject({ source: "gh", account: "work", ruled: true, explicit: true });
        expect(calls).toEqual([userCall("work")]);
        expect(gitCalls).toEqual([]);
        // A chosen login is never swapped for another that can see the repository.
        expect(yield* credentials.others("github.com", "/x", "acme/web")).toEqual([]);

        const unruled = yield* credentials.get("github.com", "/x", "other/web");
        expect(unruled).toMatchObject({ source: "folder", account: "alice" });
        expect(unruled.explicit).toBeUndefined();
        const others = yield* credentials.others("github.com", "/x", "other/web");
        expect(others.map((credential) => credential.account)).toEqual(["work", "bob"]);
      }).pipe(Effect.provide(layer));
    });

    it.effect("names the branch taken even when two branches share one token", () => {
      const { layer, calls } = harness({}, [], {}, { "/x": alice });
      return Effect.gen(function* () {
        const credentials = yield* GitHubCredentials.GitHubCredentials;
        const settings = yield* TestSourceControlHost.TestSourceControlHostSettings;
        const first = yield* credentials.get("github.com", "/x", null);
        yield* settings.update({
          sourceControlHosts: {
            github: { hosts: { "github.com": { account: "alice", enabled: true } } },
          },
        });
        const second = yield* credentials.get("github.com", "/x", null);
        expect([first.source, first.account]).toEqual(["folder", "alice"]);
        expect([second.source, second.account]).toEqual(["gh", "alice"]);
        expect(calls).toEqual([userCall("alice")]);
      }).pipe(Effect.provide(layer));
    });

    it.effect("falls back to the active login for a folder account gh does not hold", () => {
      const { layer, calls } = harness({}, ["gone"], {}, { "/x": { stdout: "username=gone\n" } });
      return Effect.gen(function* () {
        const credentials = yield* GitHubCredentials.GitHubCredentials;
        const credential = yield* credentials.get("github.com", "/x", null);
        expect(Redacted.value(credential.token)).toBe("active-token");
        expect(credential.source).toBe("gh");
        // The active login served the token, so it is named, not the folder's account.
        expect(credential.account).toBe("personal");
        expect(credential.fallback).toBe("not-signed-in");
        expect(credential.requestedAccount).toBe("gone");
        // Remembered for the token lifetime, not the brief one for an unreachable gh.
        yield* TestClock.adjust("4 minutes");
        yield* credentials.get("github.com", "/x", null);
        expect(calls).toEqual([userCall("gone"), ...activeCalls("github.com")]);
      }).pipe(Effect.provide(layer));
    });

    it.effect.each([
      {
        name: "a failed lookup",
        host: "github.com",
        fill: { stdout: "username=alice\n", exitCode: 1 },
        spawns: 1,
        outcome: "exit",
      },
      {
        name: "an empty answer",
        host: "github.com",
        fill: { stdout: "" },
        spawns: 1,
        outcome: "empty",
      },
      {
        name: "an invalid username",
        host: "github.com",
        fill: { stdout: "username=-leading\n" },
        spawns: 1,
        outcome: "invalid",
      },
    ])("uses the active login after $name, and remembers it", ({ host, fill, spawns, outcome }) => {
      const { layer, gitCalls } = harness({}, [], {}, { "/x": fill });
      return Effect.gen(function* () {
        const credentials = yield* GitHubCredentials.GitHubCredentials;
        const credential = yield* credentials.get(host, "/x", null);
        expect(Redacted.value(credential.token)).toBe("active-token");
        expect(credential.folder).toBe(outcome);
        yield* credentials.get(host, "/x", null);
        expect(gitCalls).toHaveLength(spawns);
      }).pipe(Effect.provide(layer));
    });

    it.effect("refuses a host with a newline before asking git or gh", () => {
      const { layer, calls, gitCalls } = harness({}, [], {}, { "/x": alice });
      return Effect.gen(function* () {
        const credentials = yield* GitHubCredentials.GitHubCredentials;
        const failure = yield* Effect.flip(credentials.get("git\nhub.com", "/x", null));
        expect(failure._tag).toBe("GitHubNotSignedInError");
        expect(gitCalls).toEqual([]);
        expect(calls).toEqual([]);
      }).pipe(Effect.provide(layer));
    });

    it.effect("gives up on a hung helper after 2 seconds, and remembers it", () => {
      const { layer, gitCalls } = harness({}, [], {}, { "/x": "hang" });
      return Effect.gen(function* () {
        const credentials = yield* GitHubCredentials.GitHubCredentials;
        const fiber = yield* Effect.forkChild(credentials.get("github.com", "/x", null));
        yield* TestClock.adjust("3 seconds");
        expect(Redacted.value((yield* Fiber.join(fiber)).token)).toBe("active-token");
        yield* credentials.get("github.com", "/x", null);
        expect(gitCalls).toHaveLength(1);
      }).pipe(Effect.provide(layer));
    });

    it.effect("keeps the helper's password out of every result", () => {
      const leaky = { stdout: "username=alice\npassword=SECRET-123\n", stderr: "SECRET-123" };
      const { layer } = harness({}, [], {}, { "/x": leaky, "/y": { ...leaky, exitCode: 1 } });
      return Effect.gen(function* () {
        const credentials = yield* GitHubCredentials.GitHubCredentials;
        for (const cwd of ["/x", "/y"]) {
          const exit = yield* Effect.exit(credentials.get("github.com", cwd, null));
          expect(JSON.stringify(exit)).not.toContain("SECRET-123");
        }
      }).pipe(Effect.provide(layer));
    });

    it("reads only a well-formed username from the helper's answer", () => {
      expect(GitHubCredentials.parseFillUsername("username=alice\npassword=SECRET-123\n")).toBe(
        "alice",
      );
      expect(
        GitHubCredentials.parseFillUsername(
          `username=${"0123456789abcdef".repeat(3).slice(0, 40)}`,
        ),
      ).toBeNull();
      // Enterprise managed users carry an underscore: handle_shortcode.
      expect(GitHubCredentials.parseFillUsername("username=octocat_acme\n")).toBe("octocat_acme");
      // A token in the username slot is longer than any login.
      expect(
        GitHubCredentials.parseFillUsername(
          ["username=ghp_", "aB3dE5gH7jK9mN1pQ3sT5vX7zA9cE1gI3kM5", "\n"].join(""),
        ),
      ).toBeNull();
      expect(GitHubCredentials.parseFillUsername("username=has space\n")).toBeNull();
      expect(GitHubCredentials.parseFillUsername("password=SECRET-123\n")).toBeNull();
    });

    it.effect("asks git again once the folder's answer is older than the token lifetime", () => {
      const { layer, gitCalls } = harness({}, [], {}, { "/x": alice });
      return Effect.gen(function* () {
        const credentials = yield* GitHubCredentials.GitHubCredentials;
        yield* credentials.get("github.com", "/x", null);
        yield* TestClock.adjust("4 minutes");
        yield* credentials.get("github.com", "/x", null);
        expect(gitCalls).toHaveLength(1);
        // A git config edit applies within the lifetime.
        yield* TestClock.adjust("2 minutes");
        yield* credentials.get("github.com", "/x", null);
        expect(gitCalls).toHaveLength(2);
      }).pipe(Effect.provide(layer));
    });

    it.effect("leaves another host's tokens alone on invalidate", () => {
      const { layer, calls } = harness();
      return Effect.gen(function* () {
        const credentials = yield* GitHubCredentials.GitHubCredentials;
        yield* credentials.get("github.com", null, null);
        yield* credentials.get("ghe.example.com", null, null);
        yield* credentials.invalidate("github.com");
        yield* credentials.get("ghe.example.com", null, null);
        expect(calls).toEqual([...activeCalls("github.com"), ...activeCalls("ghe.example.com")]);
      }).pipe(Effect.provide(layer));
    });

    it.effect("re-resolves every account's token after invalidate", () => {
      const { layer, calls } = harness(
        {},
        [],
        {},
        { "/x": alice, "/y": { stdout: "username=bob\n" } },
      );
      return Effect.gen(function* () {
        const credentials = yield* GitHubCredentials.GitHubCredentials;
        yield* credentials.get("github.com", "/x", null);
        yield* credentials.get("github.com", "/y", null);
        yield* credentials.invalidate("github.com");
        yield* credentials.get("github.com", "/x", null);
        expect(calls).toEqual([userCall("alice"), userCall("bob"), userCall("alice")]);
      }).pipe(Effect.provide(layer));
    });
  });

  it.effect.each(ENTERPRISE_TOKEN_VARIABLES)(
    "keeps %s away from a host other than GH_HOST",
    (name) => {
      vi.stubEnv("GH_HOST", "ghe.corp.example");
      vi.stubEnv(name, "enterprise-secret");
      const { layer } = harness();
      return Effect.gen(function* () {
        const credentials = yield* GitHubCredentials.GitHubCredentials;
        const other = yield* credentials.get("git.other.example", null, null);
        expect(Redacted.value(other.token)).toBe("active-token");
        const own = yield* credentials.get("ghe.corp.example", null, null);
        expect(Redacted.value(own.token)).toBe("enterprise-secret");
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("never hands a token to a host that is not a plain hostname", () => {
    vi.stubEnv("GH_TOKEN", "env-token");
    const { layer, calls } = harness();
    return Effect.gen(function* () {
      const credentials = yield* GitHubCredentials.GitHubCredentials;
      for (const host of ["evil.com#.ghe.com", "evil.com/.ghe.com", "user@x.ghe.com"]) {
        expect(GitHubCredentials.environmentToken(host, { GH_TOKEN: "env-token" })).toBeNull();
        expect((yield* Effect.flip(credentials.get(host, null, null)))._tag).toBe(
          "GitHubNotSignedInError",
        );
      }
      expect(calls).toEqual([]);
    }).pipe(Effect.provide(layer));
  });
});

describe("GitHubCredentials.others", () => {
  beforeEach(() => {
    for (const name of TOKEN_VARIABLES) vi.stubEnv(name, "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.effect("fails when the credential already tried cannot be read again", () => {
    const { layer } = harness({}, [], {}, {}, { activeSignedOut: true, stored: ["bob"] });
    return Effect.gen(function* () {
      const credentials = yield* GitHubCredentials.GitHubCredentials;
      const failure = yield* credentials.others("github.com", null, null).pipe(Effect.flip);
      expect(failure._tag).toBe("GitHubNotSignedInError");
    }).pipe(Effect.provide(layer));
  });

  it.effect("logs a skipped login as signed out, never as falling back to the active one", () => {
    const { layer } = harness({}, ["carol"], {}, {}, { stored: ["carol", "bob"] });
    const logs = capturingLogs();
    return Effect.gen(function* () {
      const credentials = yield* GitHubCredentials.GitHubCredentials;
      const others = yield* credentials.others("github.com", null, null);
      expect(others.map((credential) => credential.account)).toEqual(["bob"]);
      expect(logs.messages).toEqual(["GitHub account carol on github.com is not signed in to gh"]);
    }).pipe(Effect.provide(Layer.merge(layer, logs.layer)));
  });
});

describe("GitHubCredentials.account and explicit", () => {
  beforeEach(() => {
    for (const name of TOKEN_VARIABLES) vi.stubEnv(name, "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.effect("account() returns the named login's token and fails when gh lacks it", () => {
    const { layer, calls } = harness({}, ["missing"], {}, {}, { stored: ["a", "b"] });
    return Effect.gen(function* () {
      const credentials = yield* GitHubCredentials.GitHubCredentials;
      const credential = yield* credentials.account("github.com", "b");
      expect(credential.account).toBe("b");
      expect(credential.source).toBe("gh");
      expect(Redacted.value(credential.token)).toBe("token-for-b");
      const failure = yield* credentials.account("github.com", "missing").pipe(Effect.flip);
      expect(failure._tag).toBe("GitHubNotSignedInError");
      // It never asked for the active login instead.
      expect(calls).toEqual([userCall("b"), userCall("missing")]);
    }).pipe(Effect.provide(layer));
  });

  it.effect(
    "explicit is set for settings, env and a pinned account, not for folder or active",
    () => {
      const fills = { "/x": { stdout: "username=alice\n" } };
      const saved = harness({}, [], { "github.com": "saved-token" });
      const pinned = harness({ "github.com": { account: "work" } });
      const plain = harness({}, [], {}, fills);
      const env = harness();
      return Effect.gen(function* () {
        const explicitOf = (
          layer: Layer.Layer<GitHubCredentials.GitHubCredentials>,
          cwd: string | null,
        ) =>
          GitHubCredentials.GitHubCredentials.pipe(
            Effect.flatMap((credentials) => credentials.get("github.com", cwd, null)),
            Effect.map((credential) => credential.explicit),
            Effect.provide(layer),
          );
        expect(yield* explicitOf(saved.layer, null)).toBe(true);
        expect(yield* explicitOf(pinned.layer, null)).toBe(true);
        expect(yield* explicitOf(plain.layer, "/x")).toBeUndefined();
        expect(yield* explicitOf(plain.layer, null)).toBeUndefined();
        vi.stubEnv("GH_TOKEN", "env-token");
        expect(yield* explicitOf(env.layer, null)).toBe(true);
      });
    },
  );

  it.effect("others spawns gh auth status once per host per minute", () => {
    const { layer, ghCalls } = harness({}, [], {}, {}, { stored: ["bob"] });
    const statusRuns = () => ghCalls.filter((call) => call.args[1] === "status").length;
    return Effect.gen(function* () {
      const credentials = yield* GitHubCredentials.GitHubCredentials;
      yield* credentials.others("github.com", null, null);
      yield* credentials.others("github.com", null, null);
      yield* credentials.others("github.com", null, null);
      expect(statusRuns()).toBe(1);
      yield* TestClock.adjust("61 seconds");
      yield* credentials.others("github.com", null, null);
      expect(statusRuns()).toBe(2);
    }).pipe(Effect.provide(layer));
  });

  it.effect("others asks gh again after a failed listing, and keeps each host's own", () => {
    const { layer, ghCalls } = harness({}, [], {}, {}, { stored: ["bob"], statusFailures: 1 });
    const statusRuns = (host: string) =>
      ghCalls.filter((call) => call.args[1] === "status" && call.args.includes(host)).length;
    return Effect.gen(function* () {
      const credentials = yield* GitHubCredentials.GitHubCredentials;
      const failure = yield* credentials.others("github.com", null, null).pipe(Effect.flip);
      expect(failure._tag).toBe("GitHubCliFailedError");
      const second = yield* credentials.others("github.com", null, null);
      expect(second.map((credential) => credential.account)).toEqual(["bob"]);
      expect(statusRuns("github.com")).toBe(2);
      yield* credentials.others("ghe.example.com", null, null);
      expect(statusRuns("ghe.example.com")).toBe(1);
    }).pipe(Effect.provide(layer));
  });
});
