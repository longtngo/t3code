import {
  DEFAULT_SERVER_SETTINGS,
  SourceControlProviderKind,
  VcsProcessExitError,
  VcsProcessTimeoutError,
} from "@t3tools/contracts";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { assert, describe, it } from "@effect/vitest";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientResponse } from "effect/http";
import { ChildProcessSpawner } from "effect/process";
import * as TestClock from "effect/testing/TestClock";
import * as Tracer from "effect/Tracer";
import { userFacingSourceControlDetail } from "@t3tools/source-control-core/server/SourceControlProvider";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";

import type * as SourceControlHost from "@t3tools/source-control-core/server/SourceControlHost";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";
import * as GitHubRest from "./GitHubRest.ts";
import * as GitHubRequestPolicy from "./GitHubRequestPolicy.ts";
import * as GitHubCredentials from "./GitHubCredentials.ts";
import * as GitHubQuota from "./GitHubQuota.ts";
import { parseGitHubAuthStatus } from "./gitHubAuthStatus.ts";
import * as GitHubSourceControlProvider from "./GitHubSourceControlProvider.ts";
import * as GitHubAppSignIn from "./GitHubAppSignIn.ts";

const appSignedOut = Layer.mock(GitHubAppSignIn.GitHubAppSignIn)({
  enabled: false,
  token: () => Effect.succeedNone,
  invalidate: () => Effect.void,
});

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const processResult = (
  stdout: string,
  options?: {
    readonly stderr?: string;
    readonly exitCode?: ChildProcessSpawner.ExitCode;
  },
): SourceControlHost.SourceControlProcessOutput => ({
  exitCode: options?.exitCode ?? ChildProcessSpawner.ExitCode(0),
  stdout,
  stderr: options?.stderr ?? "",
  stdoutTruncated: false,
  stderrTruncated: false,
});

const processOutput = (
  stdout: string,
  exitCode = 0,
): SourceControlHost.SourceControlProcessOutput => ({
  exitCode: ChildProcessSpawner.ExitCode(exitCode),
  stdout,
  stderr: "",
  stdoutTruncated: false,
  stderrTruncated: false,
});

const remotesOutput = (...entries: ReadonlyArray<readonly [string, string]>) =>
  entries
    .flatMap(([name, url]) => [`${name}\t${url} (fetch)`, `${name}\t${url} (push)`])
    .join("\n");

const restResponse = (body: unknown, status = 200): GitHubRest.GitHubRestResponse => ({
  status,
  headers: {},
  body: body === undefined ? "" : encodeJson(body),
  truncated: false,
  invalidUtf8: false,
});

const node = (number: number, headRefName: string, owner = "acme") => ({
  number,
  title: `PR ${number}`,
  url: `https://github.com/acme/web/pull/${number}`,
  baseRefName: "main",
  headRefName,
  headRefOid: "f".repeat(40),
  state: "OPEN",
  isDraft: false,
  mergedAt: null,
  closedAt: null,
  isCrossRepository: owner !== "acme",
  updatedAt: "2026-01-02T00:00:00Z",
  headRepository: { name: "web", nameWithOwner: `${owner}/web` },
  headRepositoryOwner: { __typename: "User", login: owner },
});

interface GraphQlCall {
  readonly host: string;
  readonly operationName: string;
  readonly query: string;
  readonly lookups: ReadonlyArray<Readonly<Record<string, unknown>>>;
}

type GraphQlAnswer = unknown;
type GraphQlRespond = (
  lookup: Readonly<Record<string, unknown>>,
  call: GraphQlCall,
) => GraphQlAnswer | Response;

function graphQlHttp(respond: GraphQlRespond, calls: Array<GraphQlCall>) {
  return HttpClient.make((request) =>
    Effect.sync(() => {
      const sent =
        request.body._tag === "Uint8Array"
          ? (JSON.parse(new TextDecoder().decode(request.body.body)) as {
              readonly query: string;
              readonly operationName: string;
              readonly variables: Readonly<Record<string, unknown>>;
            })
          : { query: "", operationName: "", variables: {} };
      const prefixes = [
        ...new Set(Object.keys(sent.variables).flatMap((key) => /^_\d+_/.exec(key) ?? [])),
      ];
      const lookups =
        prefixes.length === 0
          ? [sent.variables]
          : prefixes.map((prefix) =>
              Object.fromEntries(
                Object.entries(sent.variables)
                  .filter(([key]) => key.startsWith(prefix))
                  .map(([key, value]) => [key.slice(prefix.length), value]),
              ),
            );
      const call: GraphQlCall = {
        host: new URL(request.url).hostname.replace(/^api\./, ""),
        operationName: sent.operationName,
        query: sent.query,
        lookups,
      };
      calls.push(call);
      const answers = lookups.map((lookup) => respond(lookup, call));
      const refusal = answers.find((answer) => answer instanceof Response);
      const response =
        refusal ??
        new Response(
          encodeJson({
            data: Object.fromEntries(
              answers.map((answer, index) => [
                prefixes.length === 0 ? "repository" : `${prefixes[index]}repository`,
                answer,
              ]),
            ),
          }),
          { headers: { "content-type": "application/json" } },
        );
      return HttpClientResponse.fromWeb(request, response);
    }),
  );
}

function harness(input: {
  readonly remotes: string;
  readonly api?: Partial<GitHubRest.GitHubRest["Service"]>;
  readonly graphql?: GraphQlRespond;
  readonly credential?: (
    host: string,
  ) => Effect.Effect<
    GitHubCredentials.GitHubCredential,
    GitHubCredentials.GitHubCredentialUnavailableError
  >;
  readonly localBranches?: ReadonlyArray<string>;
  readonly resolved?: string;
  readonly gitFailure?: unknown;
  readonly originUrls?: string;
}) {
  const git: Array<readonly [string, unknown]> = [];
  const graphqlCalls: Array<GraphQlCall> = [];
  const record =
    <A>(name: string, value: A) =>
    (args: unknown) =>
      Effect.sync(() => {
        git.push([name, args]);
        return value;
      });
  const hostGit: Partial<SourceControlHost.SourceControlHost["Service"]["git"]> = {
    execute: (args) =>
      Effect.sync(() => {
        git.push(["execute", args.args]);
        return processOutput(
          args.args[0] === "config" ? (input.originUrls ?? "git@github.com:acme/web.git\n") : "",
        );
      }),
    resolvePrimaryRemoteName: () => Effect.succeed("origin"),
    readConfigValue: () => Effect.succeed("git@github.com:acme/web.git"),
    ensureRemote: (args) =>
      Effect.sync(() => {
        git.push(["ensureRemote", args]);
        return args.preferredName;
      }),
    fetchRemoteTrackingBranch: (args) => record("fetchRemoteTrackingBranch", undefined)(args),
    setBranchUpstream: (args) => record("setBranchUpstream", undefined)(args),
    createBranch: (args) => record("createBranch", undefined)(args),
    writeConfigValue: (args) => record("writeConfigValue", undefined)(args),
    switchRef: (args) => record("switchRef", { refName: args.refName })(args) as never,
    listLocalBranchNames: () =>
      input.gitFailure === undefined
        ? Effect.succeed([...(input.localBranches ?? [])])
        : Effect.fail(input.gitFailure as never),
    resolveCommit: () => Effect.succeed({ commitSha: "abc123" }),
  };
  const host = TestSourceControlHost.layer({
    git: hostGit,
    process: {
      run: (args) =>
        Effect.succeed(
          args.args[0] === "remote"
            ? processOutput(input.remotes)
            : processOutput(input.resolved ?? "", input.resolved ? 0 : 1),
        ),
    },
  });
  const graphql =
    input.graphql ??
    (() => {
      throw new Error("Unexpected GraphQL read");
    });
  const policy = GitHubRequestPolicy.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(GitHubCredentials.GitHubCredentials, {
          get:
            input.credential ??
            ((host) =>
              Effect.succeed({
                host,
                token: Redacted.make("token"),
                source: "gh" as const,
                fingerprint: `${host}:token`,
              })),
          account: () => Effect.die("unused"),
          others: () => Effect.succeed([]),
          saved: () => Effect.succeedNone,
          fingerprint: (host, token) => Effect.succeed(`${host}:${token}`),
          invalidate: () => Effect.void,
        }),
        GitHubQuota.layer,
        SourceControlRateLimit.layer,
        appSignedOut,
      ),
    ),
  );
  const layer = Layer.mergeAll(
    host,
    appSignedOut,
    Layer.mock(GitHubRest.GitHubRest)({ withDirectory: () => (effect) => effect, ...input.api }),
    policy,
    Layer.succeed(HttpClient.HttpClient, graphQlHttp(graphql, graphqlCalls)),
    NodeServices.layer,
  );
  return { layer, git, graphqlCalls };
}

const makeProvider = (api: Partial<GitHubRest.GitHubRest["Service"]>) =>
  GitHubSourceControlProvider.make.pipe(Effect.provide(harness({ remotes: "", api }).layer));

const githubContext = (host: string) => ({
  provider: {
    kind: SourceControlProviderKind.make("github"),
    name: "GitHub",
    baseUrl: `https://${host}`,
  },
  remoteName: "origin",
  remoteUrl: `git@${host}:acme/web.git`,
});

