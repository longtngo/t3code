import { normalizeHost } from "@t3tools/source-control-core/server/pullRequestUtils";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import * as HostProcess from "@t3tools/shared/HostProcess";

import * as SourceControlHost from "@t3tools/source-control-core/server/SourceControlHost";
import {
  hostAccountsFor,
  readSourceControlHostSettings,
} from "@t3tools/source-control-core/shared/definition";
import {
  requireSettingsSecretLiteral,
  type SettingsSecretUnresolvedError,
} from "@t3tools/contracts";

import * as GitHubClient from "../shared/definition.ts";
import { parseGitHubAuthStatus } from "./gitHubAuthStatus.ts";
import { makeGhProcess } from "./gitHubCliProcess.ts";

/**
 * Every gh run on the server shares this. A burst of them (a status poll across many checkouts)
 * otherwise starts enough at once to trip GitHub's secondary rate limit.
 */
export const GH_PROCESS_CONCURRENCY = { key: "gh", limit: 4 } as const;

const TOKEN_TTL = Duration.minutes(5);
const MISSING_TTL = Duration.seconds(10);

export const GitHubCredentialSource = Schema.Literals(["settings", "app", "env", "gh", "folder"]);
export type GitHubCredentialSource = typeof GitHubCredentialSource.Type;

/** What git answered when asked which login a folder uses; never anything it printed. */
export type GitHubFolderOutcome = "hit" | "empty" | "exit" | "timeout" | "invalid";

export interface GitHubCredential {
  readonly host: string;
  readonly token: Redacted.Redacted<string>;
  readonly source: GitHubCredentialSource;
  readonly fingerprint: string;
  /** The gh login the token belongs to: the one the request named, or gh's active login when gh named it. */
  readonly account?: string;
  /** The named login is not signed in to gh, so this is gh's active login instead. */
  readonly fallback?: "not-signed-in";
  /** The login that was asked for when `fallback` replaced it; names which login to sign in. */
  readonly requestedAccount?: string;
  /** What the folder lookup answered, when one was consulted. */
  readonly folder?: GitHubFolderOutcome;
  /** Set when the user chose this credential (a saved token, an environment token, an account picked in Settings). */
  readonly explicit?: true;
  /** An owner or repository rule in Settings picked this login, not the host's own choice. */
  readonly ruled?: boolean;
}

const SETTINGS = "Settings → Source control & issues";

/**
 * Follows the access hint in errors an agent reads. Without it an agent that gets the work done
 * through gh in a shell says nothing, and the repository stays unreachable from T3 Code.
 */
export const ACCESS_HINT_STAKES =
  "Until then T3 Code's own features stay broken for this repository, even if gh in a shell works, so the user needs to know.";

/** A GitHub login, with the underscore enterprise-managed ones carry. Tokens are longer. */
const LOGIN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,38}$/;

/**
 * Which credential a refused request carried and how to change it, for errors an agent or user
 * reads. Built from the source and login only, never from the token.
 */
export function credentialAccessHint(input: {
  readonly host: string;
  readonly source?: GitHubCredentialSource | undefined;
  readonly account?: string | undefined;
}): string {
  const { host, source, account } = input;
  const as = account === undefined ? "" : ` (account ${account})`;
  switch (source) {
    case "gh":
      return `T3 Code used ${account === undefined ? "the active gh account" : `the gh account ${account}`} for ${host}. If another account can see it, pick that account in ${SETTINGS}.`;
    // FORK: the per-folder account, named by the folder's git credential config.
    case "folder":
      return `T3 Code used ${account === undefined ? "the gh account" : `the gh account ${account}`} that this folder's git credentials name for ${host}. If another account can see it, change the folder's git credential username or pick an account in ${SETTINGS}.`;
    case "settings":
      return `T3 Code used the token saved in Settings for ${host}${as}. If another account can see it, replace the token in ${SETTINGS}.`;
    case "env":
      return `T3 Code used the server's environment token for ${host}${as}, which outranks the account picked in ${SETTINGS}. If another account can see it, change or unset that token.`;
    case "app":
      return `T3 Code used its ${GitHubClient.APP_SIGN_IN.appName} sign-in for ${host}${as}, which reaches only repositories where the app is installed. Change how T3 Code signs in under ${SETTINGS}.`;
    case undefined:
      return `If another GitHub account can see it, pick that account in ${SETTINGS}.`;
  }
}

