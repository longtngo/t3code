import type { ClaudeSettings, ProviderInstanceEnvironment } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import {
  mergeProviderInstanceEnvironment,
  withVendorCliInstallPath,
} from "@t3tools/provider-core/server/instanceEnvironment";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";

import { parseGitfileTarget } from "../../project/worktreeContainer.ts";
import { readClaudeSettingsEnv } from "./ClaudeSkills.ts";

/** Config slice that determines where this Claude instance reads/writes state. */
type ClaudeHomeConfig = Pick<ClaudeSettings, "homePath"> & {
  readonly configDirPath?: string | undefined;
};

const quotePath = Schema.encodeSync(Schema.fromJsonString(Schema.String));

export const resolveClaudeHomePath = Effect.fn("resolveClaudeHomePath")(function* (
  config: Pick<ClaudeSettings, "homePath">,
): Effect.fn.Return<string, never, Path.Path> {
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const homePath = config.homePath.trim();
  return path.resolve(homePath.length > 0 ? expandHomePath(homePath, home) : home);
});

/**
 * The configured CLAUDE_CONFIG_DIR, or "" for Claude's default ~/.claude. Config
 * dirs, not HOME, isolate logins: macOS salts the Keychain credential service
 * name by CLAUDE_CONFIG_DIR.
 */
export const resolveClaudeConfigDirPath = Effect.fn("resolveClaudeConfigDirPath")(function* (
  config: ClaudeHomeConfig,
): Effect.fn.Return<string, never, Path.Path> {
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const configDirPath = (config.configDirPath ?? "").trim();
  return configDirPath.length > 0 ? path.resolve(expandHomePath(configDirPath, home)) : "";
});

export const makeClaudeEnvironment = Effect.fn("makeClaudeEnvironment")(function* (
  config: ClaudeHomeConfig,
  baseEnv?: NodeJS.ProcessEnv,
): Effect.fn.Return<NodeJS.ProcessEnv, never, Path.Path> {
  const resolvedBaseEnv = baseEnv ?? process.env;
  const homePath = config.homePath.trim();
  const configDirPath = (config.configDirPath ?? "").trim();
  if (
    homePath.length === 0 &&
    configDirPath.length === 0 &&
    resolvedBaseEnv.CLAUDE_CONFIG_DIR === undefined
  ) {
    return resolvedBaseEnv;
  }
  const env = { ...resolvedBaseEnv };
  if (homePath.length > 0) {
    env.HOME = yield* resolveClaudeHomePath(config);
  }
  if (configDirPath.length > 0) {
    // CLAUDE_CONFIG_DIR, not HOME, separates logins: macOS salts the Keychain
    // credential service name by it and leaves the keychain lookup intact.
    env.CLAUDE_CONFIG_DIR = yield* resolveClaudeConfigDirPath(config);
  } else {
    // An inherited CLAUDE_CONFIG_DIR would bind this instance to a different login
    // than its continuation/cache keys encode (blank resolves to ""), so scrub it.
    delete env.CLAUDE_CONFIG_DIR;
  }
  return env;
});

// A Claude Code session that launched T3 exports these. A claude spawned with them acts as part of
// that session: its session id, messaging socket and token, and effort.
const CLAUDE_HOST_SESSION_VARIABLES = [
  "CLAUDECODE",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_HOST_SESSION_ID",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_EXECPATH",
  "CLAUDE_CODE_DESKTOP_APP_VERSION",
  "CLAUDE_EFFORT",
  "CLAUDE_PID",
  "CLAUDE_AGENT_SDK_VERSION",
];

/**
 * Base env for the Claude processes T3 Code runs, before `makeClaudeEnvironment`.
 * Claude Code reads its entrypoint from the process env, not its settings `env`, so T3 Code applies that override itself.
 */
export const mergeClaudeProcessEnvironment = Effect.fn("mergeClaudeProcessEnvironment")(function* (
  // FORK (invariant 40): carries configDirPath so the settings env is read from the CLI's config dir.
  config: ClaudeHomeConfig & Pick<ClaudeSettings, "enabled">,
  instanceEnvironment: ProviderInstanceEnvironment | undefined,
  hostEnvironment: NodeJS.ProcessEnv,
) {
  const baseEnvironment: NodeJS.ProcessEnv = {
    ...hostEnvironment,
    CLAUDE_CODE_ENTRYPOINT: "t3-code",
    // Undocumented. Without it Claude Code does not declare MCP Apps support to MCP servers, and
    // servers that check for it leave out their app-only tools.
    CLAUDE_CODE_MCP_APPS_HOST: "1",
  };
  for (const name of CLAUDE_HOST_SESSION_VARIABLES) delete baseEnvironment[name];
  // The desktop runs the server as Node through Electron. Commands Claude runs inherit its env, so
  // an Electron app they start (T3 Code itself, VS Code) would run as Node and exit.
  delete baseEnvironment.ELECTRON_RUN_AS_NODE;
  const environment = yield* withVendorCliInstallPath(
    yield* mergeProviderInstanceEnvironment(instanceEnvironment, baseEnvironment),
  );
  // A turned-off Claude never runs, so its settings stay unread.
  if (!config.enabled) return environment;
  const settingsEntrypoint = (yield* readClaudeSettingsEnv(config, undefined, environment))
    .CLAUDE_CODE_ENTRYPOINT;
  return settingsEntrypoint
    ? { ...environment, CLAUDE_CODE_ENTRYPOINT: settingsEntrypoint }
    : environment;
});