describe("GitHubSourceControlProvider repository resolution", () => {
  // regression: #38251 an Enterprise Server's hostname need not say "github"; a gh login vouches for it
  it.effect.each([
    ["github", "github"],
    ["unknown", "unknown"],
  ] as const)("refines a remote on an unknown host the gh login reads as %s", ([seen, expected]) =>
    Effect.gen(function* () {
      const provider = yield* makeProvider({});
      const remoteUrl = "https://code.acme.test/acme/web.git";
      const identity = {
        canonicalKey: "code.acme.test/acme/web",
        locator: { source: "git-remote" as const, remoteName: "origin", remoteUrl },
        rootPath: "/repo",
        provider: SourceControlProviderKind.make("unknown"),
      };
      const refined = yield* provider.refineRepositoryIdentity!({
        identity,
        resolveContext: ({ context }) =>
          Effect.succeed({
            ...context,
            provider: { ...context.provider, kind: SourceControlProviderKind.make(seen) },
          }),
      });
      assert.deepStrictEqual(refined, {
        ...identity,
        provider: SourceControlProviderKind.make(expected),
      });
    }),
  );

  it.effect("reads the repository gh would pick from the remotes", () => {
    const paths: string[] = [];
    const { layer } = harness({
      remotes: remotesOutput(
        ["origin", "git@github.com:me/web.git"],
        ["upstream", "https://github.com/acme/web.git"],
      ),
      api: {
        rest: (input) =>
          Effect.sync(() => {
            paths.push(`${input.host} ${input.path}`);
            return restResponse({
              full_name: "acme/web",
              html_url: "https://github.com/acme/web",
              ssh_url: "git@github.com:acme/web.git",
              default_branch: "trunk\u00a0",
            });
          }),
      },
    });
    return Effect.gen(function* () {
      const gh = yield* GitHubSourceControlProvider.make;
      assert.strictEqual(yield* gh.getDefaultBranch({ cwd: "/repo" }), "trunk\u00a0");
      assert.deepStrictEqual(paths, ["github.com repos/acme/web"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("reads clone URLs on the given host before the checkout's", () => {
    const paths: string[] = [];
    const { layer } = harness({
      remotes: remotesOutput(["origin", "https://github.com/acme/web.git"]),
      api: {
        rest: (input) =>
          Effect.sync(() => {
            paths.push(`${input.host} ${input.path}`);
            return restResponse({
              full_name: "acme/web",
              html_url: `https://${input.host}/acme/web`,
              ssh_url: `git@${input.host}:acme/web.git`,
            });
          }),
      },
    });
    return Effect.gen(function* () {
      const gh = yield* GitHubSourceControlProvider.make;
      const cloneUrls = yield* gh.getRepositoryCloneUrls({
        cwd: "/repo",
        repository: "acme/web",
        host: "GitHub.Enterprise.test",
      });
      yield* gh.getRepositoryCloneUrls({ cwd: "/repo", repository: "acme/web" });
      assert.strictEqual(cloneUrls.url, "https://github.enterprise.test/acme/web");
      assert.deepStrictEqual(paths, [
        "github.enterprise.test repos/acme/web",
        "github.com repos/acme/web",
      ]);
    }).pipe(Effect.provide(layer));
  });

  it.effect.each([
    ["github", "git@github:acme/web.git"],
    ["github.com-scale", "git@github.com-scale:acme/web.git"],
    ["github.com-scale", "ssh://git@github.com-scale:22/acme/web.git"],
  ] as const)("reads an SSH alias on %s through github.com (%s)", ([host, remoteUrl]) => {
    const hosts: string[] = [];
    const { layer } = harness({
      remotes: remotesOutput(["origin", remoteUrl]),
      api: {
        rest: (input) =>
          Effect.sync(() => {
            hosts.push(`${input.host} ${input.path}`);
            return restResponse({
              full_name: "acme/web",
              html_url: "https://github.com/acme/web",
              ssh_url: "git@github.com:acme/web.git",
              default_branch: "main",
            });
          }),
      },
    });
    return Effect.gen(function* () {
      const gh = yield* GitHubSourceControlProvider.make;
      const resolveWebHost = gh.resolveRemoteWebHost;
      assert.ok(resolveWebHost);
      assert.strictEqual(
        yield* resolveWebHost({
          cwd: "/repo",
          context: { ...githubContext(host), remoteUrl },
          resolveContext: () => Effect.succeed(null),
        }),
        "github.com",
      );
      yield* gh.getDefaultBranch({ cwd: "/repo" });
      yield* gh.getDefaultBranch({
        cwd: "/repo",
        context: { ...githubContext(host), remoteUrl },
      });
      assert.deepStrictEqual(hosts, ["github.com repos/acme/web", "github.com repos/acme/web"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect.each(["sole", "upstream", "missing"])(
    "preserves an HTTPS context host with %s remotes",
    (mode) => {
      const paths: string[] = [];
      const remoteUrl = "https://github.com-scale/me/web.git";
      const { layer } = harness({
        remotes:
          mode === "missing"
            ? ""
            : remotesOutput(
                ["origin", remoteUrl],
                ...(mode === "upstream"
                  ? ([["upstream", "https://github.com/acme/web.git"]] as const)
                  : []),
              ),
        api: {
          rest: (input) =>
            Effect.sync(() => {
              paths.push(`${input.host} ${input.path}`);
              return restResponse({
                full_name: "me/web",
                html_url: "https://github.com-scale/me/web",
                ssh_url: "git@github.com-scale:me/web.git",
                default_branch: "trunk",
              });
            }),
        },
      });
      return Effect.gen(function* () {
        const gh = yield* GitHubSourceControlProvider.make;
        const resolveWebHost = gh.resolveRemoteWebHost;
        assert.ok(resolveWebHost);
        for (const url of [remoteUrl, "git@github.com-evil.example:me/web.git"]) {
          assert.strictEqual(
            yield* resolveWebHost({
              cwd: "/repo",
              context: { ...githubContext("github.com-scale"), remoteUrl: url },
              resolveContext: () => Effect.succeed(null),
            }),
            url === remoteUrl ? "github.com-scale" : "github.com-evil.example",
          );
        }
        assert.strictEqual(
          yield* gh.getDefaultBranch({
            cwd: "/repo",
            context: { ...githubContext("github.com-scale"), remoteUrl },
          }),
          "trunk",
        );
        assert.deepStrictEqual(paths, ["github.com-scale repos/me/web"]);
      }).pipe(Effect.provide(layer));
    },
  );
});

describe("GitHubSourceControlProvider change request lookups by head", () => {
  const remotes = remotesOutput(["origin", "git@github.com:acme/web.git"]);

  it.effect("filters an owner:branch selector by owner through REST", () => {
    const paths: string[] = [];
    const restNode = (number: number, mergedAt: string | null) => ({
      number,
      title: `PR ${number}`,
      html_url: `https://github.com/acme/web/pull/${number}`,
      state: mergedAt === null ? "open" : "closed",
      merged_at: mergedAt,
      closed_at: mergedAt,
      updated_at: "2026-01-02T00:00:00Z",
      base: { ref: "main", repo: { full_name: "acme/web" } },
      head: {
        ref: "main",
        sha: "f".repeat(40),
        repo: { name: "web", full_name: "me/web", owner: { login: "me", type: "User" } },
      },
    });
    const { layer, graphqlCalls } = harness({
      remotes,
      api: {
        rest: (input) =>
          Effect.sync(() => {
            paths.push(input.path);
            return restResponse([restNode(8, null), restNode(7, "2026-01-01T00:00:00Z")]);
          }),
      },
    });
    return Effect.gen(function* () {
      const gh = yield* GitHubSourceControlProvider.make;
      const probe = (ownerHeadSelector?: string) =>
        gh.headBranchProbe?.({
          headSelectors: ["me:main", "main"],
          state: "all",
          ownerHeadSelector,
        }).headSelectors;
      assert.deepStrictEqual([probe(), probe("me:main")], [["main"], ["me:main"]]);
      const read = (state: "open" | "merged") =>
        gh.listChangeRequests({ cwd: "/repo", headSelector: "me:main", state, limit: 1 });
      const [open] = yield* read("open");
      const [merged] = yield* read("merged");
      assert.deepStrictEqual(
        [open, merged].map((pr) => [pr?.number, pr?.state, pr?.headRepositoryOwnerLogin]),
        [
          [8, "open", "me"],
          [7, "merged", "me"],
        ],
      );
      assert.deepStrictEqual(
        paths.map((path) => new URL(path, "https://api.test/").searchParams.get("state")),
        ["open", "closed"],
      );
      assert.include(paths[0], "repos/acme/web/pulls?head=me%3Amain");
      yield* gh.listChangeRequests({
        cwd: "/repo",
        headSelector: "me:main",
        state: "open",
        repository: "me/web",
      });
      assert.include(paths[2], "repos/me/web/pulls?head=me%3Amain");
      assert.lengthOf(graphqlCalls, 0);
    }).pipe(Effect.provide(layer));
  });

  it.effect("maps API failures onto the errors callers handle", () => {
    let signedIn = false;
    const { layer } = harness({
      remotes,
      credential: (host) =>
        signedIn
          ? Effect.succeed({
              host,
              token: Redacted.make("token"),
              source: "gh" as const,
              fingerprint: "fp",
            })
          : Effect.fail(new GitHubCredentials.GitHubCliMissingError({ host })),
      graphql: () =>
        new Response(encodeJson({ message: "API rate limit exceeded" }), {
          status: 403,
          headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "123" },
        }),
    });
    return Effect.gen(function* () {
      const gh = yield* GitHubSourceControlProvider.make;
      const read = (headSelector: string) =>
        gh
          .listChangeRequests({ cwd: "/repo", headSelector, state: "open", limit: 1 })
          .pipe(Effect.flip, Effect.forkChild);
      const missing = yield* read("missing");
      yield* TestClock.adjust("500 millis");
      const noCredential = yield* Fiber.join(missing);
      assert.include(noCredential.detail, "No GitHub credential on the server");
      assert.strictEqual(noCredential.reason, "missing-tool");
      signedIn = true;
      const limited = yield* read("limited");
      yield* TestClock.adjust("500 millis");
      const error = yield* Fiber.join(limited);
      assert.include(
        error.detail,
        "rate limit exceeded. Requests resume at 1970-01-01 00:02:03 UTC.",
      );
      assert.propertyVal(error.cause, "retryAt", 123_000);
      assert.strictEqual(error.reason, "rate-limited");
    }).pipe(Effect.provide(layer));
  });

  it.effect("names why GitHub would not open a pull request", () => {
    let refusal: GitHubRequestPolicy.GitHubApiError =
      new GitHubRequestPolicy.GitHubApiResponseError({
        host: "github.com",
        operation: "createPullRequest",
        status: 422,
        githubErrors: ["No commits between main and feature"],
      });
    const { layer } = harness({
      remotes: remotesOutput(["origin", "git@github.com:acme/web.git"]),
      api: { rest: () => Effect.fail(refusal) },
    });
    return Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const bodyFile = yield* fs.makeTempFileScoped({ suffix: ".md" });
      yield* fs.writeFileString(bodyFile, "Body");
      const gh = yield* GitHubSourceControlProvider.make;
      const create = gh
        .createChangeRequest({
          cwd: "/repo",
          baseRefName: "main",
          headSelector: "feature",
          title: "Title",
          bodyFile,
        })
        .pipe(Effect.flip);
      const invalid = yield* create;
      assert.strictEqual(invalid.reason, "invalid");
      assert.strictEqual(
        invalid.detail,
        "GitHub returned an error: No commits between main and feature",
      );
      refusal = new GitHubRequestPolicy.GitHubApiRequestError({
        host: "github.com",
        operation: "createPullRequest",
        cause: new Error("ECONNRESET"),
      });
      assert.strictEqual((yield* create).reason, "unreachable");
      // GraphQL refuses on an HTTP 200, naming the refusal in the errors' types.
      refusal = new GitHubRequestPolicy.GitHubApiResponseError({
        host: "github.com",
        operation: "createPullRequest",
        status: 200,
        githubErrorTypes: ["FORBIDDEN"],
      });
      assert.strictEqual((yield* create).reason, "forbidden");
      refusal = new GitHubRequestPolicy.GitHubApiResponseError({
        host: "github.com",
        operation: "createPullRequest",
        status: 500,
      });
      assert.isUndefined((yield* create).reason);
    }).pipe(Effect.provide(Layer.merge(layer, NodeServices.layer)));
  });
});

describe("GitHubSourceControlProvider.getChangeRequest", () => {
  it.effect("reads a pull request by number, and by URL on its own repository", () => {
    const { layer, graphqlCalls } = harness({
      remotes: remotesOutput(["origin", "git@github.com:acme/web.git"]),
      graphql: () => ({ pullRequest: { ...node(42, "feature"), baseRefName: "main\u00a0" } }),
    });
    return Effect.gen(function* () {
      const gh = yield* GitHubSourceControlProvider.make;
      const pr = yield* gh.getChangeRequest({ cwd: "/repo", reference: "#42" });
      assert.strictEqual(pr.number, 42);
      assert.strictEqual(pr.baseRefName, "main\u00a0");
      yield* gh.getChangeRequest({
        cwd: "/repo",
        reference: "https://github.com/other/thing/pull/42",
      });
      assert.deepStrictEqual(
        graphqlCalls.flatMap((call) => call.lookups),
        [
          { owner: "acme", name: "web", number: 42 },
          { owner: "other", name: "thing", number: 42 },
        ],
      );
    }).pipe(Effect.provide(layer));
  });
});

describe("GitHubSourceControlProvider writes", () => {
  it.effect("creates a cross-repository pull request with an owner:branch head", () => {
    const requests: Array<GitHubRest.GitHubRestInput> = [];
    const { layer } = harness({
      remotes: remotesOutput(
        ["origin", "git@github.com:me/web.git"],
        ["upstream", "git@github.com:acme/web.git"],
      ),
      api: {
        rest: (input) =>
          Effect.sync(() => {
            requests.push(input);
            return restResponse({ number: 1 }, 201);
          }),
      },
    });
    return Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const bodyFile = yield* fs.makeTempFileScoped({ suffix: ".md" });
      yield* fs.writeFileString(bodyFile, "Body");
      const gh = yield* GitHubSourceControlProvider.make;
      yield* gh.createChangeRequest({
        cwd: "/repo",
        baseRefName: "main",
        headSelector: "me:feature",
        title: "Title",
        bodyFile,
      });
      assert.strictEqual(requests[0]!.method, "POST");
      assert.strictEqual(requests[0]!.path, "repos/acme/web/pulls");
      assert.strictEqual(requests[0]!.allowReserve, true);
      assert.deepStrictEqual(requests[0]!.body, {
        base: "main",
        head: "me:feature",
        title: "Title",
        body: "Body",
        maintainer_can_modify: true,
      });
      yield* gh.createChangeRequest({
        cwd: "/repo",
        baseRefName: "main",
        headSelector: "me:feature",
        title: "Title",
        bodyFile,
        draft: true,
      });
      assert.strictEqual((requests[1]!.body as { draft?: unknown }).draft, true);
    }).pipe(Effect.provide(Layer.merge(layer, NodeServices.layer)));
  });

  it.effect("creates a repository under an organization the viewer is not", () => {
    const requests: Array<string> = [];
    const { layer } = harness({
      remotes: "",
      api: {
        rest: (input) =>
          Effect.sync(() => {
            requests.push(`${input.method ?? "GET"} ${input.path}`);
            return input.path === "user"
              ? restResponse({ login: "me" })
              : restResponse({
                  full_name: "acme/new",
                  html_url: "https://github.com/acme/new",
                  ssh_url: "git@github.com:acme/new.git",
                });
          }),
      },
    });
    return Effect.gen(function* () {
      const gh = yield* GitHubSourceControlProvider.make;
      const urls = yield* gh.createRepository({
        cwd: "/repo",
        repository: "acme/new",
        visibility: "private",
      });
      assert.deepStrictEqual(urls, {
        nameWithOwner: "acme/new",
        url: "https://github.com/acme/new",
        sshUrl: "git@github.com:acme/new.git",
      });
      assert.deepStrictEqual(requests, ["GET user", "POST orgs/acme/repos"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect.each([
    {
      repository: "someone/new",
      sent: ["user", "orgs/someone/repos"],
      detail:
        "This folder publishes as me, who cannot create repositories in someone. Enter a bare name, or an organization me can create in.",
    },
    {
      repository: "Me/new",
      sent: ["user", "user/repos"],
      detail: "This folder's account me could not create the repository.",
    },
    {
      // A bare name never reads the viewer.
      repository: "new",
      sent: ["user/repos"],
      detail: "This folder's account could not create the repository.",
    },
  ])(
    "names the folder's account when it cannot create $repository",
    ({ repository, sent, detail }) => {
      const requests: Array<string> = [];
      const { layer } = harness({
        remotes: "",
        api: {
          rest: (input) => {
            requests.push(input.path);
            return input.path === "user"
              ? Effect.succeed(restResponse({ login: "me" }))
              : Effect.fail(
                  new GitHubRequestPolicy.GitHubApiNotFoundError({
                    host: input.host,
                    operation: input.operation,
                  }),
                );
          },
        },
      });
      return Effect.gen(function* () {
        const gh = yield* GitHubSourceControlProvider.make;
        const error = yield* Effect.flip(
          gh.createRepository({ cwd: "/repo", repository, visibility: "private" }),
        );
        assert.deepStrictEqual(requests, sent);
        assert.strictEqual(error.detail, detail);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("publishes a bare name without a trailing .git", () => {
    const bodies: Array<unknown> = [];
    return Effect.gen(function* () {
      const gh = yield* makeProvider({
        rest: (input) =>
          Effect.sync(() => {
            if (input.method === "POST") bodies.push(input.body);
            return restResponse({
              full_name: "me/notes",
              html_url: "https://github.com/me/notes",
              ssh_url: "git@github.com:me/notes.git",
            });
          }),
      });
      yield* gh.createRepository({ cwd: "/repo", repository: " notes.git ", visibility: "public" });
      assert.deepStrictEqual(bodies, [{ name: "notes", private: false }]);
    });
  });

  it.effect("looks up a bare repository name under the signed-in account on that host", () => {
    const requests: Array<string> = [];
    return Effect.gen(function* () {
      const gh = yield* makeProvider({
        rest: (input) =>
          Effect.sync(() => {
            requests.push(`${input.host} ${input.method ?? "GET"} ${input.path}`);
            return input.path === "user"
              ? restResponse({ login: "me" })
              : restResponse({
                  full_name: "me/notes",
                  html_url: `https://${input.host}/me/notes`,
                  ssh_url: `git@${input.host}:me/notes.git`,
                });
          }),
      });

      const urls = yield* gh.getRepositoryCloneUrls({
        cwd: "/repo",
        context: githubContext("code.example.test"),
        repository: " notes.git ",
      });

      assert.deepStrictEqual(urls, {
        nameWithOwner: "me/notes",
        url: "https://code.example.test/me/notes",
        sshUrl: "git@code.example.test:me/notes.git",
      });
      assert.deepStrictEqual(requests, [
        "code.example.test GET user",
        "code.example.test GET repos/me/notes",
      ]);
      for (const repository of ["me/", "/notes", "a/b/c/d", "", "two words"]) {
        const error = yield* Effect.flip(gh.getRepositoryCloneUrls({ cwd: "/repo", repository }));
        assert.include(error.message, "Repositories are named owner/name.");
        assert.strictEqual(
          userFacingSourceControlDetail(error.cause),
          "Repositories are named owner/name.",
        );
      }
      assert.strictEqual(requests.length, 2);
    });
  });
  it.effect("exposes only fixed repository lookup details with the resolved owner", () =>
    Effect.gen(function* () {
      const gh = yield* makeProvider({
        rest: (input) =>
          input.path === "user"
            ? Effect.succeed(restResponse({ login: "me" }))
            : input.path === "repos/me/private"
              ? Effect.fail(
                  new GitHubRequestPolicy.GitHubApiAuthenticationError({
                    host: input.host,
                    operation: input.operation,
                  }),
                )
              : Effect.fail(
                  new GitHubRequestPolicy.GitHubApiNotFoundError({
                    host: input.host,
                    operation: input.operation,
                  }),
                ),
      });
      for (const repository of ["vouch", "other/vouch"]) {
        const error = yield* Effect.flip(gh.getRepositoryCloneUrls({ cwd: "/repo", repository }));
        assert.strictEqual(
          userFacingSourceControlDetail(error.cause),
          `Repository ${repository === "vouch" ? "me/vouch" : repository} was not found. Check the owner and name and try again.`,
        );
      }
      const authError = yield* Effect.flip(
        gh.getRepositoryCloneUrls({ cwd: "/repo", repository: "me/private" }),
      );
      assert.strictEqual(userFacingSourceControlDetail(authError.cause), undefined);
    }),
  );
});

describe("GitHubSourceControlProvider.checkoutChangeRequest", () => {
  it.effect("refuses a fork checkout when the base's default branch cannot be read", () => {
    const { layer, git } = harness({
      remotes: remotesOutput(["origin", "git@github.com:acme/web.git"]),
      localBranches: ["main"],
      graphql: () => ({ pullRequest: node(6, "main", "someone") }),
      api: {
        rest: () =>
          Effect.fail(
            new GitHubRequestPolicy.GitHubApiRequestError({
              host: "github.com",
              operation: "x",
              cause: "offline",
            }),
          ),
      },
    });
    return Effect.gen(function* () {
      const gh = yield* GitHubSourceControlProvider.make;
      yield* Effect.flip(gh.checkoutChangeRequest({ cwd: "/repo", reference: "6", force: true }));
      assert.deepStrictEqual(git, []);
    }).pipe(Effect.provide(layer));
  });

  it.effect("adds a fork remote with the protocol of the URL origin fetches from", () => {
    // `git remote -v` shows origin's SSH `insteadOf` rewrite; config holds HTTPS, then an SSH push URL.
    const { layer, git } = harness({
      remotes: [
        "origin\tgit@github.com:acme/web.git (fetch)",
        "origin\tgit@github.com:acme/web.git (push)",
        "origin\tgit@github.com:acme/web.git (push)",
      ].join("\n"),
      originUrls: "https://github.com/acme/web.git\ngit@github.com:acme/web.git\n",
      graphql: () => ({ pullRequest: node(7, "feature", "someone") }),
      api: {
        rest: (input) => {
          const fullName = input.path.slice("repos/".length);
          return Effect.succeed(
            restResponse({
              full_name: fullName,
              html_url: `https://github.com/${fullName}`,
              ssh_url: `git@github.com:${fullName}.git`,
              default_branch: "main",
            }),
          );
        },
      },
    });
    return Effect.gen(function* () {
      const gh = yield* GitHubSourceControlProvider.make;
      yield* gh.checkoutChangeRequest({ cwd: "/repo", reference: "7" });
      assert.deepStrictEqual(git.find(([name]) => name === "ensureRemote")?.[1], {
        cwd: "/repo",
        preferredName: "someone",
        url: "https://github.com/someone/web",
      });
    }).pipe(Effect.provide(layer));
  });

  it.effect("keeps git's own output out of what a failed checkout reports", () => {
    const { layer } = harness({
      remotes: remotesOutput(["origin", "git@github.com:acme/web.git"]),
      gitFailure: new Error("fatal: /home/me/secret-path: permission denied"),
      graphql: () => ({ pullRequest: node(5, "feature/x") }),
    });
    return Effect.gen(function* () {
      const gh = yield* GitHubSourceControlProvider.make;
      const error = yield* gh
        .checkoutChangeRequest({ cwd: "/repo", reference: "5" })
        .pipe(Effect.flip);
      assert.strictEqual(error.detail, "The pull request could not be checked out with git.");
      assert.notInclude(error.message, "secret-path");
    }).pipe(Effect.provide(layer));
  });

  it.effect("records the branch base for gh through the host's config write", () => {
    const { layer, git } = harness({
      remotes: remotesOutput(["origin", "git@github.com:acme/web.git"]),
    });
    return Effect.gen(function* () {
      const gh = yield* GitHubSourceControlProvider.make;
      yield* gh.recordBranchBase!({ cwd: "/repo", branch: "feature", baseBranch: "main" });
      assert.deepStrictEqual(git, [
        ["writeConfigValue", { cwd: "/repo", key: "branch.feature.gh-merge-base", value: "main" }],
      ]);
    }).pipe(Effect.provide(layer));
  });

  it("names the local branch the way gh pr checkout does", () => {
    const name = (headRefName: string, isCrossRepository: boolean) =>
      GitHubSourceControlProvider.pullRequestCheckoutBranchName({
        headRefName,
        headOwner: "someone",
        isCrossRepository,
        defaultBranch: "main",
      });
    assert.strictEqual(name("main", true), "someone/main");
    assert.strictEqual(name("feature", true), "feature");
    assert.strictEqual(name("main", false), "main");
  });
});

it("accepts active authenticated GitHub accounts when another account fails", () => {
  const auth = GitHubSourceControlProvider.discovery.parseAuth(
    processResult(
      JSON.stringify({
        hosts: {
          "github.com": [
            {
              state: "success",
              active: true,
              host: "github.com",
              login: "active-user",
              tokenSource: "keyring",
              gitProtocol: "ssh",
            },
            {
              state: "error",
              active: false,
              host: "github.com",
              login: "stale-user",
              tokenSource: "keyring",
              gitProtocol: "ssh",
              error: "The token in keyring is invalid.",
            },
          ],
        },
      }),
    ),
  );

  assert.deepStrictEqual(
    {
      status: auth.status,
      account: auth.account,
      host: auth.host,
    },
    {
      status: "authenticated",
      account: Option.some("active-user"),
      host: Option.some("github.com"),
    },
  );
});

it("parses GitHub auth JSON from stdout when stderr has warnings", () => {
  const auth = GitHubSourceControlProvider.discovery.parseAuth(
    processResult(
      JSON.stringify({
        hosts: {
          "github.com": [
            {
              state: "success",
              active: true,
              host: "github.com",
              login: "active-user",
              tokenSource: "keyring",
              gitProtocol: "ssh",
            },
          ],
        },
      }),
      { stderr: "warning: ignored diagnostic from gh\n" },
    ),
  );

  assert.deepStrictEqual(
    {
      status: auth.status,
      account: auth.account,
      host: auth.host,
    },
    {
      status: "authenticated",
      account: Option.some("active-user"),
      host: Option.some("github.com"),
    },
  );
});

it("parses GitHub auth status accounts by host and active state", () => {
  assert.deepStrictEqual(
    parseGitHubAuthStatus(
      JSON.stringify({
        hosts: {
          "github.com": [
            {
              state: "success",
              active: true,
              host: "github.com",
              login: "active-user",
              tokenSource: "keyring",
              gitProtocol: "ssh",
            },
            {
              state: "error",
              active: false,
              host: "github.com",
              login: "stale-user",
              tokenSource: "keyring",
              gitProtocol: "ssh",
            },
          ],
          "github.example.test": [
            {
              state: "success",
              active: false,
              host: "github.example.test",
              login: "enterprise-user",
              tokenSource: "keyring",
              gitProtocol: "ssh",
            },
          ],
        },
      }),
    ).accounts,
    [
      {
        host: "github.com",
        account: "active-user",
        authenticated: true,
        active: true,
        error: null,
        environmentVariable: null,
      },
      {
        host: "github.com",
        account: "stale-user",
        authenticated: false,
        active: false,
        error: null,
        environmentVariable: null,
      },
      {
        host: "github.example.test",
        account: "enterprise-user",
        authenticated: true,
        active: false,
        error: null,
        environmentVariable: null,
      },
    ],
  );
});

it("reports unauthenticated when GitHub JSON has accounts but none are valid", () => {
  const auth = GitHubSourceControlProvider.discovery.parseAuth(
    processResult(
      JSON.stringify({
        hosts: {
          "github.com": [
            {
              state: "error",
              active: true,
              host: "github.com",
              login: "stale-user",
              tokenSource: "keyring",
              gitProtocol: "ssh",
              error: "The token in keyring is invalid.",
            },
          ],
        },
      }),
    ),
  );

  assert.deepStrictEqual(
    {
      status: auth.status,
      host: auth.host,
      detail: auth.detail,
    },
    {
      status: "unauthenticated",
      host: Option.some("github.com"),
      detail: Option.some("The token in keyring is invalid."),
    },
  );
});

it("reports an update hint instead of unauthenticated when gh predates --json", () => {
  const auth = GitHubSourceControlProvider.discovery.parseAuth(
    processResult("", {
      stderr: "unknown flag: --json\n\nUsage:  gh auth status [flags]\n",
      exitCode: ChildProcessSpawner.ExitCode(1),
    }),
  );

  assert.strictEqual(auth.status, "unknown");
  assert.match(
    Option.getOrElse(auth.detail, () => ""),
    /2\.81\.0/,
  );
});

it.effect.each(["pull", "issues"])(
  "resolves %s subjects on the linked host without using the checkout",
  (kind) =>
    Effect.gen(function* () {
      const provider = yield* makeProvider({
        rest: (input) => {
          assert.strictEqual(input.host, "github.com");
          assert.strictEqual(input.path, "repos/owner/repo/issues/42");
          return Effect.succeed(
            restResponse({ title: "Pairing expiry", body: "Preserve remote access", id: 1 }),
          );
        },
      });
      const lookup = provider.resolveLink?.({
        cwd: "/unrelated",
        url: new URL(`https://github.com/owner/repo/${kind}/42`),
      });
      assert.ok(lookup);
      assert.deepStrictEqual(yield* lookup, {
        title: "Pairing expiry",
        body: "Preserve remote access",
      });
      for (const url of [
        "https://github.com/owner/repo",
        "https://github.attacker.test/owner/repo/issues/42",
      ]) {
        assert.strictEqual(
          provider.resolveLink?.({ cwd: "/unrelated", url: new URL(url) }),
          undefined,
        );
      }
    }),
);

it.effect.each(["read", "decode"] as const)(
  "retains the %s failure without exposing its raw contents",
  (stage) =>
    Effect.gen(function* () {
      const cause = new GitHubRequestPolicy.GitHubApiResponseError({
        host: "github.com",
        operation: "resolveLink",
        status: 500,
      });
      const provider = yield* makeProvider({
        rest: () =>
          stage === "read"
            ? Effect.fail(cause)
            : Effect.succeed({ ...restResponse(undefined), body: "private response text" }),
      });
      const lookup = provider.resolveLink?.({
        cwd: "/repo",
        url: new URL("https://github.com/owner/repo/issues/42"),
      });
      assert.ok(lookup);
      const error = yield* Effect.flip(lookup);
      assert.strictEqual(error.operation, stage === "read" ? "resolveLink" : "resolveLink.decode");
      assert.strictEqual(error.detail, "The linked subject could not be read.");
      assert.notInclude(error.message, "private response text");
      if (stage === "read") assert.strictEqual(error.cause, cause);
      else assert.propertyVal(error.cause, "_tag", "SchemaError");
    }),
);

const multiAccountStatus = (extra: ReadonlyArray<Record<string, unknown>> = []) =>
  processResult(
    JSON.stringify({
      hosts: {
        "github.com": [
          { state: "success", active: true, host: "github.com", login: "personal" },
          { state: "success", active: false, host: "github.com", login: "work" },
          ...extra,
        ],
        "ghe.acme.test": [
          { state: "error", active: true, host: "ghe.acme.test", login: "jm", error: "expired" },
        ],
      },
    }),
  );

it("reports every gh login and leads with the account Settings pin", () => {
  const auth = GitHubSourceControlProvider.parseGitHubAuth(multiAccountStatus(), {
    hosts: { "github.com": { account: "work", enabled: true } },
    tokens: {},
    signIns: {},
  });
  assert.deepStrictEqual(auth.account, Option.some("work"));
  assert.deepStrictEqual(auth.accounts, [
    { host: "github.com", account: "personal", active: true, authenticated: true },
    { host: "github.com", account: "work", active: false, authenticated: true },
    { host: "ghe.acme.test", account: "jm", active: true, authenticated: false, error: "expired" },
  ]);
});

it("reports unauthenticated when Settings turn off every signed-in host", () => {
  const auth = GitHubSourceControlProvider.parseGitHubAuth(multiAccountStatus(), {
    hosts: { "github.com": { enabled: false } },
    tokens: {},
    signIns: {},
  });
  assert.strictEqual(auth.status, "unauthenticated");
  assert.deepStrictEqual(
    auth.detail,
    Option.some(
      "Every GitHub host gh is signed in to is turned off in Settings → Source control & issues.",
    ),
  );
});

it("names the environment token that overrides the Settings choice", () => {
  const auth = GitHubSourceControlProvider.parseGitHubAuth(
    multiAccountStatus([
      {
        state: "success",
        active: false,
        host: "github.com",
        login: "bot",
        tokenSource: "GH_TOKEN",
      },
    ]),
    { hosts: { "github.com": { account: "work", enabled: true } }, tokens: {}, signIns: {} },
    { GH_TOKEN: "env-token" },
  );
  assert.deepStrictEqual(auth.account, Option.some("bot"));
  assert.deepStrictEqual(
    auth.detail,
    Option.some(
      "Using GH_TOKEN from the server environment; it overrides the account chosen in Settings.",
    ),
  );
  assert.strictEqual(auth.accounts?.[2]?.environmentVariable, "GH_TOKEN");
});

it("names an enterprise token only for the host GH_HOST names", () => {
  // gh lists the env-token login and the stored login together, and names GH_ENTERPRISE_TOKEN
  // for the former whichever host GH_HOST names.
  const status = processResult(
    JSON.stringify({
      hosts: {
        "ghe.corp.example": [
          {
            state: "success",
            active: true,
            host: "ghe.corp.example",
            login: "jm",
            tokenSource: "GH_ENTERPRISE_TOKEN",
          },
          {
            state: "success",
            active: false,
            host: "ghe.corp.example",
            login: "bob",
            tokenSource: "keyring",
          },
        ],
      },
    }),
  );
  const settings = { hosts: {}, tokens: {}, signIns: {} };
  const unset = GitHubSourceControlProvider.parseGitHubAuth(status, settings, {
    GH_ENTERPRISE_TOKEN: "enterprise-token",
  });
  assert.deepStrictEqual(unset.accounts, [
    { host: "ghe.corp.example", account: "bob", active: false, authenticated: true },
  ]);
  assert.deepStrictEqual(unset.account, Option.some("bob"));
  assert.deepStrictEqual(unset.detail, Option.none());
  const named = GitHubSourceControlProvider.parseGitHubAuth(status, settings, {
    GH_ENTERPRISE_TOKEN: "enterprise-token",
    GH_HOST: "ghe.corp.example",
  });
  assert.strictEqual(named.accounts?.length, 2);
  assert.strictEqual(named.accounts?.[0]?.environmentVariable, "GH_ENTERPRISE_TOKEN");
});

it("says how to use an enterprise token when it is the host's only login", () => {
  const status = processResult(
    JSON.stringify({
      hosts: {
        "ghe.corp.example": [
          {
            state: "success",
            active: true,
            host: "ghe.corp.example",
            login: "jm",
            tokenSource: "GH_ENTERPRISE_TOKEN",
          },
        ],
      },
    }),
  );
  const auth = GitHubSourceControlProvider.parseGitHubAuth(
    status,
    { hosts: {}, tokens: {}, signIns: {} },
    { GH_ENTERPRISE_TOKEN: "x" },
  );
  assert.strictEqual(auth.status, "unauthenticated");
  assert.deepStrictEqual(
    auth.detail,
    Option.some(
      "GH_ENTERPRISE_TOKEN is used only for the host GH_HOST names. Set GH_HOST=ghe.corp.example or run `gh auth login --hostname ghe.corp.example`.",
    ),
  );
});

it.live.each([
  "git@code.example.test:team/project.git",
  "ssh://git@code.example.test/team/project.git",
  "https://code.example.test/team/project.git",
])("keeps Enterprise operations on the selected remote: %s", (remoteUrl) => {
  const rest: GitHubRest.GitHubRestInput[] = [];
  const pr = {
    ...node(42, "feature", "team"),
    url: "https://code.example.test/team/project/pull/42",
    isCrossRepository: false,
    headRepository: { name: "project", nameWithOwner: "team/project" },
  };
  const api = {
    rest: (input: GitHubRest.GitHubRestInput) =>
      Effect.sync(() => {
        rest.push(input);
        return restResponse({
          full_name: "team/project",
          html_url: `https://${input.host}/team/project`,
          ssh_url: `git@${input.host}:team/project.git`,
          default_branch: "main",
        });
      }),
  };
  const { layer, git, graphqlCalls } = harness({
    remotes: remotesOutput(
      ["origin", "git@github.com:team/project.git"],
      ["enterprise", remoteUrl],
    ),
    api,
    graphql: (_, call) =>
      call.operationName === "PullRequestByNumber"
        ? { pullRequest: pr }
        : { pullRequests: { nodes: [pr] } },
  });
  return Effect.gen(function* () {
    const provider = yield* GitHubSourceControlProvider.make;
    const fs = yield* FileSystem.FileSystem;
    const bodyFile = yield* fs.makeTempFileScoped({ suffix: ".md" });
    yield* fs.writeFileString(bodyFile, "Enterprise PR");
    const input = {
      cwd: "/repo",
      context: {
        provider: {
          kind: SourceControlProviderKind.make("github"),
          name: "GitHub Self-Hosted",
          baseUrl: "https://code.example.test",
        },
        remoteName: "enterprise",
        remoteUrl,
      },
    };
    for (const state of ["open", "closed"] as const) {
      const prs = yield* provider.listChangeRequests({
        ...input,
        state,
        headSelector: "feature",
      });
      assert.strictEqual(prs[0]?.url, "https://code.example.test/team/project/pull/42");
    }
    yield* provider.getChangeRequest({ ...input, reference: "42" });
    yield* provider.getChangeRequest({ ...input, reference: "feature" });
    yield* provider.createChangeRequest({
      ...input,
      baseRefName: "main",
      headSelector: "feature",
      title: "PR",
      bodyFile,
    });
    assert.strictEqual(yield* provider.getDefaultBranch(input), "main");
    yield* provider.checkoutChangeRequest({ ...input, reference: "42" });
    yield* provider.getRepositoryCloneUrls({ ...input, repository: "team/other" });
    yield* provider.getRepositoryCloneUrls({ ...input, repository: "github.com/team/explicit" });
    const lookups = graphqlCalls.flatMap((call) =>
      call.lookups.map(({ owner, name }) => [call.host, owner, name]),
    );
    assert.deepStrictEqual(
      lookups,
      Array.from({ length: 5 }, () => ["code.example.test", "team", "project"]),
    );
    assert.deepStrictEqual(
      rest.map(({ host, path }) => [host, path]),
      [
        ["code.example.test", "repos/team/project/pulls"],
        ["code.example.test", "repos/team/project"],
        ["code.example.test", "repos/team/other"],
        ["github.com", "repos/team/explicit"],
      ],
    );
    assert.deepStrictEqual(git.find(([name]) => name === "createBranch")?.[1], {
      cwd: "/repo",
      branch: "feature",
      startPoint: "refs/remotes/enterprise/feature",
    });
    assert.deepStrictEqual(git.find(([name]) => name === "fetchRemoteTrackingBranch")?.[1], {
      cwd: "/repo",
      remoteName: "enterprise",
      remoteBranch: "feature",
    });
  }).pipe(Effect.provide(layer), Effect.provideService(HostProcess.Environment, {}));
});

it.effect.each([
  { host: "github.com", resolved: "", envRepository: "", expected: "acme/web" },
  {
    host: "code.example.test",
    resolved: "remote.origin.gh-resolved base",
    envRepository: "",
    expected: "me/web",
  },
  {
    host: "github.com",
    resolved: "remote.upstream.gh-resolved acme/other",
    envRepository: "",
    expected: "acme/other",
  },
  {
    host: "code.example.test",
    resolved: "",
    envRepository: "chosen/repo",
    expected: "chosen/repo",
  },
])(
  "preserves repository precedence on $host: $resolved $envRepository",
  ({ host, resolved, envRepository, expected }) => {
    const targets: string[] = [];
    const { layer } = harness({
      remotes: remotesOutput(
        ["origin", `git@${host}:me/web.git`],
        ["upstream", `git@${host}:acme/web.git`],
      ),
      resolved,
      api: {
        rest: (input) =>
          Effect.sync(() => {
            targets.push(`${input.host}/${input.path}`);
            return restResponse({
              full_name: expected,
              html_url: `https://${host}/${expected}`,
              ssh_url: `git@${host}:${expected}.git`,
              default_branch: "main",
            });
          }),
      },
    });
    return Effect.gen(function* () {
      const provider = yield* GitHubSourceControlProvider.make;
      const fs = yield* FileSystem.FileSystem;
      const bodyFile = yield* fs.makeTempFileScoped();
      yield* fs.writeFileString(bodyFile, "Body");
      const input = {
        cwd: "/repo",
        context: {
          provider: {
            kind: SourceControlProviderKind.make("github"),
            name: "GitHub",
            baseUrl: `https://${host}`,
          },
          remoteName: "origin",
          remoteUrl: `git@${host}:me/web.git`,
        },
      };
      yield* provider.getDefaultBranch(input);
      yield* provider.createChangeRequest({
        ...input,
        baseRefName: "main",
        headSelector: "me:feature",
        title: "PR",
        bodyFile,
      });
      assert.deepStrictEqual(targets, [
        `${host}/repos/${expected}`,
        `${host}/repos/${expected}/pulls`,
      ]);
      assert.deepStrictEqual(
        yield* provider.createsChangeRequestsIn!({ ...input, repository: "me/web" }),
        expected === "me/web",
      );
    }).pipe(
      Effect.provide(layer),
      Effect.provideService(HostProcess.Environment, { GH_REPO: envRepository }),
    );
  },
);

it.effect("says a GH_REPO naming a renamed remote's current name targets that remote", () => {
  // GitHub serves a renamed repository under both names with one id.
  const repository = restResponse({
    id: 1153130349,
    full_name: "octo/new-name",
    html_url: "https://github.com/octo/new-name",
    ssh_url: "git@github.com:octo/new-name.git",
    default_branch: "main",
  });
  const { layer } = harness({
    remotes: remotesOutput(["origin", "git@github.com:octo/old-name.git"]),
    resolved: "",
    api: { rest: () => Effect.succeed(repository) },
  });
  return Effect.gen(function* () {
    const provider = yield* GitHubSourceControlProvider.make;
    const targets = yield* provider.createsChangeRequestsIn!({
      cwd: "/repo",
      context: {
        provider: {
          kind: SourceControlProviderKind.make("github"),
          name: "GitHub",
          baseUrl: "https://github.com",
        },
        remoteName: "origin",
        remoteUrl: "git@github.com:octo/old-name.git",
      },
      repository: "octo/old-name",
    });
    assert.isTrue(targets);
  }).pipe(
    Effect.provide(layer),
    Effect.provideService(HostProcess.Environment, { GH_REPO: "octo/new-name" }),
  );
});

it.effect(
  "says a GH_REPO naming an unparseable host falls back to the remotes, as creation does",
  () => {
    const { layer } = harness({
      remotes: remotesOutput(["upstream", "git@github.com:acme/web.git"]),
      resolved: "",
      api: {},
    });
    return Effect.gen(function* () {
      const provider = yield* GitHubSourceControlProvider.make;
      const targets = yield* provider.createsChangeRequestsIn!({
        cwd: "/repo",
        context: {
          provider: {
            kind: SourceControlProviderKind.make("github"),
            name: "GitHub",
            baseUrl: "https://github.com",
          },
          remoteName: "upstream",
          remoteUrl: "git@github.com:acme/web.git",
        },
        repository: "acme/web",
      });
      assert.isTrue(targets);
    }).pipe(
      Effect.provide(layer),
      Effect.provideService(HostProcess.Environment, { GH_REPO: "bad host/acme/web" }),
    );
  },
);

describe("per-folder account", () => {
  /** Each folder's remote, and the login git's config names there. */
  const FOLDERS: Record<string, { readonly remote: string; readonly login: string }> = {
    "/x": { remote: "git@github.com:acme/web.git", login: "alice" },
    "/x2": { remote: "git@github.com:acme/web.git", login: "alice" },
    "/y": { remote: "git@github.com:acme/api.git", login: "bob" },
  };

  /** One request as GitHub received it; an aliased GraphQL batch is split into its lookups. */
  interface Sent {
    readonly url: string;
    readonly authorization: string | undefined;
    readonly lookups: ReadonlyArray<Readonly<Record<string, unknown>>>;
  }

  const forkPullRequest = {
    number: 1,
    title: "Fork change",
    url: "https://github.com/acme/api/pull/1",
    baseRefName: "main",
    headRefName: "feature",
    headRefOid: "abc123",
    state: "OPEN",
    isDraft: false,
    mergedAt: null,
    closedAt: null,
    updatedAt: "2026-10-21T00:00:00.000Z",
    isCrossRepository: true,
    headRepository: { name: "api", nameWithOwner: "carol/api" },
    headRepositoryOwner: { __typename: "User", login: "carol" },
  };

  /** The provider over the real transport and credential resolver, with a fake git, gh and HTTP. */
  const stack = () => {
    const sent: Array<Sent> = [];
    const http = Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) => {
        const { variables = {} } =
          request.body._tag === "Uint8Array"
            ? (JSON.parse(new TextDecoder().decode(request.body.body)) as {
                readonly variables?: Readonly<Record<string, unknown>>;
              })
            : {};
        const prefixes = [
          ...new Set(Object.keys(variables).flatMap((key) => /^_\d+_/.exec(key) ?? [])),
        ];
        const lookups = prefixes.map((prefix) =>
          Object.fromEntries(
            Object.entries(variables)
              .filter(([key]) => key.startsWith(prefix))
              .map(([key, value]) => [key.slice(prefix.length), value]),
          ),
        );
        sent.push({ url: request.url, authorization: request.headers.authorization, lookups });
        // A lookup by number is not batched, so it has no alias; answer a fork's pull request.
        const answer = request.url.endsWith("/graphql")
          ? prefixes.length === 0
            ? { data: { repository: { pullRequest: forkPullRequest } } }
            : {
                data: Object.fromEntries(
                  prefixes.map((prefix) => [
                    `${prefix}repository`,
                    { pullRequests: { nodes: [] } },
                  ]),
                ),
              }
          : {
              number: 1,
              login: "bob",
              full_name: "bob/new",
              html_url: "https://github.com/bob/new",
              ssh_url: "git@github.com:bob/new.git",
            };
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(encodeJson(answer), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
          ),
        );
      }),
    );
    const run: SourceControlHost.SourceControlHost["Service"]["process"]["run"] = (input) => {
      const folder = FOLDERS[input.cwd];
      if (input.command === "gh") {
        return Effect.succeed(
          processOutput(`token-for-${input.args[input.args.indexOf("--user") + 1]}\n`),
        );
      }
      if (input.args.includes("credential")) {
        return Effect.succeed(
          processOutput(
            `protocol=https\nhost=github.com\nusername=${folder?.login}\npassword=pw\n`,
          ),
        );
      }
      return Effect.succeed(
        input.args[0] === "remote"
          ? processOutput(remotesOutput(["origin", folder?.remote ?? ""]))
          : processOutput("", 1),
      );
    };
    const layer = GitHubRest.layerWithDependencies.pipe(
      Layer.provideMerge(SourceControlRateLimit.layer),
      Layer.provideMerge(http),
      Layer.provideMerge(TestSourceControlHost.layer({ process: { run } })),
      Layer.provideMerge(Layer.succeed(HostProcess.Environment, {})),
      Layer.provideMerge(FeatureFlags.layerTest()),
      Layer.provide(NodeCrypto.layer),
      // gh's D-Bus probe must not touch the real disk: real I/O outlasts the TestClock batch window.
      Layer.provide(FileSystem.layerNoop({})),
      Layer.provideMerge(NodeServices.layer),
    );
    return { layer, sent };
  };

  it.effect("never puts two accounts in one head lookup", () => {
    const { layer, sent } = stack();
    return Effect.gen(function* () {
      const gh = yield* GitHubSourceControlProvider.make;
      const lookups = yield* Effect.forEach(
        [
          ["/x", "feature/x"],
          ["/y", "feature/y"],
          ["/x2", "feature/x2"],
        ] as const,
        ([cwd, headSelector]) =>
          gh.listChangeRequests({ cwd, headSelector, state: "open", limit: 1 }),
        { concurrency: "unbounded" },
      ).pipe(Effect.forkChild);
      yield* TestClock.adjust("1 second");
      yield* Fiber.join(lookups);
      assert.deepStrictEqual(
        sent
          .map((request) => ({
            authorization: request.authorization,
            lookups: request.lookups
              .map((lookup) => `${lookup.owner}/${lookup.name}:${lookup.head}`)
              .toSorted(),
          }))
          .toSorted((a, b) => (a.authorization ?? "").localeCompare(b.authorization ?? "")),
        [
          {
            authorization: "Bearer token-for-alice",
            lookups: ["acme/web:feature/x", "acme/web:feature/x2"],
          },
          { authorization: "Bearer token-for-bob", lookups: ["acme/api:feature/y"] },
        ],
      );
    }).pipe(Effect.provide(layer));
  });

  it.effect("reads a pull request by number as the folder's account", () => {
    const { layer, sent } = stack();
    return Effect.gen(function* () {
      const gh = yield* GitHubSourceControlProvider.make;
      yield* gh.getChangeRequest({ cwd: "/y", reference: "#1" });
      assert.deepStrictEqual(
        sent.map((request) => [request.url, request.authorization]),
        [["https://api.github.com/graphql", "Bearer token-for-bob"]],
      );
    }).pipe(Effect.provide(layer));
  });

  it.effect(
    "checks out a fork's pull request reading its repositories as the folder's account",
    () => {
      const { layer, sent } = stack();
      return Effect.gen(function* () {
        const gh = yield* GitHubSourceControlProvider.make;
        // The fake git cannot finish a checkout; every GitHub read before it is what is checked.
        yield* Effect.exit(gh.checkoutChangeRequest({ cwd: "/y", reference: "#1" }));
        const reads = sent.filter((request) => request.url.includes("/repos/"));
        assert.isAbove(reads.length, 0);
        assert.deepStrictEqual(
          [...new Set(sent.map((request) => request.authorization))],
          ["Bearer token-for-bob"],
        );
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("opens a pull request as the folder's account", () => {
    const { layer, sent } = stack();
    return Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const bodyFile = yield* fs.makeTempFileScoped({ suffix: ".md" });
      yield* fs.writeFileString(bodyFile, "Body");
      const gh = yield* GitHubSourceControlProvider.make;
      yield* gh.createChangeRequest({
        cwd: "/x",
        baseRefName: "main",
        headSelector: "feature",
        title: "Title",
        bodyFile,
      });
      assert.deepStrictEqual(
        sent.map((request) => [request.url, request.authorization]),
        [["https://api.github.com/repos/acme/web/pulls", "Bearer token-for-alice"]],
      );
    }).pipe(Effect.provide(layer), Effect.scoped);
  });

  it.effect("publishes and looks up a fork as the folder's account", () => {
    const { layer, sent } = stack();
    return Effect.gen(function* () {
      const gh = yield* GitHubSourceControlProvider.make;
      yield* gh.createRepository({ cwd: "/y", repository: "bob/new", visibility: "private" });
      yield* gh.getRepositoryCloneUrls({ cwd: "/y", repository: "new" });
      // A lookup that named no folder runs in the server's own, which must not pick the account.
      yield* gh.getRepositoryCloneUrls({ cwd: "/y", cwdIsServerDefault: true, repository: "new" });
      assert.deepStrictEqual(
        sent.map((request) => [request.url, request.authorization]),
        [
          ["https://api.github.com/user", "Bearer token-for-bob"],
          ["https://api.github.com/user/repos", "Bearer token-for-bob"],
          ["https://api.github.com/user", "Bearer token-for-bob"],
          ["https://api.github.com/repos/bob/new", "Bearer token-for-bob"],
          ["https://api.github.com/user", "Bearer token-for-auth"],
          ["https://api.github.com/repos/bob/new", "Bearer token-for-auth"],
        ],
      );
    }).pipe(Effect.provide(layer));
  });

  it.effect("publishes an owner-less name under the folder's account, not the active login", () => {
    const { layer, sent } = stack();
    return Effect.gen(function* () {
      const gh = yield* GitHubSourceControlProvider.make;
      yield* gh.createRepository({ cwd: "/y", repository: "new", visibility: "private" });
      assert.deepStrictEqual(
        sent.map((request) => [request.url, request.authorization]),
        [["https://api.github.com/user/repos", "Bearer token-for-bob"]],
      );
    }).pipe(Effect.provide(layer));
  });
});

describe("clone lookups with any signed-in account", () => {
  interface Scenario {
    readonly active?: string;
    /** host -> stored logins as `gh auth status` lists them, the active one included. */
    readonly stored?: Record<
      string,
      ReadonlyArray<{ readonly login: string; readonly state?: string }>
    >;
    /** Logins `gh auth token --user` cannot hand over. */
    readonly signedOut?: ReadonlyArray<string>;
    /** Tokens that can see each repository path; everything else is a 404. */
    readonly visible?: Record<string, ReadonlyArray<string>>;
    readonly firstStatus?: number;
    /** What each token gets for a repository read instead of the visibility answer. */
    readonly statusByToken?: Record<string, number>;
    readonly env?: Record<string, string>;
    readonly hosts?: Record<string, { readonly account?: string }>;
    readonly tokens?: Record<string, string>;
    readonly folders?: Record<string, string>;
    readonly statusExit?: number;
    readonly statusFails?: boolean;
    /** False makes the fake list every host's logins, as a gh that ignored `--hostname` would. */
    readonly honourHostname?: boolean;
  }

  const stack = (scenario: Scenario) => {
    const active = scenario.active ?? "bob";
    const sent: Array<{ readonly url: string; readonly authorization: string | undefined }> = [];
    const statusCalls: Array<ReadonlyArray<string>> = [];
    const spans: Array<Tracer.NativeSpan> = [];
    const http = Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) => {
        sent.push({ url: request.url, authorization: request.headers.authorization });
        const url = new URL(request.url);
        const path = url.pathname.replace(/^\/api\/v3/, "");
        const token = (request.headers.authorization ?? "").replace("Bearer ", "");
        const status =
          sent.length === 1 && scenario.firstStatus !== undefined
            ? scenario.firstStatus
            : path !== "/user" && scenario.statusByToken?.[token] !== undefined
              ? scenario.statusByToken[token]
              : path === "/user" || (scenario.visible?.[path] ?? []).includes(token)
                ? 200
                : 404;
        const name = path.split("/").slice(2).join("/");
        const body =
          status !== 200
            ? { message: "Not Found" }
            : path === "/user"
              ? { login: token.replace("token-for-", "") }
              : {
                  full_name: name,
                  html_url: `https://${url.host}/${name}`,
                  ssh_url: `git@${url.host}:${name}.git`,
                };
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(encodeJson(body), {
              status,
              headers: {
                "content-type": "application/json",
                ...(status === 429 ? { "retry-after": "60" } : {}),
              },
            }),
          ),
        );
      }),
    );
    const run: SourceControlHost.SourceControlHost["Service"]["process"]["run"] = (input) => {
      if (input.command === "gh" && input.args[1] === "status") {
        statusCalls.push(input.args);
        if (scenario.statusFails === true) {
          return Effect.fail(
            new VcsProcessTimeoutError({
              operation: input.operation,
              command: input.command,
              cwd: input.cwd,
              timeoutMs: 10_000,
            }),
          );
        }
        const host = input.args[input.args.indexOf("--hostname") + 1];
        const hosts = Object.fromEntries(
          Object.entries(scenario.stored ?? {})
            .filter(([entryHost]) => scenario.honourHostname === false || entryHost === host)
            .map(([entryHost, logins]) => [
              entryHost,
              logins.map(({ login, state }) => ({
                state: state ?? "success",
                active: login === active,
                host: entryHost,
                login,
                tokenSource: "keyring",
                gitProtocol: "https",
              })),
            ]),
        );
        const exitCode = scenario.statusExit ?? 0;
        // The real runner fails a non-zero exit unless the caller allows it.
        return exitCode !== 0 && input.allowNonZeroExit !== true
          ? Effect.fail(
              new VcsProcessExitError({
                operation: input.operation,
                command: input.command,
                cwd: input.cwd,
                exitCode,
                detail: "exit",
              }),
            )
          : Effect.succeed(processOutput(encodeJson({ hosts }), exitCode));
      }
      if (input.command === "gh") {
        const at = input.args.indexOf("--user");
        const user = at === -1 ? active : input.args[at + 1];
        return Effect.succeed(
          processOutput(
            user !== undefined && scenario.signedOut?.includes(user) ? "" : `token-for-${user}\n`,
          ),
        );
      }
      const login = scenario.folders?.[input.cwd];
      return Effect.succeed(
        login === undefined
          ? processOutput("", 1)
          : processOutput(`protocol=https\nhost=github.com\nusername=${login}\npassword=pw\n`),
      );
    };
    const settings = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      sourceControlHosts: {
        github: {
          hosts: Object.fromEntries(
            Object.entries(scenario.hosts ?? {}).map(([host, choice]) => [
              host,
              { enabled: true, ...choice },
            ]),
          ),
          tokens: scenario.tokens ?? {},
        },
      },
    });
    const layer = GitHubRest.layerWithDependencies.pipe(
      Layer.provideMerge(SourceControlRateLimit.layer),
      Layer.provideMerge(http),
      Layer.provideMerge(TestSourceControlHost.layer({ settings, process: { run } })),
      Layer.provideMerge(Layer.succeed(HostProcess.Environment, scenario.env ?? {})),
      Layer.provideMerge(FeatureFlags.layerTest()),
      Layer.provide(NodeCrypto.layer),
      Layer.provideMerge(NodeServices.layer),
    );
    const tracer = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options);
        spans.push(span);
        return span;
      },
    });
    return { layer, sent, statusCalls, spans, tracer };
  };

  const lookup = (repository: string, cwd: string | null = null, anyAccount = true) =>
    GitHubSourceControlProvider.make.pipe(
      Effect.flatMap((gh) =>
        gh.getRepositoryCloneUrls(
          cwd === null
            ? { cwd: "/server", cwdIsServerDefault: true, repository, anyAccount }
            : { cwd, repository, anyAccount },
        ),
      ),
    );

  const senders = (sent: ReadonlyArray<{ readonly authorization: string | undefined }>) =>
    sent.map((request) => (request.authorization ?? "").replace("Bearer token-for-", ""));

  const THREE = { "github.com": [{ login: "bob" }, { login: "alice" }, { login: "carol" }] };

  it.effect("finds a repository only a non-active stored login can see", () => {
    const { layer, sent } = stack({
      stored: { "github.com": [{ login: "bob" }, { login: "alice" }] },
      visible: { "/repos/acme/secret": ["token-for-alice"] },
    });
    return Effect.gen(function* () {
      const urls = yield* lookup("acme/secret");
      assert.strictEqual(urls.nameWithOwner, "acme/secret");
      assert.deepStrictEqual(senders(sent), ["bob", "alice"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect.each([
    { label: "a saved token", scenario: { tokens: { "github.com": "saved" } } },
    { label: "an environment token", scenario: { env: { GH_TOKEN: "envtok" } } },
    { label: "a Settings pin", scenario: { hosts: { "github.com": { account: "bob" } } } },
    {
      label: "a Settings pin that fell back to the active login",
      scenario: { hosts: { "github.com": { account: "dave" } }, signedOut: ["dave"] },
    },
  ] satisfies ReadonlyArray<{ readonly label: string; readonly scenario: Scenario }>)(
    "never retries under $label",
    ({ scenario }) => {
      const { layer, sent, statusCalls } = stack({
        stored: THREE,
        visible: { "/repos/acme/secret": ["token-for-alice"] },
        ...scenario,
      });
      return Effect.gen(function* () {
        yield* Effect.flip(lookup("acme/secret"));
        assert.strictEqual(sent.length, 1);
        assert.strictEqual(statusCalls.length, 0);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("never retries a caller that already pinned a credential", () => {
    const { layer, sent } = stack({ stored: THREE });
    return Effect.gen(function* () {
      yield* Effect.flip(
        lookup("acme/secret").pipe(
          Effect.provideService(GitHubRequestPolicy.PinnedGitHubCredential, {
            host: "github.com",
            token: Redacted.make("token-for-bob"),
            source: "folder",
            credentialFingerprint: "pin",
          }),
        ),
      );
      assert.strictEqual(sent.length, 1);
    }).pipe(Effect.provide(layer));
  });

  it.effect("stops at the first login that can see the repository", () => {
    const { layer, sent } = stack({
      stored: THREE,
      visible: { "/repos/acme/secret": ["token-for-alice", "token-for-carol"] },
    });
    return Effect.gen(function* () {
      yield* lookup("acme/secret");
      assert.deepStrictEqual(senders(sent), ["bob", "alice"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("tries only the lookup host's logins, even when gh lists every host", () => {
    const { layer, sent } = stack({
      honourHostname: false,
      stored: {
        "github.com": [{ login: "alice" }],
        "ghe.example.com": [{ login: "bob" }, { login: "erin" }],
      },
      visible: { "/repos/acme/secret": ["token-for-alice"] },
    });
    return Effect.gen(function* () {
      yield* Effect.flip(lookup("ghe.example.com/acme/secret"));
      assert.deepStrictEqual(senders(sent), ["bob", "erin"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect.each([401, 429, 500])("never retries a %s", (status) => {
    const { layer, sent } = stack({ stored: THREE, firstStatus: status });
    return Effect.gen(function* () {
      yield* Effect.flip(lookup("acme/secret"));
      assert.strictEqual(sent.length, 1);
    }).pipe(Effect.provide(layer));
  });

  it.effect("returns the original not-found when no login can see it", () => {
    const { layer, sent } = stack({ stored: THREE });
    return Effect.gen(function* () {
      const error = yield* Effect.flip(lookup("acme/typo"));
      assert.include(error.message, "was not found");
      assert.deepStrictEqual(senders(sent), ["bob", "alice", "carol"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect.each([401, 500])(
    "reports the original not-found when the other login answers %s",
    (status) => {
      const { layer, sent } = stack({
        stored: { "github.com": [{ login: "bob" }, { login: "alice" }] },
        statusByToken: { "token-for-alice": status },
      });
      return Effect.gen(function* () {
        const error = yield* Effect.flip(lookup("acme/secret"));
        assert.include(error.message, "was not found");
        assert.deepStrictEqual(senders(sent), ["bob", "alice"]);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect.each([401, 500])("moves on to the next login after one answers %s", (status) => {
    const { layer, sent } = stack({
      stored: { "github.com": [{ login: "bob" }, { login: "alice" }, { login: "carol" }] },
      statusByToken: { "token-for-alice": status },
      visible: { "/repos/acme/secret": ["token-for-carol"] },
    });
    return Effect.gen(function* () {
      yield* lookup("acme/secret");
      assert.deepStrictEqual(senders(sent), ["bob", "alice", "carol"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("skips a signed-out login and names each retry's real sender", () => {
    const { layer, sent, spans, tracer } = stack({
      stored: { "github.com": [{ login: "carol" }, { login: "bob" }, { login: "alice" }] },
      folders: { "/parent": "alice" },
      signedOut: ["carol"],
    });
    return Effect.gen(function* () {
      yield* Effect.flip(lookup("acme/secret", "/parent"));
      assert.deepStrictEqual(senders(sent), ["alice", "bob"]);
      assert.deepStrictEqual(
        spans
          .filter((span) => span.name === "GitHubRest.send")
          .map((span) => span.attributes.get("github.credential.account") ?? null),
        ["alice", "bob"],
      );
    }).pipe(Effect.provide(layer), Effect.withTracer(tracer));
  });

  it.effect("does not retry the login a signed-out folder account fell back to", () => {
    const { layer, sent } = stack({
      stored: { "github.com": [{ login: "bob" }, { login: "carol" }] },
      folders: { "/parent": "alice" },
      signedOut: ["alice"],
    });
    return Effect.gen(function* () {
      yield* Effect.flip(lookup("acme/secret", "/parent"));
      assert.deepStrictEqual(senders(sent), ["bob", "carol"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("still tries the good logins when gh status exits 1 for a broken one", () => {
    const { layer, sent } = stack({
      statusExit: 1,
      stored: {
        "github.com": [{ login: "bob" }, { login: "stale", state: "error" }, { login: "alice" }],
      },
      visible: { "/repos/acme/secret": ["token-for-alice"] },
    });
    return Effect.gen(function* () {
      yield* lookup("acme/secret");
      assert.deepStrictEqual(senders(sent), ["bob", "alice"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("tries no other login when gh status fails", () => {
    const { layer, sent } = stack({ stored: THREE, statusFails: true });
    return Effect.gen(function* () {
      yield* Effect.flip(lookup("acme/secret"));
      assert.deepStrictEqual(senders(sent), ["bob"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("never retries without anyAccount, as fork remotes ask", () => {
    const { layer, sent, statusCalls } = stack({
      stored: THREE,
      visible: { "/repos/acme/secret": ["token-for-alice"] },
    });
    return Effect.gen(function* () {
      yield* Effect.flip(lookup("acme/secret", "/project", false));
      assert.strictEqual(sent.length, 1);
      assert.strictEqual(statusCalls.length, 0);
    }).pipe(Effect.provide(layer));
  });

  it.effect("never retries a bare name, the folder account's own repository", () => {
    const { layer, sent, statusCalls } = stack({ stored: THREE });
    return Effect.gen(function* () {
      yield* Effect.flip(lookup("secret"));
      assert.deepStrictEqual(
        sent.map((request) => new URL(request.url).pathname),
        ["/user", "/repos/bob/secret"],
      );
      assert.strictEqual(statusCalls.length, 0);
    }).pipe(Effect.provide(layer));
  });
});