export class GitHubCliMissingError extends Schema.TaggedError<GitHubCliMissingError>()(
  "GitHubCliMissingError",
  { host: Schema.String },
) {
  override get message(): string {
    return `No GitHub credential for ${this.host}: set GH_TOKEN, or install the GitHub CLI and run \`gh auth login\`.`;
  }
}

export class GitHubNotSignedInError extends Schema.TaggedError<GitHubNotSignedInError>()(
  "GitHubNotSignedInError",
  { host: Schema.String, account: Schema.optional(Schema.String) },
) {
  override get message(): string {
    return this.account === undefined
      ? `No GitHub credential for ${this.host}: run \`gh auth login --hostname ${this.host}\`.`
      : `No GitHub credential for ${this.account} on ${this.host}: run \`gh auth login --hostname ${this.host}\` for that account or pick another in Settings → Source control & issues.`;
  }
}

export class GitHubHostDisabledError extends Schema.TaggedError<GitHubHostDisabledError>()(
  "GitHubHostDisabledError",
  { host: Schema.String },
) {
  override get message(): string {
    return `GitHub host ${this.host} is turned off in Settings → Source control & issues.`;
  }
}

export class GitHubCliFailedError extends Schema.TaggedError<GitHubCliFailedError>()(
  "GitHubCliFailedError",
  { host: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `The GitHub CLI could not hand over a credential for ${this.host}. Check \`gh auth status\` on the server.`;
  }
}

export class GitHubCliOutdatedError extends Schema.TaggedError<GitHubCliOutdatedError>()(
  "GitHubCliOutdatedError",
  { host: Schema.String },
) {
  override get message(): string {
    return `The GitHub CLI on the server is too old to retrieve a credential for ${this.host}. Update \`gh\` to 2.40.0 or newer and try again.`;
  }
}

export class GitHubCliTimeoutError extends Schema.TaggedError<GitHubCliTimeoutError>()(
  "GitHubCliTimeoutError",
  { host: Schema.String, timeoutMs: Schema.Number, cause: Schema.Defect() },
) {
  override get message(): string {
    return `The GitHub CLI did not hand over a credential for ${this.host} within ${this.timeoutMs / 1000} seconds. The server may be overloaded; try again.`;
  }
}

export type GitHubCredentialUnavailableError =
  | GitHubCliMissingError
  | GitHubNotSignedInError
  | GitHubHostDisabledError
  | GitHubCliFailedError
  | GitHubCliOutdatedError
  | GitHubCliTimeoutError
  | SettingsSecretUnresolvedError;

export class GitHubCredentials extends Context.Service<
  GitHubCredentials,
  {
    /**
     * The login Settings choose for `repository` (`owner/name`, or just an owner) or the host,
     * else the one the project folder `cwd` names in its git config, else gh's active one. Pass
     * null for none: both are strings, so an optional one could be mistaken for the other.
     */
    readonly get: (
      host: string,
      cwd: string | null,
      repository: string | null,
    ) => Effect.Effect<GitHubCredential, GitHubCredentialUnavailableError>;
    /** The token saved in Settings for `host`, which outranks every other source. */
    readonly saved: (
      host: string,
    ) => Effect.Effect<
      Option.Option<GitHubCredential>,
      GitHubHostDisabledError | GitHubNotSignedInError | SettingsSecretUnresolvedError
    >;
    readonly fingerprint: (host: string, token: string) => Effect.Effect<string>;
    /** Drops every held token for the host after GitHub refused one, so the next read asks again. */
    readonly invalidate: (host: string) => Effect.Effect<void>;
    /** The named login's own token on `host`; fails when gh holds no such login, never falls back. */
    readonly account: (
      host: string,
      login: string,
    ) => Effect.Effect<GitHubCredential, GitHubCredentialUnavailableError>;
    /**
     * The other signed-in stored gh logins for `host`; [] when the account was an explicit choice,
     * which includes one Settings make for `repository` or its owner.
     * Fails when the folder's credential or gh's login list could not be read.
     */
    readonly others: (
      host: string,
      cwd: string | null,
      repository: string | null,
    ) => Effect.Effect<ReadonlyArray<GitHubCredential>, GitHubCredentialUnavailableError>;
  }
>()("@t3tools/source-control-github/server/GitHubCredentials") {}

const HOSTNAME =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*(?::\d{1,5})?$/;

/** API URLs are built from the host text, so anything but a bare hostname could redirect a token. */
export function isGitHubHost(host: string): boolean {
  return HOSTNAME.test(host);
}