/** managed-mcp.json excludes other MCP config and forbids --strict-mcp-config; omit the flag when present. */
export const hasClaudeManagedMcpConfig = Effect.fn("hasClaudeManagedMcpConfig")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const platform = yield* HostProcess.Platform;
  const managedMcpConfigPath =
    platform === "darwin"
      ? "/Library/Application Support/ClaudeCode/managed-mcp.json"
      : platform === "win32"
        ? "C:\\Program Files\\ClaudeCode\\managed-mcp.json"
        : "/etc/claude-code/managed-mcp.json";
  return yield* fileSystem.exists(managedMcpConfigPath).pipe(Effect.orElseSucceed(() => false));
});

// A worktree's .git file points at <main>/.git/worktrees/<name>, whose commondir leads back to
// <main>/.git. A bare repository has no main checkout, so its worktree keeps its own file.
// Untraced because claudeLocalSettingsDirectory already owns the span.
const mainCheckoutRoot = Effect.fnUntraced(function* (checkout: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* fileSystem.readFileString(path.join(checkout, ".git")).pipe(
    Effect.flatMap((pointer) => {
      const gitDir = parseGitfileTarget(pointer);
      if (gitDir === undefined) return Effect.succeed(checkout);
      const worktreeGitDir = path.resolve(checkout, gitDir);
      return fileSystem.readFileString(path.join(worktreeGitDir, "commondir")).pipe(
        Effect.map((commonDir) => {
          const common = path.resolve(worktreeGitDir, commonDir.trim());
          return path.basename(common) === ".git" ? path.dirname(common) : checkout;
        }),
      );
    }),
    Effect.orElseSucceed(() => checkout),
  );
});

// Claude Code keeps .claude/settings.local.json at the repository root, or in cwd outside a
// repository, on Windows, or when the root is home. Its owner check is skipped, so callers must
// stay safe when Claude Code ignores the root file.
export const claudeLocalSettingsDirectory = Effect.fn("claudeLocalSettingsDirectory")(function* (
  cwd: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if ((yield* HostProcess.Platform) === "win32") return cwd;
  for (let directory = cwd; ; directory = path.dirname(directory)) {
    const isCheckout = yield* fileSystem
      .exists(path.join(directory, ".git"))
      .pipe(Effect.orElseSucceed(() => false));
    if (isCheckout) {
      const root = yield* mainCheckoutRoot(directory);
      return root === (yield* HostProcess.HomeDirectory) ? cwd : root;
    }
    if (path.dirname(directory) === directory) return cwd;
  }
});

/**
 * Keyed on the transcript store `<configDir>/projects`, where `claude --resume`
 * reads sessions, so config dirs sharing one store share a group. HOME is not in
 * the key: with `CLAUDE_CONFIG_DIR` set it does not locate the transcript.
 */
export const makeClaudeContinuationGroupKey = Effect.fn("makeClaudeContinuationGroupKey")(
  function* (
    config: ClaudeHomeConfig,
  ): Effect.fn.Return<string, never, Path.Path | FileSystem.FileSystem> {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const configDir =
      (yield* resolveClaudeConfigDirPath(config)) ||
      path.join(yield* resolveClaudeHomePath(config), ".claude");
    return `claude:store:${yield* realPathThroughExistingAncestor(fs, path, path.join(configDir, "projects"))}`;
  },
);

/**
 * `realpath` of `target` when it exists, otherwise of its deepest existing ancestor with the
 * missing tail re-joined. The key must not change between the boot before Claude first
 * creates `projects` (or the config dir itself) and the boot after, and a symlink anywhere
 * on the way must resolve the same in both.
 */
const realPathThroughExistingAncestor = Effect.fn("realPathThroughExistingAncestor")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  target: string,
): Effect.fn.Return<string, never> {
  const tail: Array<string> = [];
  let current = target;
  while (true) {
    const real = yield* fs.realPath(current).pipe(Effect.option);
    if (Option.isSome(real)) return path.join(real.value, ...tail);
    const parent = path.dirname(current);
    if (parent === current) return target;
    tail.unshift(path.basename(current));
    current = parent;
  }
});

export const makeClaudeCapabilitiesCacheKey = Effect.fn("makeClaudeCapabilitiesCacheKey")(
  function* (
    config: ClaudeHomeConfig & Pick<ClaudeSettings, "binaryPath">,
    cwd?: string,
  ): Effect.fn.Return<string, never, Path.Path> {
    const resolvedHomePath = yield* resolveClaudeHomePath(config);
    const resolvedConfigDir = yield* resolveClaudeConfigDirPath(config);
    return `${config.binaryPath}\0${resolvedHomePath}\0${resolvedConfigDir}\0${cwd ?? ""}`;
  },
);

/** Separate spawn env from login commands to preserve literal paths, including relative inherited values. */
export const claudeSignedOutMessage = (input: {
  readonly configDir: string | undefined;
  /** FORK: the HOME a `homePath` instance runs under; its login lives in `<home>/.claude`. */
  readonly home?: string | undefined;
  readonly cwd: string;
}): string => {
  const configuration =
    input.configDir !== undefined
      ? ` from ${quotePath(input.cwd)}, with CLAUDE_CONFIG_DIR set to ${quotePath(input.configDir)}`
      : input.home !== undefined
        ? ` from ${quotePath(input.cwd)}, with HOME set to ${quotePath(input.home)}`
        : "";
  return `Claude could not authenticate. Sign in to Claude Code in this provider's settings, or run \`claude auth login\` on this environment's machine${configuration}, then start a new thread. For API-key authentication, check this instance's configured credentials.`;
};