/** Hosts gh treats as GitHub.com-like for `GH_TOKEN`: github.com and GHE.com data residency. */
export function isGitHubDotCom(host: string): boolean {
  return host === "github.com" || host.endsWith(".ghe.com");
}

/** Restrict GH_ENTERPRISE_TOKEN to GH_HOST to prevent remote URLs from leaking it. */
export function environmentToken(
  host: string,
  env: Readonly<Record<string, string | undefined>>,
): string | null {
  if (!isGitHubHost(host)) return null;
  const names = isGitHubDotCom(host)
    ? ["GH_TOKEN", "GITHUB_TOKEN"]
    : env.GH_HOST?.trim().toLowerCase() === host
      ? ["GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"]
      : [];
  for (const name of names) {
    const value = env[name]?.trim();
    if (value) return value;
  }
  return null;
}

const USERNAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,38}$/u;

/** The `username=` git's credential helpers named, or null. Reads nothing else from the output. */
export function parseFillUsername(stdout: string): string | null {
  for (const line of stdout.split("\n")) {
    if (line.startsWith("username=")) {
      const name = line.slice("username=".length).trim();
      return USERNAME.test(name) ? name : null;
    }
  }
  return null;
}

/** @public */
export const make = Effect.gen(function* () {
  const sourceControlHost = yield* SourceControlHost.SourceControlHost;
  const process = yield* makeGhProcess;
  const crypto = yield* Digest.Digest;
  const environment = yield* HostProcess.Environment;
  const workingDirectory = yield* HostProcess.WorkingDirectory;

  const fingerprintOf = (host: string, token: string) =>
    crypto.digest(Digest.sha256, new TextEncoder().encode(token)).pipe(
      Effect.map((digest) => `${host}:${Hex.encode(digest)}`),
      Effect.orDie,
    );

  const fromGh = (host: string, account: string | undefined) =>
    process
      .run({
        operation: "GitHubCredentials.get",
        command: "gh",
        args: [
          "auth",
          "token",
          "--hostname",
          host,
          ...(account === undefined ? [] : ["--user", account]),
        ],
        cwd: workingDirectory,
        // Never let gh print the token into a debug log. Blank the token variables too: gh hands
        // GH_ENTERPRISE_TOKEN to any --hostname, and environmentToken already picked the hosts
        // an environment token may go to, so here gh answers only from its own logins.
        env: {
          GH_DEBUG: "",
          GH_PROMPT_DISABLED: "1",
          GH_TOKEN: "",
          GITHUB_TOKEN: "",
          GH_ENTERPRISE_TOKEN: "",
          GITHUB_ENTERPRISE_TOKEN: "",
        },
        timeoutMs: 10_000,
        concurrency: GH_PROCESS_CONCURRENCY,
        allowNonZeroExit: true,
      })
      .pipe(
        Effect.mapError((error) =>
          error._tag === "VcsProcessSpawnError" &&
          error.cause instanceof PlatformError.PlatformError &&
          error.cause.reason._tag === "NotFound"
            ? new GitHubCliMissingError({ host })
            : error._tag === "VcsProcessTimeoutError"
              ? new GitHubCliTimeoutError({ host, timeoutMs: error.timeoutMs, cause: error })
              : new GitHubCliFailedError({ host, cause: error }),
        ),
        Effect.flatMap(
          (output): Effect.Effect<string, GitHubCliOutdatedError | GitHubNotSignedInError> => {
            const token = output.stdout.trim();
            if (output.exitCode === 0 && token !== "") return Effect.succeed(token);
            // gh before 2.17 has no `auth token`, and before 2.40 no `--user`; its parser rejects the flag.
            if (output.exitCode !== 0 && output.stderr.includes("unknown flag: --")) {
              return Effect.fail(new GitHubCliOutdatedError({ host }));
            }
            // gh exits non-zero with "no oauth token" when it has no login for the host.
            return Effect.fail(
              new GitHubNotSignedInError({ host, ...(account === undefined ? {} : { account }) }),
            );
          },
        ),
      );

  /**
   * The Settings choice and saved token for a host, read fresh so a change applies at once.
   * Unreadable settings fall back to gh's own choice and no saved token.
   */
  const hostSettings = (host: string) =>
    sourceControlHost.settings.getWithSecrets(GitHubClient.definition.kind).pipe(
      Effect.map((settings) => {
        const github = readSourceControlHostSettings(
          GitHubClient.settings,
          settings.sourceControlHosts[GitHubClient.definition.kind],
        );
        return {
          choice: github.hosts[host],
          token: github.tokens[host],
          secretProviders: settings.secretProviders,
        };
      }),
      Effect.orElseSucceed(() => ({ choice: undefined, token: undefined, secretProviders: {} })),
      Effect.map(({ choice, token, secretProviders }) => ({
        choice,
        // A reference still in place could not be read. It fails, after the caller's disabled
        // check, rather than passing for "no saved token" and falling back to another account.
        saved: requireSettingsSecretLiteral(token, secretProviders).pipe(
          Effect.map((literal): string | null => literal.trim() || null),
        ),
      })),
    );

  /** Which login git's own config picks for `host` in `cwd`; null when it has no answer. */
  const lookupFolderAccount = Effect.fn("GitHubCredentials.folderAccount")(function* (
    host: string,
    cwd: string,
  ) {
    const outcome = (value: GitHubFolderOutcome, account: string | null = null) =>
      Effect.annotateCurrentSpan("github.folder_account.outcome", value).pipe(
        Effect.as({ account, outcome: value }),
      );
    if (host.includes("\n")) return yield* outcome("invalid");
    return yield* process
      .run({
        operation: "GitHubCredentials.folderAccount",
        command: "git",
        args: ["-c", "credential.interactive=never", "-C", cwd, "credential", "fill"],
        cwd,
        stdin: `protocol=https\nhost=${host}\n\n`,
        env: {
          ...SourceControlHost.GIT_REMOTE_PROMPT_ENV,
          GIT_DIR: undefined,
          GIT_WORK_TREE: undefined,
          GIT_COMMON_DIR: undefined,
        },
        allowNonZeroExit: true,
        outputMode: "error",
        maxOutputBytes: 65_536,
        timeoutMs: 2_000,
      })
      .pipe(
        // Only the username leaves here: the output also carries a password.
        Effect.flatMap((output) => {
          const account = output.exitCode === 0 ? parseFillUsername(output.stdout) : null;
          return outcome(
            output.exitCode !== 0
              ? "exit"
              : account !== null
                ? "hit"
                : output.stdout.includes("username=")
                  ? "invalid"
                  : "empty",
            account,
          );
        }),
        Effect.catch((error) =>
          outcome(error._tag === "VcsProcessTimeoutError" ? "timeout" : "exit"),
        ),
      );
  });

  /** Keyed `host\0cwd`; every answer, none included, is kept as long as a token. */
  const folderCache = yield* Cache.makeWith(
    (key: string) => {
      const [host = key, cwd = ""] = key.split("\u0000");
      return lookupFolderAccount(host, cwd);
    },
    { capacity: 256, timeToLive: () => TOKEN_TTL },
  );

  /** The login gh uses for `host` when none is asked for, read from its config without a request. */
  const activeAccount = (host: string) =>
    process
      .run({
        operation: "GitHubCredentials.activeAccount",
        command: "gh",
        args: ["config", "get", "user", "--host", host],
        cwd: workingDirectory,
        env: { GH_DEBUG: "", GH_PROMPT_DISABLED: "1" },
        timeoutMs: 3_000,
        concurrency: GH_PROCESS_CONCURRENCY,
      })
      .pipe(
        Effect.map((output) => output.stdout.trim()),
        Effect.orElseSucceed(() => ""),
      );

  // A named lookup can stall on a locked keyring. Let gh check its config first and
  // drop the account label if the active login changes during the lookup.
  const fromActive = Effect.fn("GitHubCredentials.fromActive")(function* (host: string) {
    const login = yield* activeAccount(host);
    const token = yield* fromGh(host, undefined);
    const account =
      LOGIN.test(login) && login !== token && (yield* activeAccount(host)) === login
        ? login
        : undefined;
    return { token, account };
  });

  /** Keyed `host` for gh's active login or `host\0account` for a named one. */
  const lookup = Effect.fn("GitHubCredentials.lookup")(function* (key: string) {
    const [host = key, account] = key.split("\u0000");
    if (account === undefined) {
      const held: { readonly token: string; readonly account: string | undefined } =
        yield* fromActive(host);
      return {
        token: Redacted.make(held.token),
        fingerprint: yield* fingerprintOf(host, held.token),
        ...(held.account === undefined ? {} : { account: held.account }),
      };
    }
    const token = yield* fromGh(host, account).pipe(
      Effect.tapError((error) =>
        account !== undefined && error._tag === "GitHubNotSignedInError"
          ? // Neutral: `named` falls back to the active login, but `others` just skips this one.
            Effect.logWarning(`GitHub account ${account} on ${host} is not signed in to gh`)
          : Effect.void,
      ),
    );
    return { token: Redacted.make(token), fingerprint: yield* fingerprintOf(host, token) };
  });

  const tokenCache = yield* Cache.makeWith(lookup, {
    capacity: 32,
    // A timeout is remembered like a missing login: a gh that hangs once (e.g. on a stuck
    // keyring) hangs for the next reader too, and each retry holds a gh slot for the full timeout.
    // A transient gh failure is asked again on the next read; a named login gh lacks is
    // remembered as long as a token, so its warning logs once per TTL.
    timeToLive: (exit) => {
      const error = Option.getOrUndefined(Exit.findErrorOption(exit));
      return Exit.isSuccess(exit)
        ? TOKEN_TTL
        : error?._tag === "GitHubCliFailedError"
          ? Duration.zero
          : error?._tag === "GitHubNotSignedInError" && error.account !== undefined
            ? TOKEN_TTL
            : MISSING_TTL;
    },
  });

  const active = (host: string) =>
    Cache.get(tokenCache, host).pipe(
      Effect.map((held): GitHubCredential => ({ host, ...held, source: "gh" })),
    );

  /** A named login's token; fails when gh no longer holds it (logged out, expired). */
  const heldLogin = (host: string, account: string, source: "gh" | "folder") =>
    Cache.get(tokenCache, `${host}\u0000${account}`).pipe(
      Effect.map((held): GitHubCredential => ({ host, ...held, source, account })),
      // Older versions of gh can read the active login but cannot select one with --user.
      Effect.catchTags({ GitHubCliOutdatedError: () => active(host) }),
    );

  const named = (host: string, account: string, source: "gh" | "folder") =>
    heldLogin(host, account, source).pipe(
      Effect.catchTags({
        GitHubNotSignedInError: () =>
          active(host).pipe(
            Effect.map((credential): GitHubCredential => ({
              ...credential,
              fallback: "not-signed-in",
              requestedAccount: account,
            })),
          ),
      }),
    );

  /**
   * The first of the logins Settings choose, most specific first, that gh still holds; null when
   * it holds none. Unlike `named`, a missing one gives way to the next choice, not to active.
   */
  const firstHeld = Effect.fnUntraced(function* (host: string, accounts: ReadonlyArray<string>) {
    for (const account of accounts) {
      const held = yield* heldLogin(host, account, "gh").pipe(
        Effect.asSome,
        Effect.catchTags({ GitHubNotSignedInError: () => Effect.succeedNone }),
      );
      if (Option.isSome(held)) return held.value;
    }
    return null;
  });

  const listLogins = (host: string) =>
    process
      .run({
        operation: "GitHubCredentials.others",
        command: "gh",
        args: ["auth", "status", "--json", "hosts", "--hostname", host],
        cwd: workingDirectory,
        env: {
          GH_DEBUG: "",
          GH_PROMPT_DISABLED: "1",
          GH_TOKEN: "",
          GITHUB_TOKEN: "",
          GH_ENTERPRISE_TOKEN: "",
          GITHUB_ENTERPRISE_TOKEN: "",
        },
        // gh exits 1 when any stored login has failed; the JSON still lists the others.
        allowNonZeroExit: true,
        timeoutMs: 10_000,
        concurrency: GH_PROCESS_CONCURRENCY,
      })
      .pipe(
        Effect.map((output) =>
          parseGitHubAuthStatus(output.stdout)
            .accounts.filter(
              (entry) =>
                entry.host === host && entry.authenticated && entry.environmentVariable === null,
            )
            .map((entry) => entry.account),
        ),
      );

  /** A failed listing is not kept, so the next read asks gh again. */
  const loginsCache = yield* Cache.makeWith(listLogins, {
    capacity: 16,
    timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.seconds(60) : Duration.zero),
  });

  // A token saved in Settings is the most deliberate choice, so it comes before the app, the
  // environment and gh. It is read from the secret store each time, so it needs no cache.
  const fromSettings = Effect.fnUntraced(function* (rawHost: string) {
    const host = normalizeHost(rawHost);
    if (!isGitHubHost(host)) return yield* new GitHubNotSignedInError({ host });
    const settings = yield* hostSettings(host);
    if (settings.choice?.enabled === false) {
      return yield* new GitHubHostDisabledError({ host });
    }
    const savedToken = yield* settings.saved;
    const credential =
      savedToken === null
        ? Option.none<GitHubCredential>()
        : Option.some<GitHubCredential>({
            host,
            token: Redacted.make(savedToken),
            source: "settings",
            explicit: true,
            fingerprint: yield* fingerprintOf(host, savedToken),
          });
    return { host, choice: settings.choice, credential };
  });

  const saved: GitHubCredentials["Service"]["saved"] = Effect.fn("GitHubCredentials.saved")(
    function* (rawHost) {
      return (yield* fromSettings(rawHost)).credential;
    },
  );

  const get: GitHubCredentials["Service"]["get"] = Effect.fn("GitHubCredentials.get")(
    function* (rawHost, cwd, repository) {
      // One settings read serves the saved token and the account choice.
      const { host, choice, credential: saved } = yield* fromSettings(rawHost);
      if (Option.isSome(saved)) return saved.value;
      // An environment token wins over any account, exactly as it does in gh.
      const fromEnv = environmentToken(host, environment);
      if (fromEnv !== null) {
        return {
          host,
          token: Redacted.make(fromEnv),
          source: "env",
          explicit: true,
          fingerprint: yield* fingerprintOf(host, fromEnv),
        } satisfies GitHubCredential;
      }
      // A login chosen in Settings outranks the folder: outside configured trees git answers with
      // the active login.
      const accounts = hostAccountsFor(choice, repository);
      const [requestedAccount] = accounts;
      if (requestedAccount !== undefined) {
        const held = yield* firstHeld(host, accounts);
        if (held === null) {
          return {
            ...(yield* active(host)),
            fallback: "not-signed-in",
            requestedAccount,
            explicit: true,
          } satisfies GitHubCredential;
        }
        const { account: _hostAccount, ...rules } = choice ?? {};
        const ruled =
          held.account !== undefined &&
          hostAccountsFor({ enabled: true, ...rules }, repository).includes(held.account);
        return { ...held, ...(ruled ? { ruled } : {}), explicit: true } satisfies GitHubCredential;
      }
      if (cwd === null) return yield* active(host);
      const folder = yield* Cache.get(folderCache, `${host}\u0000${cwd}`);
      const credential = yield* folder.account === null
        ? active(host)
        : named(host, folder.account, "folder");
      return { ...credential, folder: folder.outcome };
    },
  );

  return GitHubCredentials.of({
    get,
    account: Effect.fn("GitHubCredentials.account")(function* (rawHost, login) {
      const host = normalizeHost(rawHost);
      const held = yield* Cache.get(tokenCache, `${host}\u0000${login}`);
      return { host, ...held, source: "gh", account: login } satisfies GitHubCredential;
    }),
    others: Effect.fn("GitHubCredentials.others")(function* (rawHost, cwd, repository) {
      const host = normalizeHost(rawHost);
      // Only when T3 picked the account itself. Read from Settings rather than the credential's
      // `source`: a chosen login and a signed-out folder account both come back as `gh`.
      const { choice, saved } = yield* hostSettings(host);
      if (choice?.enabled === false) return [];
      // An unreadable saved token fails here rather than offering the other logins.
      if ((yield* saved) !== null || hostAccountsFor(choice, repository).length > 0) return [];
      if (environmentToken(host, environment) !== null) return [];
      const tried = yield* get(host, cwd, repository);
      const logins = yield* Cache.get(loginsCache, host).pipe(
        Effect.mapError((cause) => new GitHubCliFailedError({ host, cause })),
      );
      const found: Array<GitHubCredential> = [];
      for (const login of logins) {
        // Straight from the token cache, not `named`: a signed-out login is skipped rather than
        // replaced by the active one, so no two entries share a token and each names its sender.
        const held = yield* Cache.get(tokenCache, `${host}\u0000${login}`).pipe(Effect.option);
        if (Option.isNone(held) || held.value.fingerprint === tried.fingerprint) continue;
        found.push({ host, ...held.value, source: "gh", account: login });
      }
      return found;
    }),
    saved,
    fingerprint: fingerprintOf,
    invalidate: Effect.fn("GitHubCredentials.invalidate")(function (rawHost) {
      const host = normalizeHost(rawHost);
      return Cache.keys(tokenCache).pipe(
        Effect.flatMap((keys) =>
          Effect.forEach(
            Array.from(keys).filter((key) => key === host || key.startsWith(`${host}\u0000`)),
            (key) => Cache.invalidate(tokenCache, key),
            { discard: true },
          ),
        ),
      );
    }),
  });
});

export const layer = Layer.effect(GitHubCredentials, make);
