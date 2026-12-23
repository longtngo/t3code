// oxlint-disable effecttsgo/node-builtin-import -- Fixtures are built with plain fs and zlib in the test.
import * as NodeFS from "node:fs";

import { expect, it } from "@effect/vitest";
import {
  AUDIO_CONTENT_TYPE_BY_EXTENSION,
  VIDEO_CONTENT_TYPE_BY_EXTENSION,
} from "@t3tools/shared/filePreview";
import { describe } from "vite-plus/test";
import * as NodeUtil from "node:util";
import * as NodeZlib from "node:zlib";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpPlatform from "@effect/platform-node/NodeHttpPlatform";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Queue from "effect/Queue";
import {
  HttpBody,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
  HttpPlatform,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import {
  injectMcpAppCsp,
  injectMcpAppCookieBootstrap,
  injectMcpAppDocumentBootstrap,
  injectMcpAppThemeBootstrap,
  MCP_APP_MAX_HTML_BYTES,
} from "@t3tools/shared/mcpApp";
import { AuthOrchestrationOperateScope, ORCHESTRATION_PROTOCOL_HEADER } from "@t3tools/contracts";
import { layerOtlpSerialization } from "@t3tools/shared/observability";
import {
  DESKTOP_READINESS_PROOF_PATH,
  isValidDesktopReadinessProof,
} from "@t3tools/shared/desktopReadinessProof";
import { FILE_PREVIEW_SCROLL_SCRIPT } from "@t3tools/shared/htmlRender";

import { openMediaFile } from "./assets/MediaFile.ts";
import * as EnvironmentAuth from "./auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import * as ServerConfig from "./config.ts";
import * as ServerEnvironment from "./environment/ServerEnvironment.ts";
import * as BrowserTraceCollector from "./observability/BrowserTraceCollector.ts";
import * as SqlitePersistence from "./persistence/Sqlite.ts";
import * as ManagedPolicy from "./policy/ManagedPolicy.ts";

import {
  assetFileResponse,
  assetResponseByteCap,
  assetResponseHeaders,
  assetVideoRangeResponse,
  classifyViewerAssetPath,
  classifyViewerPath,
  viewerMediaContentType,
  VIEWER_ASSET_CONTENT_TYPES,
  downloadContentDisposition,
  isGrantableViewerAssetDirectory,
  resolveViewerAssetGrantDecision,
  logRouteRefusals,
} from "./http.ts";
import * as ServerHttp from "./http.ts";

describe("MCP app asset responses", () => {
  it.effect(
    "transforms existing snapshots only with explicit render intent and fresh metadata",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mcp-theme-" });
        const file = path.join(directory, "app.html");
        const html = injectMcpAppCsp(
          "<html><head><script>vendor()</script></head><body>☃</body></html>",
          undefined,
        );
        yield* fs.writeFileString(file, html);
        const proof = "document-proof";
        const asset = {
          path: file,
          mimeType: "text/html",
          renderIntent: "mcp-app" as const,
          mcpAppDocumentProof: proof,
        };
        for (const method of ["GET", "HEAD"] as const) {
          const response = HttpServerResponse.toWeb(
            yield* assetFileResponse(asset, "bytes=0-1", undefined, method, true),
          );
          const expected = injectMcpAppDocumentBootstrap(
            injectMcpAppCookieBootstrap(injectMcpAppThemeBootstrap(html)),
            proof,
          );
          expect(response.status).toBe(200);
          expect(response.headers.get("content-length")).toBe(
            String(new TextEncoder().encode(expected).byteLength),
          );
          expect(response.headers.get("etag")).toBeNull();
          expect(response.headers.get("last-modified")).toBeNull();
          expect(response.headers.get("cache-control")).toBe("private, no-store");
          expect(response.headers.get("referrer-policy")).toBe("no-referrer");
          expect(response.headers.get("content-security-policy")).toBe(
            "sandbox allow-scripts allow-forms allow-popups allow-downloads",
          );
          expect(yield* Effect.promise(() => response.text())).toBe(
            method === "HEAD" ? "" : expected,
          );
        }
        const fetched = HttpServerResponse.toWeb(yield* assetFileResponse(asset));
        expect(yield* Effect.promise(() => fetched.text())).not.toContain(proof);
        for (const download of [false, true]) {
          const response = HttpServerResponse.toWeb(
            yield* assetFileResponse({
              path: file,
              mimeType: "text/html",
              download,
              ...(download ? { renderIntent: "mcp-app" as const } : {}),
            }),
          );
          expect(yield* Effect.promise(() => response.text())).toBe(html);
        }
      }).pipe(Effect.provide(layerFileResponse)),
  );
});

describe("workspace page preview responses", () => {
  it.effect("append the scroll script only to inline HTML previews", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-file-preview-" });
      const page = path.join(directory, "report.html");
      const style = path.join(directory, "report.css");
      const html = "<!doctype html><html><body>☃</body></html>";
      yield* fs.writeFileString(page, html);
      yield* fs.writeFileString(style, "body{}");
      const read = (asset: Parameters<typeof assetFileResponse>[0]) =>
        assetFileResponse(asset).pipe(
          Effect.flatMap((response) =>
            Effect.promise(() => HttpServerResponse.toWeb(response).text()),
          ),
        );
      const response = HttpServerResponse.toWeb(
        yield* assetFileResponse({ path: page, renderIntent: "file-preview" }, "bytes=0-1"),
      );
      const expected = html + FILE_PREVIEW_SCROLL_SCRIPT;
      expect(response.status).toBe(200);
      expect(response.headers.get("content-length")).toBe(
        String(new TextEncoder().encode(expected).byteLength),
      );
      expect(yield* Effect.promise(() => response.text())).toBe(expected);
      expect(yield* read({ path: page, renderIntent: "file-preview", download: true })).toBe(html);
      expect(yield* read({ path: page })).toBe(html);
      expect(yield* read({ path: style, renderIntent: "file-preview" })).toBe("body{}");
    }).pipe(Effect.provide(layerFileResponse)),
  );
});

describe("browser API CORS", () => {
  it("accepts protocol negotiation with authenticated browser headers", async () => {
    const layerRoute = Layer.effectDiscard(
      Effect.gen(function* () {
        const router = yield* HttpRouter.HttpRouter;
        yield* router.add("GET", "/api/environment", HttpServerResponse.empty());
      }),
    );
    const layerApp = Layer.merge(layerRoute, ServerHttp.layerBrowserApiCors).pipe(
      Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "http-cors-test-" })),
      Layer.provide(NodeServices.layer),
    );
    const { handler, dispose } = HttpRouter.toWebHandler(layerApp, { disableLogger: true });

    try {
      const response = await handler(
        new Request("https://backend.example/api/environment", {
          method: "OPTIONS",
          headers: {
            origin: "https://app.t3.codes",
            "access-control-request-method": "GET",
            "access-control-request-headers": [
              ORCHESTRATION_PROTOCOL_HEADER,
              "authorization",
              "dpop",
            ].join(", "),
          },
        }),
      );

      expect(response.status).toBe(204);
      expect(response.headers.get("access-control-allow-origin")).toBe("*");
      const allowedHeaders = new Set(
        (response.headers.get("access-control-allow-headers") ?? "")
          .split(",")
          .map((header) => header.trim().toLowerCase()),
      );
      expect(allowedHeaders.has(ORCHESTRATION_PROTOCOL_HEADER)).toBe(true);
      expect(allowedHeaders.has("authorization")).toBe(true);
      expect(allowedHeaders.has("content-encoding")).toBe(true);
      expect(allowedHeaders.has("dpop")).toBe(true);
      expect(allowedHeaders.has("if-none-match")).toBe(true);
      expect(allowedHeaders.has("if-modified-since")).toBe(true);
      expect(allowedHeaders.has("range")).toBe(true);

      const getResponse = await handler(
        new Request("https://backend.example/api/environment", {
          method: "GET",
          headers: { origin: "https://app.t3.codes" },
        }),
      );
      const exposedHeaders = getResponse.headers
        .get("access-control-expose-headers")
        ?.toLowerCase();
      expect(exposedHeaders).toContain("etag");
      expect(exposedHeaders).toContain("content-range");
      expect(exposedHeaders).toContain("content-encoding");
    } finally {
      await dispose();
    }
  });

  it("allows originless desktop requests in dev mode while still rejecting disallowed browser origins", async () => {
    const layerRoute = Layer.effectDiscard(
      Effect.gen(function* () {
        const router = yield* HttpRouter.HttpRouter;
        yield* router.add(
          "GET",
          "/api/environment",
          HttpServerResponse.empty({ headers: { vary: "Accept-Encoding" } }),
        );
      }),
    );
    const layerDevConfig = Layer.effect(
      ServerConfig.ServerConfig,
      Effect.map(ServerConfig.ServerConfig, (config) => ({
        ...config,
        devUrl: new URL("http://127.0.0.1:5733"),
      })),
    ).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "http-dev-cors-test-" })));
    const layerApp = Layer.merge(layerRoute, ServerHttp.layerBrowserApiCors).pipe(
      Layer.provide(layerDevConfig),
      Layer.provide(NodeServices.layer),
    );
    const { handler, dispose } = HttpRouter.toWebHandler(layerApp, { disableLogger: true });

    try {
      const originless = await handler(
        new Request("https://dev.example/api/environment", { method: "GET" }),
      );
      expect(originless.headers.get("access-control-allow-origin")).toBe("*");
      expect(originless.headers.get("access-control-allow-credentials")).toBeNull();
      expect(originless.headers.get("vary")).toBe("Accept-Encoding, Origin");

      const originlessPreflight = await handler(
        new Request("https://dev.example/api/environment", { method: "OPTIONS" }),
      );
      expect(originlessPreflight.status).toBe(204);
      expect(originlessPreflight.headers.get("access-control-allow-origin")).toBe("*");
      expect(originlessPreflight.headers.get("vary")).toBe("Origin");

      const allowed = await handler(
        new Request("https://dev.example/api/environment", {
          method: "GET",
          headers: { origin: "http://127.0.0.1:5733" },
        }),
      );
      expect(allowed.headers.get("access-control-allow-origin")).toBe("http://127.0.0.1:5733");
      expect(allowed.headers.get("access-control-allow-credentials")).toBe("true");

      const disallowed = await handler(
        new Request("https://dev.example/api/environment", {
          method: "GET",
          headers: { origin: "https://evil.example" },
        }),
      );
      expect(disallowed.headers.get("access-control-allow-origin")).toBeNull();
    } finally {
      await dispose();
    }
  });
});

const layerBrowserTraceAuth = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provideMerge(
    ServerConfig.layerTest(process.cwd(), { prefix: "http-otlp-test-" }).pipe(
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    ),
  ),
);

it.layer(layerBrowserTraceAuth)("browser trace export", (it) => {
  it.effect("collects plain and gzip OTLP and caps the decoded size", () =>
    Effect.gen(function* () {
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const config = yield* ServerConfig.ServerConfig;
      const session = yield* auth.issueSession({ scopes: [AuthOrchestrationOperateScope] });
      const names: Array<string> = [];
      const routeDeps = Layer.mergeAll(
        ServerConfig.layer(config),
        Layer.succeed(EnvironmentAuth.EnvironmentAuth, auth),
        Layer.succeed(
          BrowserTraceCollector.BrowserTraceCollector,
          BrowserTraceCollector.BrowserTraceCollector.of({
            record: (records) =>
              Effect.sync(() => {
                for (const record of records) names.push(record.name);
              }),
          }),
        ),
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make(() => Effect.die("unexpected export")),
        ),
        layerOtlpSerialization("http/json"),
      );
      const services = yield* Layer.build(
        HttpRouter.serve(ServerHttp.layerOtlpTracesProxyRoute, {
          disableListenLog: true,
          disableLogger: true,
        }).pipe(Layer.provide(routeDeps), Layer.provideMerge(NodeHttpServer.layerTest)),
      );
      const client = Context.get(services, HttpClient.HttpClient);
      const post = (body: string | Uint8Array<ArrayBuffer>) =>
        client.execute(
          HttpClientRequest.post("/api/observability/v1/traces", {
            headers: {
              authorization: `Bearer ${session.token}`,
              "content-type": "application/json",
              ...(typeof body === "string" ? {} : { "content-encoding": "gzip" }),
            },
            body:
              typeof body === "string"
                ? HttpBody.text(body, "application/json")
                : HttpBody.uint8Array(body, "application/json"),
          }),
        );
      const json = JSON.stringify({
        resourceSpans: [
          {
            scopeSpans: [
              {
                spans: [{ name: "browser.work", startTimeUnixNano: "0", endTimeUnixNano: "1000" }],
              },
            ],
          },
        ],
      });

      expect((yield* post(json)).status).toBe(204);
      expect((yield* post(NodeZlib.gzipSync(json))).status).toBe(204);
      expect(
        (yield* post(NodeZlib.gzipSync(json + " ".repeat(ServerHttp.API_MAX_BODY_BYTES)))).status,
      ).toBe(413);
      expect((yield* post(new Uint8Array([1, 2, 3]))).status).toBe(400);
      expect(names).toEqual(["browser.work", "browser.work"]);
    }),
  );

  it.effect("keeps the collector URL's credentials out of the failed-export log", () =>
    Effect.gen(function* () {
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const session = yield* auth.issueSession({ scopes: [AuthOrchestrationOperateScope] });
      const otlpTracesUrl =
        "https://user:url-password@collector.example/v1/traces?auth=query-secret";
      const logs: Array<string> = [];
      const requestedUrls: Array<string> = [];
      const config = yield* ServerConfig.ServerConfig;
      const route = yield* HttpRouter.toHttpEffect(ServerHttp.layerOtlpTracesProxyRoute);
      const response = yield* route.pipe(
        Effect.provideService(
          HttpServerRequest.HttpServerRequest,
          HttpServerRequest.fromWeb(
            new Request("https://backend.example/api/observability/v1/traces", {
              method: "POST",
              headers: {
                authorization: `Bearer ${session.token}`,
                "content-type": "application/json",
              },
              body: JSON.stringify({ resourceSpans: [] }),
            }),
          ),
        ),
        Effect.provide([
          ServerConfig.layer({ ...config, otlpTracesUrl }),
          Layer.succeed(
            BrowserTraceCollector.BrowserTraceCollector,
            BrowserTraceCollector.BrowserTraceCollector.of({ record: () => Effect.void }),
          ),
          Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make((request) => {
              requestedUrls.push(request.url);
              return Effect.succeed(
                HttpClientResponse.fromWeb(request, new Response(null, { status: 401 })),
              );
            }),
          ),
          layerOtlpSerialization("http/json"),
          Logger.layer([
            Logger.make(({ message }) => logs.push(NodeUtil.inspect(message, { depth: null }))),
          ]),
        ]),
      );

      expect(response.status).toBe(204);
      expect(requestedUrls).toEqual([otlpTracesUrl]);
      const logged = logs.join("\n");
      expect(logged).toContain("Failed to export browser OTLP traces");
      expect(logged).not.toContain("url-password");
      expect(logged).not.toContain("query-secret");
    }),
  );
});

describe("desktop readiness proof", () => {
  // Request handlers read these from the app's own context.
  const serveRoute = (overrides: Partial<ServerConfig.ServerConfig["Service"]>) =>
    Effect.acquireRelease(
      Effect.sync(() =>
        HttpRouter.toWebHandler(
          ServerHttp.layerDesktopReadinessProofRoute.pipe(
            Layer.provideMerge(
              Layer.effect(
                ServerConfig.ServerConfig,
                Effect.map(ServerConfig.ServerConfig, (config) => ({ ...config, ...overrides })),
              ).pipe(
                Layer.provide(
                  ServerConfig.layerTest(process.cwd(), { prefix: "http-readiness-test-" }),
                ),
              ),
            ),
            Layer.provideMerge(NodeCrypto.layerMac),
            Layer.provide(NodeServices.layer),
          ),
          { disableLogger: true },
        ),
      ),
      ({ dispose }) => Effect.promise(() => dispose()),
    ).pipe(
      Effect.map(
        ({ handler }) =>
          (query: string) =>
            Effect.promise(() =>
              handler(
                new Request(`http://172.20.84.98:3773${DESKTOP_READINESS_PROOF_PATH}${query}`),
              ),
            ),
      ),
    );

  it.effect("answers a challenge with a proof bound to the launch's readiness secret", () =>
    Effect.gen(function* () {
      const get = yield* serveRoute({ desktopReadinessSecret: "launch-secret" });

      const response = yield* get("?challenge=abc123");
      const proof = yield* Effect.promise(() => response.text());

      expect(response.status).toBe(200);
      expect(yield* isValidDesktopReadinessProof("launch-secret", "abc123", proof)).toBe(true);
      expect(yield* isValidDesktopReadinessProof("launch-secret", "other", proof)).toBe(false);
      expect(yield* isValidDesktopReadinessProof("another-launch", "abc123", proof)).toBe(false);
      expect(proof).not.toContain("launch-secret");

      expect((yield* get("")).status).toBe(404);
      expect((yield* get(`?challenge=${"a".repeat(129)}`)).status).toBe(404);
    }).pipe(Effect.scoped, Effect.provide(NodeCrypto.layerMac)),
  );
});

const layerFileResponse = Layer.mergeAll(
  NodeHttpPlatform.layer,
  NodeServices.layer,
  NodeCrypto.layerDigest,
);

/**
 * Workspace assets take the fork's Range parser (audio, per-response clamps, a capped
 * rangeless branch), so its edge cases are asserted here. `assetFileResponse` still serves
 * host files outside any workspace and keeps its suite in "video asset byte ranges" below.
 */
describe("asset byte ranges (retargeted from upstream #8919)", () => {
  const SIZE = 10;
  const range = (header: string | undefined) => assetVideoRangeResponse(header, SIZE);

  it("serves the requested window, clamping what runs past the file", () => {
    expect(range("bytes=0-1")).toMatchObject({ status: 206, offset: 0, bytesToRead: 2 });
    expect(range("bytes=4-")).toMatchObject({ status: 206, offset: 4, bytesToRead: 6 });
    // Suffix: the last 3 bytes, so the offset is computed from the end.
    expect(range("bytes=-3")).toMatchObject({ status: 206, offset: 7, bytesToRead: 3 });
    // A suffix larger than the file is the whole file, not a negative offset.
    expect(range("bytes=-999999999999999999999999")).toMatchObject({
      status: 206,
      offset: 0,
      bytesToRead: 10,
    });
    // An end past the file clamps to the last byte rather than over-reading.
    expect(range("bytes=8-999999999999999999999999")).toMatchObject({
      status: 206,
      offset: 8,
      bytesToRead: 2,
    });
  });

  it("falls back to the full representation for a header it cannot use", () => {
    // RFC 9110 lets a server answer an unusable Range with the full file. An
    // inverted range (`bytes=8-2`) is in this class, not the 416 class.
    for (const header of [
      undefined,
      "items=0-1",
      "bytes=0-1,4-5",
      "bytes=8-2",
      "bytes=-",
      "bytes=bad",
    ]) {
      expect(range(header).status).toBe(200);
    }
  });

  it("refuses a range that lies outside the file", () => {
    for (const header of ["bytes=10-", "bytes=-0", "bytes=999999999999999999999999-"]) {
      expect(range(header)).toMatchObject({ status: 416 });
    }
  });

  it("refuses any range against an empty file", () => {
    expect(assetVideoRangeResponse("bytes=0-1", 0)).toMatchObject({ status: 416 });
  });
});

const makeStaticRequest = Effect.fn("HttpTest.makeStaticRequest")(function* (
  staticDir: string,
  layerPlatform: typeof NodeHttpPlatform.layer = NodeHttpPlatform.layer,
) {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const layerApp = Layer.merge(
    ServerHttp.layerStaticAndDevRoute,
    ServerHttp.layerHttpCompression,
  ).pipe(Layer.provideMerge(layerPlatform));
  // HttpRouter.serve prefers outer services; inject the test FileSystem between it and NodeHttpServer.layerTest.
  const services = yield* Layer.build(
    HttpRouter.serve(layerApp, { disableListenLog: true }).pipe(
      Layer.provideMerge(ServerConfig.layer({ ...config, staticDir })),
      Layer.provideMerge(Layer.succeed(FileSystem.FileSystem, fileSystem)),
      Layer.provideMerge(NodeHttpServer.layerTest),
    ),
  );
  const client = Context.get(services, HttpClient.HttpClient);
  return (resource: string, options?: HttpClientRequest.Options) =>
    client.execute(HttpClientRequest.make(options?.method ?? "GET")(resource, options));
});

it.layer(
  ServerConfig.layerTest(process.cwd(), { prefix: "t3-static-http-test-" }).pipe(
    Layer.provideMerge(NodeServices.layer),
  ),
)("static HTTP responses", (it) => {
  it.effect("serves favicon.ico as an icon", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const staticDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-static-favicon-" });
      yield* fs.writeFile(path.join(staticDir, "favicon.ico"), new Uint8Array([0, 0, 1, 0]));
      const request = yield* makeStaticRequest(staticDir);

      const response = yield* request("/favicon.ico");
      expect(response.status).toBe(200);
      expect(response.headers["content-type"]).toMatch(/^image\/(x-icon|vnd\.microsoft\.icon)$/);
    }),
  );

  it.effect("revalidates non-HTML files and returns changed contents", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const staticDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-static-cache-" });
      const assetPath = path.join(staticDir, "app.js");
      yield* fs.writeFileString(assetPath, 'export const build = "first";');
      const request = yield* makeStaticRequest(staticDir);

      const initial = yield* request("/app.js");
      expect(initial.status).toBe(200);
      expect(yield* initial.text).toContain("first");
      const etag = initial.headers["etag"]!;
      const lastModified = initial.headers["last-modified"]!;
      expect(etag).toBeTruthy();
      expect(lastModified).toBeTruthy();
      for (const headers of [
        { "if-none-match": etag },
        { "if-none-match": etag.replace(/^W\//, "") },
        { "if-none-match": `"other", ${etag}` },
        { "if-none-match": "*" },
        { "if-modified-since": lastModified },
      ]) {
        const response = yield* request("/app.js", { headers });
        expect(response.status).toBe(304);
        expect(response.headers["etag"]).toBe(etag);
        expect(response.headers["cache-control"]).toBe("no-cache");
        expect(yield* response.text).toBe("");
      }
      const mismatched = yield* request("/app.js", {
        headers: { "if-none-match": '"another,*,build"', "if-modified-since": lastModified },
      });
      expect(mismatched.status).toBe(200);
      expect(yield* mismatched.text).toContain("first");

      yield* fs.writeFileString(assetPath, 'export const build = "the next build";');
      const changed = yield* request("/app.js", { headers: { "if-none-match": etag } });
      expect(changed.status).toBe(200);
      expect(changed.headers["etag"]).not.toBe(etag);
      expect(yield* changed.text).toContain("next build");
    }),
  );

  it.effect("serves static files without handles and skips fallback reads for HEAD and 304", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const staticDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-static-no-open-" });
      const filePath = path.join(staticDir, "app.txt");
      const body = "packaged asset";
      yield* fs.writeFileString(filePath, body);
      let reads = 0;
      // Electron asar files can be statted and read even when opening a handle fails.
      const fileSystem = FileSystem.FileSystem.of({
        ...fs,
        open: (candidate, options) =>
          candidate === filePath
            ? Effect.fail(
                PlatformError.systemError({
                  _tag: "NotFound",
                  module: "FileSystem",
                  method: "open",
                  pathOrDescriptor: candidate,
                }),
              )
            : fs.open(candidate, options),
        readFile: (candidate) =>
          Effect.gen(function* () {
            if (candidate === filePath) reads += 1;
            return yield* fs.readFile(candidate);
          }),
      });
      const request = yield* makeStaticRequest(staticDir).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
      );

      const get = yield* request("/app.txt");
      expect(get.status).toBe(200);
      expect(yield* get.text).toBe(body);
      expect(reads).toBeGreaterThan(0);
      const readsAfterGet = reads;
      const head = yield* request("/app.txt", { method: "HEAD" });
      expect(head.status).toBe(200);
      expect(yield* head.text).toBe("");
      expect(reads).toBe(readsAfterGet);
      const unchanged = yield* request("/app.txt", {
        headers: { "if-none-match": get.headers["etag"]! },
      });
      expect(unchanged.status).toBe(304);
      expect(yield* unchanged.text).toBe("");
      expect(reads).toBe(readsAfterGet);
    }),
  );

  it.effect("compresses a hashed build asset once per encoding and file version", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      let compressions = 0;
      const layerCountingPlatform = Layer.effect(
        HttpPlatform.HttpPlatform,
        Effect.gen(function* () {
          const platform = yield* HttpPlatform.HttpPlatform;
          return {
            ...platform,
            compression: {
              algorithms: platform.compression.algorithms,
              compressResponse: (
                ...args: Parameters<HttpPlatform.Compression["compressResponse"]>
              ) => {
                compressions += 1;
                return platform.compression.compressResponse(...args);
              },
            },
          };
        }),
      ).pipe(Layer.provide(NodeHttpPlatform.layer));

      // Bodies above the sync compression limit reach the platform, which is what gets counted.
      const firstBuild = "export const value = 1;\n".repeat(3000);
      const nextBuild = "export const value = 2;\n".repeat(3000);
      for (const withHandle of [true, false]) {
        const staticDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-static-immutable-" });
        const assetPath = path.join(staticDir, "assets", "app-12345678.js");
        yield* fs.makeDirectory(path.join(staticDir, ".vite"));
        yield* fs.makeDirectory(path.join(staticDir, "assets"));
        yield* fs.writeFileString(
          path.join(staticDir, ".vite", "manifest.json"),
          JSON.stringify({ "index.html": { file: "assets/app-12345678.js" } }),
        );
        yield* fs.writeFileString(assetPath, firstBuild);
        // Electron asar files can be statted and read even when opening a handle fails.
        const fileSystem = FileSystem.FileSystem.of({
          ...fs,
          open: (candidate, options) =>
            withHandle || candidate !== assetPath
              ? fs.open(candidate, options)
              : Effect.fail(
                  PlatformError.systemError({
                    _tag: "NotFound",
                    module: "FileSystem",
                    method: "open",
                    pathOrDescriptor: candidate,
                  }),
                ),
        });
        const request = yield* makeStaticRequest(staticDir, layerCountingPlatform).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
        );
        const get = Effect.fn(function* (encoding: string, expected: string) {
          const response = yield* request("/assets/app-12345678.js", {
            headers: { "accept-encoding": encoding },
          });
          expect(response.status).toBe(200);
          expect(response.headers["content-encoding"]).toBe(encoding);
          expect(response.headers["cache-control"]).toContain("immutable");
          expect(yield* response.text).toBe(expected);
        });

        compressions = 0;
        yield* get("gzip", firstBuild);
        yield* get("gzip", firstBuild);
        expect(compressions).toBe(1);
        yield* get("br", firstBuild);
        yield* get("br", firstBuild);
        expect(compressions).toBe(2);

        yield* fs.writeFileString(assetPath, nextBuild);
        const replacedAt = DateTime.toDateUtc(DateTime.makeUnsafe("2001-01-01T00:00:00.000Z"));
        yield* fs.utimes(assetPath, replacedAt, replacedAt);
        yield* get("gzip", nextBuild);
        yield* get("gzip", nextBuild);
        expect(compressions).toBe(3);
      }
    }),
  );

  it.effect("serves changed HTML when deployments preserve its size and timestamp", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const staticDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-static-html-" });
      const indexPath = path.join(staticDir, "index.html");
      const modifiedAt = DateTime.toDateUtc(DateTime.makeUnsafe("1985-10-26T08:15:00.000Z"));
      yield* fs.writeFileString(indexPath, "<html>old build</html>");
      yield* fs.utimes(indexPath, modifiedAt, modifiedAt);
      const request = yield* makeStaticRequest(staticDir);
      const initial = yield* request("/");
      expect(yield* initial.text).toBe("<html>old build</html>");
      const previousEtag = initial.headers["etag"] ?? '"previous-html"';
      const nextHtml = "<html>new build</html>";
      yield* fs.writeFileString(indexPath, nextHtml);
      yield* fs.utimes(indexPath, modifiedAt, modifiedAt);

      for (const [resource, headers] of [
        ["/", { "if-none-match": previousEtag }],
        ["/threads/example", { "if-modified-since": modifiedAt.toUTCString() }],
        ["/", { "if-none-match": "*" }],
      ] as const) {
        const response = yield* request(resource, { headers });
        expect(response.status).toBe(200);
        expect(yield* response.text).toBe(nextHtml);
        expect(response.headers["cache-control"]).toBe("no-cache");
        expect(response.headers["content-security-policy"]).toBe("frame-ancestors 'none'");
        expect(response.headers["x-frame-options"]).toBe("DENY");
        expect(response.headers["etag"]).toBeUndefined();
        expect(response.headers["last-modified"]).toBeUndefined();
      }
      const head = yield* request("/", {
        method: "HEAD",
        headers: { "if-none-match": previousEtag, "accept-encoding": "identity" },
      });
      expect(head.status).toBe(200);
      expect(head.headers["content-length"]).toBe(String(Buffer.byteLength(nextHtml)));
      expect(yield* head.text).toBe("");
    }),
  );

  it.effect("closes static descriptors after GET, HEAD, 304, and request cancellation", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const staticDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-static-close-" });
      const filePath = path.join(staticDir, "app.txt");
      const body = "file content\n".repeat(1024);
      yield* fs.writeFileString(filePath, body);
      const closed = yield* Queue.unbounded<FileSystem.File>();
      const blocked = yield* Deferred.make<void>();
      const active = new Set<FileSystem.File>();
      let blockAfterOpen = false;
      let bodyReads = 0;
      const trackedFileSystem = FileSystem.FileSystem.of({
        ...fs,
        open: (candidate, options) =>
          Effect.gen(function* () {
            if (candidate !== filePath) return yield* fs.open(candidate, options);
            let opened: FileSystem.File | undefined;
            yield* Effect.addFinalizer(() =>
              Effect.gen(function* () {
                if (opened === undefined) return;
                active.delete(opened);
                yield* Queue.offer(closed, opened);
              }),
            );
            const file = yield* fs.open(candidate, options);
            opened = file;
            active.add(file);
            if (blockAfterOpen) {
              yield* Deferred.succeed(blocked, undefined);
              return yield* Effect.never;
            }
            const trackedFile: FileSystem.File = {
              [FileSystem.FileTypeId]: FileSystem.FileTypeId,
              get stat() {
                return file.stat;
              },
              seek: (offset, from) => file.seek(offset, from),
              get sync() {
                return file.sync;
              },
              read: (buffer, readOptions) => file.read(buffer, readOptions),
              readAlloc: (size, readOptions) => {
                bodyReads += 1;
                return file.readAlloc(size, readOptions);
              },
              truncate: (length) => file.truncate(length),
              write: (buffer) => file.write(buffer),
              writeAll: (buffer) => file.writeAll(buffer),
            };
            return trackedFile;
          }),
      });
      const request = yield* makeStaticRequest(staticDir).pipe(
        Effect.provideService(FileSystem.FileSystem, trackedFileSystem),
      );

      const get = yield* request("/app.txt");
      expect(yield* get.text).toBe(body);
      yield* Queue.take(closed);
      expect(active.size).toBe(0);
      expect(bodyReads).toBeGreaterThan(0);
      const readsAfterGet = bodyReads;
      const head = yield* request("/app.txt", {
        method: "HEAD",
        headers: { "accept-encoding": "gzip" },
      });
      expect(head.status).toBe(200);
      expect(head.headers["content-encoding"]).toBe("gzip");
      expect(yield* head.text).toBe("");
      yield* Queue.take(closed);
      expect(active.size).toBe(0);
      expect(bodyReads).toBe(readsAfterGet);
      const unchanged = yield* request("/app.txt", {
        headers: { "if-none-match": get.headers["etag"]! },
      });
      expect(unchanged.status).toBe(304);
      yield* Queue.take(closed);
      expect(active.size).toBe(0);
      expect(bodyReads).toBe(readsAfterGet);

      blockAfterOpen = true;
      const cancelled = yield* request("/app.txt").pipe(Effect.forkChild);
      yield* Deferred.await(blocked);
      expect(active.size).toBe(1);
      yield* Fiber.interrupt(cancelled);
      yield* Queue.take(closed);
      expect(active.size).toBe(0);
    }),
  );
});

describe("video asset byte ranges", () => {
  it.effect("streams exactly the requested bytes and leaves full downloads intact", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-video-range-" });
      const file = path.join(directory, "clip.mp4");
      yield* fs.writeFileString(file, "0123456789");
      const asset = { path: file, mimeType: "video/mp4" };
      for (const [header, expected, contentRange] of [
        ["bytes=0-1", "01", "bytes 0-1/10"],
        ["bytes=4-", "456789", "bytes 4-9/10"],
        ["bytes=-3", "789", "bytes 7-9/10"],
        ["bytes=-999999999999999999999999", "0123456789", "bytes 0-9/10"],
        ["bytes=8-999999999999999999999999", "89", "bytes 8-9/10"],
      ] as const) {
        const response = HttpServerResponse.toWeb(yield* assetFileResponse(asset, header));
        expect(response.status).toBe(206);
        expect(response.headers.get("accept-ranges")).toBe("bytes");
        expect(response.headers.get("content-range")).toBe(contentRange);
        expect(response.headers.get("content-length")).toBe(String(expected.length));
        expect(yield* Effect.promise(() => response.text())).toBe(expected);
      }
      for (const header of [
        undefined,
        "items=0-1",
        "bytes=0-1,4-5",
        "bytes=8-2",
        "bytes=-",
        "bytes=bad",
      ]) {
        const response = HttpServerResponse.toWeb(yield* assetFileResponse(asset, header));
        expect(response.status).toBe(200);
        expect(yield* Effect.promise(() => response.text())).toBe("0123456789");
      }
      const conditional = HttpServerResponse.toWeb(
        yield* assetFileResponse(asset, "bytes=0-1", '"old-etag"'),
      );
      expect(conditional.status).toBe(200);
      expect(yield* Effect.promise(() => conditional.text())).toBe("0123456789");
      const uppercase = HttpServerResponse.toWeb(
        yield* assetFileResponse({ ...asset, mimeType: "Video/MP4" }, "bytes=0-1"),
      );
      expect(uppercase.status).toBe(206);
      expect(yield* Effect.promise(() => uppercase.text())).toBe("01");
      const image = HttpServerResponse.toWeb(
        yield* assetFileResponse({ path: file, mimeType: "image/png" }, "bytes=0-1"),
      );
      expect(image.status).toBe(206);
      expect(image.headers.get("accept-ranges")).toBe("bytes");
      expect(yield* Effect.promise(() => image.text())).toBe("01");
      for (const mimeType of ["text/plain", "text/csv", "application/octet-stream"]) {
        for (const [range, expected, status] of [
          ["bytes=2-5", "2345", 206],
          ["bytes=-3", "789", 206],
          ["bytes=10-", "", 416],
        ] as const) {
          const result = HttpServerResponse.toWeb(
            yield* assetFileResponse({ path: file, mimeType }, range),
          );
          expect(result.status).toBe(status);
          expect(yield* Effect.promise(() => result.text())).toBe(expected);
        }
      }
    }).pipe(Effect.provide(layerFileResponse)),
  );
});

describe("asset conditional requests", () => {
  it.effect("returns weak ETag and 304 Not Modified on regular and guarded file assets", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-asset-304-" });
      const filePath = path.join(directory, "photo.png");
      const firstModified = DateTime.toDateUtc(DateTime.makeUnsafe("2026-01-10T00:00:00.000Z"));
      const sameSecondModified = DateTime.toDateUtc(
        DateTime.makeUnsafe("2026-01-10T00:00:00.500Z"),
      );
      const secondModified = DateTime.toDateUtc(DateTime.makeUnsafe("2026-01-11T00:00:00.000Z"));
      yield* fs.writeFileString(filePath, "png-bytes-v1");
      yield* fs.utimes(filePath, firstModified, firstModified);
      const canonicalPath = yield* fs.realPath(filePath);

      for (const guarded of [false, true] as const) {
        const openAsset = Effect.gen(function* () {
          if (!guarded) return { path: canonicalPath, mimeType: "image/png" };
          const file = yield* openMediaFile(canonicalPath);
          if (!file) throw new Error("Expected an opened media file");
          return { path: canonicalPath, file, mimeType: "image/png" };
        });

        yield* fs.writeFileString(filePath, "png-bytes-v1");
        yield* fs.utimes(filePath, firstModified, firstModified);

        const initial = HttpServerResponse.toWeb(yield* assetFileResponse(yield* openAsset));
        expect(initial.status).toBe(200);
        const etag = initial.headers.get("etag");
        const lastModified = initial.headers.get("last-modified");
        expect(etag).toMatch(/^W\/"[0-9a-f]+-[0-9a-f]+"$/);
        expect(lastModified).toBe(firstModified.toUTCString());
        expect(yield* Effect.promise(() => initial.text())).toBe("png-bytes-v1");

        for (const conditional of [
          { ifNoneMatch: etag! },
          { ifNoneMatch: etag!.replace(/^W\//, "") },
          { ifNoneMatch: `"other", ${etag!}` },
          { ifNoneMatch: "*" },
          { ifNoneMatch: etag!, ifModifiedSince: lastModified! },
        ]) {
          // Matching conditional headers take precedence over Range requests (RFC 9110 §13.2.2).
          const unchanged = HttpServerResponse.toWeb(
            yield* assetFileResponse(
              yield* openAsset,
              "bytes=0-2",
              undefined,
              "GET",
              false,
              conditional,
            ),
          );
          expect(unchanged.status).toBe(304);
          expect(unchanged.headers.get("etag")).toBe(etag);
          expect(unchanged.headers.get("last-modified")).toBe(lastModified);
          expect(unchanged.headers.get("vary")).toBe("Accept-Encoding");
          expect(yield* Effect.promise(() => unchanged.text())).toBe("");
        }

        // Date-only If-Modified-Since does not return 304 for signed files, avoiding stale same-second overwrites.
        const dateOnly = HttpServerResponse.toWeb(
          yield* assetFileResponse(yield* openAsset, undefined, undefined, "GET", false, {
            ifModifiedSince: lastModified!,
          }),
        );
        expect(dateOnly.status).toBe(200);
        expect(yield* Effect.promise(() => dateOnly.text())).toBe("png-bytes-v1");

        // If-None-Match mismatch takes precedence over matching If-Modified-Since.
        const mismatched = HttpServerResponse.toWeb(
          yield* assetFileResponse(yield* openAsset, undefined, undefined, "GET", false, {
            ifNoneMatch: '"stale"',
            ifModifiedSince: lastModified!,
          }),
        );
        expect(mismatched.status).toBe(200);
        expect(yield* Effect.promise(() => mismatched.text())).toBe("png-bytes-v1");

        // Same-second overwrite keeps the same HTTP-date Last-Modified; date-only requests still receive fresh bytes.
        yield* fs.writeFileString(filePath, "png-bytes-same-second");
        yield* fs.utimes(filePath, sameSecondModified, sameSecondModified);
        const sameSecondDateOnly = HttpServerResponse.toWeb(
          yield* assetFileResponse(yield* openAsset, undefined, undefined, "GET", false, {
            ifModifiedSince: lastModified!,
          }),
        );
        expect(sameSecondDateOnly.status).toBe(200);
        expect(sameSecondDateOnly.headers.get("last-modified")).toBe(lastModified);
        expect(sameSecondDateOnly.headers.get("etag")).not.toBe(etag);
        expect(yield* Effect.promise(() => sameSecondDateOnly.text())).toBe(
          "png-bytes-same-second",
        );

        // Changing the file invalidates the ETag and returns 200 with updated bytes.
        yield* fs.writeFileString(filePath, "png-bytes-version-2");
        yield* fs.utimes(filePath, secondModified, secondModified);
        const updated = HttpServerResponse.toWeb(
          yield* assetFileResponse(yield* openAsset, undefined, undefined, "GET", false, {
            ifNoneMatch: etag!,
          }),
        );
        expect(updated.status).toBe(200);
        expect(updated.headers.get("etag")).not.toBe(etag);
        expect(yield* Effect.promise(() => updated.text())).toBe("png-bytes-version-2");
      }
    }).pipe(Effect.scoped, Effect.provide(layerFileResponse)),
  );

  it.effect(
    "revalidates file-preview HTML from rendered bytes across same-size same-mtime edits and script changes",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const digest = yield* Digest.Digest;
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-file-preview-304-" });
        const page = path.join(directory, "report.html");
        const firstModified = DateTime.toDateUtc(DateTime.makeUnsafe("2026-02-01T00:00:00.000Z"));
        const expectedEtag = (html: string, script = FILE_PREVIEW_SCROLL_SCRIPT) =>
          digest
            .digestHex(Digest.sha256, new TextEncoder().encode(html + script))
            .pipe(Effect.map((hash) => `W/"fp-${hash.slice(0, 32)}"`));

        yield* fs.writeFileString(page, "<h1>v1</h1>");
        yield* fs.utimes(page, firstModified, firstModified);

        const initial = HttpServerResponse.toWeb(
          yield* assetFileResponse({ path: page, renderIntent: "file-preview" }),
        );
        expect(initial.status).toBe(200);
        expect(initial.headers.get("cache-control")).toBe("private, no-cache");
        expect(initial.headers.get("last-modified")).toBeNull();
        const etagV1 = initial.headers.get("etag");
        expect(etagV1).toMatch(/^W\/"fp-[0-9a-f]{32}"$/);
        expect(etagV1).toBe(yield* expectedEtag("<h1>v1</h1>"));
        expect(etagV1).not.toBe(yield* expectedEtag("<h1>v1</h1>", ""));
        expect(yield* Effect.promise(() => initial.text())).toBe(
          "<h1>v1</h1>" + FILE_PREVIEW_SCROLL_SCRIPT,
        );

        const head = HttpServerResponse.toWeb(
          yield* assetFileResponse(
            { path: page, renderIntent: "file-preview" },
            undefined,
            undefined,
            "HEAD",
          ),
        );
        expect(head.status).toBe(200);
        expect(head.headers.get("etag")).toBe(etagV1);
        expect(head.headers.get("content-length")).toBe(
          String(new TextEncoder().encode("<h1>v1</h1>" + FILE_PREVIEW_SCROLL_SCRIPT).byteLength),
        );
        expect(yield* Effect.promise(() => head.text())).toBe("");

        for (const [method, ifNoneMatch] of [
          ["GET", etagV1!],
          ["GET", etagV1!.replace(/^W\//, "")],
          ["GET", `"other", ${etagV1!}`],
          ["GET", "*"],
          ["HEAD", etagV1!],
        ] as const) {
          const unchanged = HttpServerResponse.toWeb(
            yield* assetFileResponse(
              { path: page, renderIntent: "file-preview" },
              undefined,
              undefined,
              method,
              false,
              { ifNoneMatch },
            ),
          );
          expect(unchanged.status).toBe(304);
          expect(unchanged.headers.get("cache-control")).toBe("private, no-cache");
          expect(unchanged.headers.get("etag")).toBe(etagV1);
          expect(unchanged.headers.get("last-modified")).toBeNull();
          expect(unchanged.headers.get("vary")).toBe("Accept-Encoding");
          expect(yield* Effect.promise(() => unchanged.text())).toBe("");
        }

        // Synthesized preview HTML does not validate by timestamp alone.
        const ifModifiedOnly = HttpServerResponse.toWeb(
          yield* assetFileResponse(
            { path: page, renderIntent: "file-preview" },
            undefined,
            undefined,
            "GET",
            false,
            { ifModifiedSince: firstModified.toUTCString() },
          ),
        );
        expect(ifModifiedOnly.status).toBe(200);
        expect(ifModifiedOnly.headers.get("etag")).toBe(etagV1);

        // Changing the injected script invalidates cached ETags even when the file on disk is unchanged.
        const differentScriptEtag = yield* expectedEtag(
          "<h1>v1</h1>",
          FILE_PREVIEW_SCROLL_SCRIPT.replace("scrollY", "scrollX"),
        );
        expect(differentScriptEtag).not.toBe(etagV1);
        const scriptChanged = HttpServerResponse.toWeb(
          yield* assetFileResponse(
            { path: page, renderIntent: "file-preview" },
            undefined,
            undefined,
            "GET",
            false,
            { ifNoneMatch: differentScriptEtag },
          ),
        );
        expect(scriptChanged.status).toBe(200);
        expect(scriptChanged.headers.get("etag")).toBe(etagV1);
        expect(yield* Effect.promise(() => scriptChanged.text())).toBe(
          "<h1>v1</h1>" + FILE_PREVIEW_SCROLL_SCRIPT,
        );

        // Same-length replacement with an unchanged mtime must still invalidate the ETag.
        yield* fs.writeFileString(page, "<h1>v2</h1>");
        yield* fs.utimes(page, firstModified, firstModified);
        const statAfterEdit = yield* fs.stat(page);
        expect(statAfterEdit.size).toBe(BigInt(Buffer.byteLength("<h1>v1</h1>")));
        expect(Option.getOrUndefined(statAfterEdit.mtime)?.getTime()).toBe(firstModified.getTime());

        const updated = HttpServerResponse.toWeb(
          yield* assetFileResponse(
            { path: page, renderIntent: "file-preview" },
            undefined,
            undefined,
            "GET",
            false,
            { ifNoneMatch: etagV1!, ifModifiedSince: firstModified.toUTCString() },
          ),
        );
        expect(updated.status).toBe(200);
        const etagV2 = updated.headers.get("etag");
        expect(etagV2).toBe(yield* expectedEtag("<h1>v2</h1>"));
        expect(etagV2).not.toBe(etagV1);
        expect(yield* Effect.promise(() => updated.text())).toBe(
          "<h1>v2</h1>" + FILE_PREVIEW_SCROLL_SCRIPT,
        );

        const unchangedV2 = HttpServerResponse.toWeb(
          yield* assetFileResponse(
            { path: page, renderIntent: "file-preview" },
            undefined,
            undefined,
            "GET",
            false,
            { ifNoneMatch: etagV2! },
          ),
        );
        expect(unchangedV2.status).toBe(304);
        expect(unchangedV2.headers.get("etag")).toBe(etagV2);
        expect(yield* Effect.promise(() => unchangedV2.text())).toBe("");

        // Oversized preview HTML falls through without stat-based validators or 304 responses.
        const oversizedPage = path.join(directory, "huge.html");
        yield* fs.writeFileString(
          oversizedPage,
          "x".repeat(MCP_APP_MAX_HTML_BYTES + 128 * 1024 + 1),
        );
        const oversized = HttpServerResponse.toWeb(
          yield* assetFileResponse(
            { path: oversizedPage, renderIntent: "file-preview" },
            undefined,
            undefined,
            "GET",
            false,
            { ifNoneMatch: "*" },
          ),
        );
        expect(oversized.status).toBe(200);
        expect(oversized.headers.get("cache-control")).toBe("private, no-cache");
        expect(oversized.headers.get("etag")).toBeNull();
        expect(oversized.headers.get("last-modified")).toBeNull();
      }).pipe(Effect.provide(layerFileResponse)),
  );

  it.effect(
    "revalidates mutable file-preview dependencies from content bytes across same-size same-mtime edits while preserving Range",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const digest = yield* Digest.Digest;
        const directory = yield* fs.makeTempDirectoryScoped({
          prefix: "t3-file-preview-dep-304-",
        });
        const style = path.join(directory, "report.css");
        const firstModified = DateTime.toDateUtc(DateTime.makeUnsafe("2026-02-01T00:00:00.000Z"));
        const expectedEtag = (content: string) =>
          digest
            .digestHex(Digest.sha256, new TextEncoder().encode(content))
            .pipe(Effect.map((hash) => `W/"fp-${hash.slice(0, 32)}"`));

        yield* fs.writeFileString(style, "body{color:red}");
        yield* fs.utimes(style, firstModified, firstModified);

        const initial = HttpServerResponse.toWeb(
          yield* assetFileResponse({ path: style, renderIntent: "file-preview" }),
        );
        expect(initial.status).toBe(200);
        expect(initial.headers.get("cache-control")).toBe("private, no-cache");
        expect(initial.headers.get("accept-ranges")).toBe("bytes");
        expect(initial.headers.get("last-modified")).toBeNull();
        const etagV1 = initial.headers.get("etag");
        expect(etagV1).toMatch(/^W\/"fp-[0-9a-f]{32}"$/);
        expect(etagV1).toBe(yield* expectedEtag("body{color:red}"));
        expect(yield* Effect.promise(() => initial.text())).toBe("body{color:red}");

        const head = HttpServerResponse.toWeb(
          yield* assetFileResponse(
            { path: style, renderIntent: "file-preview" },
            undefined,
            undefined,
            "HEAD",
          ),
        );
        expect(head.status).toBe(200);
        expect(head.headers.get("etag")).toBe(etagV1);
        expect(head.headers.get("accept-ranges")).toBe("bytes");
        expect(head.headers.get("last-modified")).toBeNull();
        expect(head.headers.get("content-length")).toBe(String("body{color:red}".length));
        expect(yield* Effect.promise(() => head.text())).toBe("");

        for (const [method, ifNoneMatch] of [
          ["GET", etagV1!],
          ["GET", etagV1!.replace(/^W\//, "")],
          ["GET", `"other", ${etagV1!}`],
          ["GET", "*"],
          ["HEAD", etagV1!],
        ] as const) {
          const unchanged = HttpServerResponse.toWeb(
            yield* assetFileResponse(
              { path: style, renderIntent: "file-preview" },
              undefined,
              undefined,
              method,
              false,
              { ifNoneMatch },
            ),
          );
          expect(unchanged.status).toBe(304);
          expect(unchanged.headers.get("cache-control")).toBe("private, no-cache");
          expect(unchanged.headers.get("etag")).toBe(etagV1);
          expect(unchanged.headers.get("last-modified")).toBeNull();
          expect(unchanged.headers.get("vary")).toBe("Accept-Encoding");
          expect(yield* Effect.promise(() => unchanged.text())).toBe("");
        }

        // Mutable file-preview dependencies never revalidate by timestamp alone.
        const ifModifiedOnly = HttpServerResponse.toWeb(
          yield* assetFileResponse(
            { path: style, renderIntent: "file-preview" },
            undefined,
            undefined,
            "GET",
            false,
            { ifModifiedSince: firstModified.toUTCString() },
          ),
        );
        expect(ifModifiedOnly.status).toBe(200);
        expect(ifModifiedOnly.headers.get("etag")).toBe(etagV1);
        expect(ifModifiedOnly.headers.get("last-modified")).toBeNull();
        expect(yield* Effect.promise(() => ifModifiedOnly.text())).toBe("body{color:red}");

        // Same-length overwrite with restored mtime must not return stale 304 on If-None-Match or If-Modified-Since.
        yield* fs.writeFileString(style, "body{color:tan}");
        yield* fs.utimes(style, firstModified, firstModified);
        const statAfterEdit = yield* fs.stat(style);
        expect(statAfterEdit.size).toBe(BigInt(Buffer.byteLength("body{color:red}")));
        expect(Option.getOrUndefined(statAfterEdit.mtime)?.getTime()).toBe(firstModified.getTime());

        const updatedByEtag = HttpServerResponse.toWeb(
          yield* assetFileResponse(
            { path: style, renderIntent: "file-preview" },
            undefined,
            undefined,
            "GET",
            false,
            { ifNoneMatch: etagV1! },
          ),
        );
        expect(updatedByEtag.status).toBe(200);
        const etagV2 = updatedByEtag.headers.get("etag");
        expect(etagV2).toBe(yield* expectedEtag("body{color:tan}"));
        expect(etagV2).not.toBe(etagV1);
        expect(updatedByEtag.headers.get("last-modified")).toBeNull();
        expect(yield* Effect.promise(() => updatedByEtag.text())).toBe("body{color:tan}");

        const updatedByMtime = HttpServerResponse.toWeb(
          yield* assetFileResponse(
            { path: style, renderIntent: "file-preview" },
            undefined,
            undefined,
            "GET",
            false,
            { ifModifiedSince: firstModified.toUTCString() },
          ),
        );
        expect(updatedByMtime.status).toBe(200);
        expect(updatedByMtime.headers.get("etag")).toBe(etagV2);
        expect(updatedByMtime.headers.get("last-modified")).toBeNull();
        expect(yield* Effect.promise(() => updatedByMtime.text())).toBe("body{color:tan}");

        const unchangedV2 = HttpServerResponse.toWeb(
          yield* assetFileResponse(
            { path: style, renderIntent: "file-preview" },
            undefined,
            undefined,
            "GET",
            false,
            { ifNoneMatch: etagV2! },
          ),
        );
        expect(unchangedV2.status).toBe(304);
        expect(unchangedV2.headers.get("etag")).toBe(etagV2);
        expect(yield* Effect.promise(() => unchangedV2.text())).toBe("");

        // If-None-Match takes precedence over Range on bounded file-preview dependencies (RFC 9110 §13.2.2).
        for (const range of ["bytes=11-14", "bytes=15-"] as const) {
          const rangeUnchanged = HttpServerResponse.toWeb(
            yield* assetFileResponse(
              { path: style, renderIntent: "file-preview" },
              range,
              undefined,
              "GET",
              false,
              { ifNoneMatch: etagV2! },
            ),
          );
          expect(rangeUnchanged.status).toBe(304);
          expect(rangeUnchanged.headers.get("etag")).toBe(etagV2);
          expect(rangeUnchanged.headers.get("content-range")).toBeNull();
          expect(rangeUnchanged.headers.get("vary")).toBe("Accept-Encoding");
          expect(yield* Effect.promise(() => rangeUnchanged.text())).toBe("");
        }

        // Byte-range requests with mismatched ETag or without validators remain 206/416 and honor If-Range fallback.
        const partial = HttpServerResponse.toWeb(
          yield* assetFileResponse(
            { path: style, renderIntent: "file-preview" },
            "bytes=11-14",
            undefined,
            "GET",
            false,
            { ifNoneMatch: etagV1! },
          ),
        );
        expect(partial.status).toBe(206);
        expect(partial.headers.get("accept-ranges")).toBe("bytes");
        expect(partial.headers.get("content-range")).toBe("bytes 11-14/15");
        expect(partial.headers.get("etag")).toBeNull();
        expect(partial.headers.get("last-modified")).toBeNull();
        expect(yield* Effect.promise(() => partial.text())).toBe("tan}");

        const ifRangeFallback = HttpServerResponse.toWeb(
          yield* assetFileResponse(
            { path: style, renderIntent: "file-preview" },
            "bytes=0-3",
            '"old-etag"',
            "GET",
          ),
        );
        expect(ifRangeFallback.status).toBe(200);
        expect(ifRangeFallback.headers.get("etag")).toBe(etagV2);
        expect(yield* Effect.promise(() => ifRangeFallback.text())).toBe("body{color:tan}");

        for (const conditional of [undefined, { ifNoneMatch: etagV1! }]) {
          const unsatisfiable = HttpServerResponse.toWeb(
            yield* assetFileResponse(
              { path: style, renderIntent: "file-preview" },
              "bytes=15-",
              undefined,
              "GET",
              false,
              conditional,
            ),
          );
          expect(unsatisfiable.status).toBe(416);
          expect(unsatisfiable.headers.get("content-range")).toBe("bytes */15");
          expect(unsatisfiable.headers.get("etag")).toBeNull();
        }

        // Audio/video dependencies inside a file-preview skip buffering and validators while supporting Range.
        const clip = path.join(directory, "clip.mp4");
        yield* fs.writeFileString(clip, "0123456789");
        const previewVideoRange = HttpServerResponse.toWeb(
          yield* assetFileResponse({ path: clip, renderIntent: "file-preview" }, "bytes=0-3"),
        );
        expect(previewVideoRange.status).toBe(206);
        expect(previewVideoRange.headers.get("content-type")).toBe("video/mp4");
        expect(previewVideoRange.headers.get("content-range")).toBe("bytes 0-3/10");
        expect(previewVideoRange.headers.get("etag")).toBeNull();
        expect(previewVideoRange.headers.get("last-modified")).toBeNull();
        expect(yield* Effect.promise(() => previewVideoRange.text())).toBe("0123");

        const previewVideoConditional = HttpServerResponse.toWeb(
          yield* assetFileResponse(
            { path: clip, renderIntent: "file-preview" },
            undefined,
            undefined,
            "GET",
            false,
            { ifNoneMatch: "*" },
          ),
        );
        expect(previewVideoConditional.status).toBe(200);
        expect(previewVideoConditional.headers.get("etag")).toBeNull();
        expect(previewVideoConditional.headers.get("last-modified")).toBeNull();
        expect(yield* Effect.promise(() => previewVideoConditional.text())).toBe("0123456789");

        // Oversized file-preview dependencies omit validators and never return 304 while preserving Range.
        const oversizedStyle = path.join(directory, "huge.css");
        const oversizedBytes = new Uint8Array(MCP_APP_MAX_HTML_BYTES + 1).fill(120);
        yield* fs.writeFile(oversizedStyle, oversizedBytes);
        yield* fs.utimes(oversizedStyle, firstModified, firstModified);
        for (const conditional of [
          { ifNoneMatch: "*" },
          { ifModifiedSince: firstModified.toUTCString() },
        ]) {
          const oversized = HttpServerResponse.toWeb(
            yield* assetFileResponse(
              { path: oversizedStyle, renderIntent: "file-preview" },
              undefined,
              undefined,
              "GET",
              false,
              conditional,
            ),
          );
          expect(oversized.status).toBe(200);
          expect(oversized.headers.get("cache-control")).toBe("private, no-cache");
          expect(oversized.headers.get("etag")).toBeNull();
          expect(oversized.headers.get("last-modified")).toBeNull();
        }
        const oversizedRange = HttpServerResponse.toWeb(
          yield* assetFileResponse(
            { path: oversizedStyle, renderIntent: "file-preview" },
            "bytes=0-3",
          ),
        );
        expect(oversizedRange.status).toBe(206);
        expect(oversizedRange.headers.get("content-range")).toBe(
          `bytes 0-3/${oversizedBytes.byteLength}`,
        );
        expect(oversizedRange.headers.get("etag")).toBeNull();
        expect(oversizedRange.headers.get("last-modified")).toBeNull();
        expect(yield* Effect.promise(() => oversizedRange.text())).toBe("xxxx");
      }).pipe(Effect.provide(layerFileResponse)),
  );

  it.effect("keeps audio and video assets no-store without validators or 304 responses", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-media-no-304-" });
      const filePath = path.join(directory, "clip.mp4");
      yield* fs.writeFileString(filePath, "video-bytes");
      const canonicalPath = yield* fs.realPath(filePath);
      const file = yield* openMediaFile(canonicalPath);
      if (!file) throw new Error("Expected an opened media file");

      for (const asset of [
        { path: canonicalPath, mimeType: "video/mp4" },
        { path: canonicalPath, file, mimeType: "audio/wav" },
      ]) {
        const response = HttpServerResponse.toWeb(
          yield* assetFileResponse(asset, undefined, undefined, "GET", false, { ifNoneMatch: "*" }),
        );
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("private, no-store");
        expect(response.headers.get("etag")).toBeNull();
        expect(response.headers.get("last-modified")).toBeNull();
        expect(yield* Effect.promise(() => response.text())).toBe("video-bytes");
      }
    }).pipe(Effect.scoped, Effect.provide(layerFileResponse)),
  );

  it.effect("omits validators and skips 304 when a file lacks an mtime", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-asset-no-mtime-" });
      const filePath = path.join(directory, "photo.png");
      yield* fs.writeFileString(filePath, "png-without-mtime");
      const noMtimeFs = FileSystem.FileSystem.of({
        ...fs,
        stat: (candidate) =>
          fs.stat(candidate).pipe(Effect.map((info) => ({ ...info, mtime: Option.none() }))),
      });
      const response = HttpServerResponse.toWeb(
        yield* assetFileResponse(
          { path: filePath, mimeType: "image/png" },
          undefined,
          undefined,
          "GET",
          false,
          { ifNoneMatch: "*" },
        ).pipe(Effect.provideService(FileSystem.FileSystem, noMtimeFs)),
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("etag")).toBeNull();
      expect(response.headers.get("last-modified")).toBeNull();
      expect(yield* Effect.promise(() => response.text())).toBe("png-without-mtime");
    }).pipe(Effect.provide(layerFileResponse)),
  );

  it.effect(
    "omits stale uncompressed Content-Length on compressed HEAD while keeping identity length when uncompressed",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-preview-head-gzip-" });
          const largeCss = "body{color:red;margin:0;padding:0;}\n".repeat(40);
          const smallCss = "body{color:red}";
          const largePng = new Uint8Array(1024).fill(0x41);
          const largeCssPath = path.join(directory, "large.css");
          const smallCssPath = path.join(directory, "small.css");
          const largePngPath = path.join(directory, "large.png");
          yield* fs.writeFileString(largeCssPath, largeCss);
          yield* fs.writeFileString(smallCssPath, smallCss);
          yield* fs.writeFile(largePngPath, largePng);

          const assets = {
            "/large.css": largeCssPath,
            "/small.css": smallCssPath,
            "/large.png": largePngPath,
          } as const;
          const route = (resource: keyof typeof assets) =>
            HttpRouter.add(
              "GET",
              resource,
              Effect.gen(function* () {
                const request = yield* HttpServerRequest.HttpServerRequest;
                return yield* assetFileResponse(
                  { path: assets[resource], renderIntent: "file-preview" },
                  request.method === "GET" ? request.headers.range : undefined,
                  request.headers["if-range"],
                  request.method === "HEAD" ? "HEAD" : "GET",
                  false,
                  { ifNoneMatch: request.headers["if-none-match"] },
                );
              }),
            );
          const layerApp = Layer.mergeAll(
            route("/large.css"),
            route("/small.css"),
            route("/large.png"),
            ServerHttp.layerHttpCompression,
          ).pipe(Layer.provideMerge(layerFileResponse));
          const services = yield* Layer.build(
            HttpRouter.serve(layerApp, { disableListenLog: true, disableLogger: true }).pipe(
              Layer.provideMerge(NodeHttpServer.layerTest),
            ),
          );
          const client = Context.get(services, HttpClient.HttpClient);
          const request = (resource: string, method: "GET" | "HEAD", acceptEncoding: string) =>
            client.execute(
              HttpClientRequest.make(method)(resource, {
                headers: { "accept-encoding": acceptEncoding },
              }),
            );

          const getGzip = yield* request("/large.css", "GET", "gzip");
          expect(getGzip.status).toBe(200);
          expect(getGzip.headers["content-encoding"]).toBe("gzip");
          expect(getGzip.headers["vary"]).toContain("Accept-Encoding");
          expect(Number(getGzip.headers["content-length"])).toBeLessThan(
            Buffer.byteLength(largeCss),
          );
          expect(yield* getGzip.text).toBe(largeCss);

          const headGzip = yield* request("/large.css", "HEAD", "gzip");
          expect(headGzip.status).toBe(200);
          expect(headGzip.headers["content-encoding"]).toBe("gzip");
          expect(headGzip.headers["vary"]).toContain("Accept-Encoding");
          expect(headGzip.headers["content-length"]).toBeUndefined();
          expect(headGzip.headers["etag"]).toBe(getGzip.headers["etag"]);
          expect(yield* headGzip.text).toBe("");

          const headIdentity = yield* request("/large.css", "HEAD", "identity");
          expect(headIdentity.status).toBe(200);
          expect(headIdentity.headers["content-encoding"]).toBeUndefined();
          expect(headIdentity.headers["vary"]).toContain("Accept-Encoding");
          expect(headIdentity.headers["content-length"]).toBe(String(Buffer.byteLength(largeCss)));
          expect(yield* headIdentity.text).toBe("");

          const headSmall = yield* request("/small.css", "HEAD", "gzip");
          expect(headSmall.status).toBe(200);
          expect(headSmall.headers["content-encoding"]).toBeUndefined();
          expect(headSmall.headers["content-length"]).toBe(String(Buffer.byteLength(smallCss)));
          expect(yield* headSmall.text).toBe("");

          const headPng = yield* request("/large.png", "HEAD", "gzip");
          expect(headPng.status).toBe(200);
          expect(headPng.headers["content-encoding"]).toBeUndefined();
          expect(headPng.headers["content-length"]).toBe(String(largePng.byteLength));
          expect(yield* headPng.text).toBe("");
        }),
      ).pipe(Effect.provide(layerFileResponse)),
  );
});

describe("classifyViewerPath", () => {
  it("classifies markdown extensions and decodes the suffix", () => {
    expect(classifyViewerPath("/Users/me/report.md")).toEqual({
      absolutePath: "/Users/me/report.md",
      kind: "markdown",
    });
    expect(classifyViewerPath("/Users/me/notes.MARKDOWN")?.kind).toBe("markdown");
    // Percent-encoded segments (e.g. spaces) are decoded back to the real path.
    expect(classifyViewerPath("/Users/me/my%20report.md")?.absolutePath).toBe(
      "/Users/me/my report.md",
    );
  });

  it("classifies html extensions", () => {
    expect(classifyViewerPath("/tmp/out.html")).toEqual({
      absolutePath: "/tmp/out.html",
      kind: "html",
    });
    expect(classifyViewerPath("/tmp/out.HTM")?.kind).toBe("html");
  });

  it("classifies text/code extensions as text", () => {
    expect(classifyViewerPath("/Users/me/notes.txt")).toEqual({
      absolutePath: "/Users/me/notes.txt",
      kind: "text",
    });
    expect(classifyViewerPath("/Users/me/validate_sql_qa.py")?.kind).toBe("text");
    expect(classifyViewerPath("/tmp/server.LOG")?.kind).toBe("text");
    expect(classifyViewerPath("/a/Component.tsx")?.kind).toBe("text");
  });

  it("rejects relative paths and malformed encodings", () => {
    expect(classifyViewerPath("Users/me/report.md")).toBeNull();
    expect(classifyViewerPath("")).toBeNull();
    expect(classifyViewerPath("/Users/me/%E0%A4%A.md")).toBeNull();
  });

  it("classifies image extensions, which are served as bytes", () => {
    // Previously null, which is why opening one failed with "Failed to read '<path>'":
    // the route rejected it, and the RPC fell into the text reader's binary guard.
    expect(classifyViewerPath("/Users/me/photo.png")).toEqual({
      absolutePath: "/Users/me/photo.png",
      kind: "image",
    });
    for (const path of [
      "/a/b.jpg",
      "/a/b.JPEG",
      "/a/b.gif",
      "/a/b.webp",
      "/a/b.avif",
      "/a/b.ico",
    ]) {
      expect(classifyViewerPath(path)?.kind).toBe("image");
    }
    // SVG is an image here, but the route serves it under the strict asset CSP
    // rather than the html one, since a top-level .svg navigation can run script.
    expect(classifyViewerPath("/a/logo.svg")?.kind).toBe("image");
  });

  it("classifies video, which streams bytes rather than being read as text", () => {
    expect(classifyViewerPath("/Users/me/demo.mp4")).toEqual({
      absolutePath: "/Users/me/demo.mp4",
      kind: "video",
    });
    expect(classifyViewerPath("/Users/me/clip.MOV")?.kind).toBe("video");
    expect(classifyViewerPath("/Users/me/clip.webm")?.kind).toBe("video");
    expect(classifyViewerPath("/Users/me/clip.m4v")?.kind).toBe("video");
    expect(classifyViewerPath("/Users/me/clip.ogv")?.kind).toBe("video");
  });

  it("classifies audio, which takes the same byte-and-Range branch as video", () => {
    // Same NUL-byte problem as video, and the same need for Range: seeking a
    // podcast-length .mp3 fails exactly the way seeking a video does without it.
    expect(classifyViewerPath("/Users/me/talk.mp3")).toEqual({
      absolutePath: "/Users/me/talk.mp3",
      kind: "audio",
    });
    for (const path of [
      "/a/b.WAV",
      "/a/b.m4a",
      "/a/b.flac",
      "/a/b.aac",
      "/a/b.ogg",
      "/a/b.oga",
      "/a/b.opus",
    ]) {
      expect(classifyViewerPath(path)?.kind).toBe("audio");
    }
  });

  it("still rejects media it cannot serve, so the 400 is not blanket-removed", () => {
    expect(classifyViewerPath("/Users/me/clip.avi")).toBeNull();
    expect(classifyViewerPath("/Users/me/clip.mkv")).toBeNull();
    expect(classifyViewerPath("/Users/me/archive.zip")).toBeNull();
  });

  it("rejects unsupported, secret, and extension-less files", () => {
    // `video.mp4` used to be asserted null here; video is a served kind of its own
    // now, and the case it stood for lives in the two assertions above.
    expect(classifyViewerPath("/Users/me/secret.env")).toBeNull();
    expect(classifyViewerPath("/Users/me/Makefile")).toBeNull();
    // A dot in a parent directory is not an extension of the final segment.
    expect(classifyViewerPath("/Users/me.dir/report")).toBeNull();
  });

  it("rejects a NUL byte, which makes Node's path APIs throw rather than fail", () => {
    // The text path only absorbed this by accident (realpath rejected it into a
    // 404); the byte path has no such accident to rely on.
    expect(classifyViewerPath("/Users/me/report%00.md")).toBeNull();
    expect(classifyViewerPath("/Users/me/photo%00.png")).toBeNull();
  });
});

describe("isGrantableViewerAssetDirectory", () => {
  // Identities, not paths. Every string comparison here was defeated by another spelling of
  // the same directory; a macOS firmlink (/System/Volumes/Data/Users/me IS /Users/me, no
  // shared prefix, unchanged by realpath) showed the premise was wrong.
  const root = { dev: 1, ino: 2 };
  const users = { dev: 1, ino: 10 };
  const home = { dev: 1, ino: 20 };
  const homeChain = [home, users, root];

  it("refuses home and every ancestor of it, however they are spelled", () => {
    expect(isGrantableViewerAssetDirectory(home, homeChain, false)).toBe(false);
    expect(isGrantableViewerAssetDirectory(users, homeChain, false)).toBe(false);
    expect(isGrantableViewerAssetDirectory(root, homeChain, false)).toBe(false);
    // The firmlink alias resolves to home's identity, so it is refused by the same
    // check that refuses home — no extra rule, which is the point of the rewrite.
    expect(isGrantableViewerAssetDirectory({ dev: 1, ino: 20 }, homeChain, false)).toBe(false);
  });

  it("allows a directory a prototype actually lives in", () => {
    // Inside home.
    expect(isGrantableViewerAssetDirectory({ dev: 1, ino: 21 }, homeChain, false)).toBe(true);
    // Outside home entirely (/tmp/build). A strict descendant-of-home rule would
    // have refused this; it is grantable because it is not home nor above it.
    expect(isGrantableViewerAssetDirectory({ dev: 1, ino: 99 }, homeChain, false)).toBe(true);
    // Same inode number on a different device is a different directory.
    expect(isGrantableViewerAssetDirectory({ dev: 2, ino: 20 }, homeChain, false)).toBe(true);
  });
});

describe("classifyViewerAssetPath", () => {
  const grant = "/Users/me/proto";

  it("serves the asset kinds a document legitimately loads", () => {
    expect(classifyViewerAssetPath(grant, `${grant}/app.js`)?.contentType).toBe(
      "text/javascript; charset=utf-8",
    );
    expect(classifyViewerAssetPath(grant, `${grant}/assets/site.css`)?.contentType).toBe(
      "text/css; charset=utf-8",
    );
    expect(classifyViewerAssetPath(grant, `${grant}/img/logo.png`)?.contentType).toBe("image/png");
    expect(classifyViewerAssetPath(grant, `${grant}/page.html`)).toEqual({
      contentType: "text/html; charset=utf-8",
      isDocument: true,
    });
  });

  it("refuses the kinds a document has no legitimate use for", () => {
    // The grant is a whole SUBTREE and the document that reads it runs script under
    // a sandbox-only CSP that restricts no fetch destination. An unlisted extension
    // used to fall back to text/plain, so every one of these was readable and
    // exfiltratable by a hostile document sitting at the top of the tree.
    expect(classifyViewerAssetPath(grant, `${grant}/notes.txt`)).toBeNull();
    expect(classifyViewerAssetPath(grant, `${grant}/secret.env`)).toBeNull();
    expect(classifyViewerAssetPath(grant, `${grant}/id_rsa`)).toBeNull();
    expect(classifyViewerAssetPath(grant, `${grant}/credentials.pem`)).toBeNull();
    // No extension at all: `lastIndexOf(".")` must not read a dot from a parent
    // segment, and must not slice the last character off a bare filename.
    expect(classifyViewerAssetPath(grant, `${grant}/Makefile`)).toBeNull();
    expect(classifyViewerAssetPath("/Users/me.dir", "/Users/me.dir/report")).toBeNull();
  });

  it("refuses dot segments below the grant, which is where credentials live", () => {
    expect(classifyViewerAssetPath("/Users/me", "/Users/me/.ssh/known_hosts.json")).toBeNull();
    expect(classifyViewerAssetPath("/Users/me", "/Users/me/.aws/config.json")).toBeNull();
    expect(classifyViewerAssetPath("/Users/me", "/Users/me/.env.json")).toBeNull();
  });

  it("still admits non-secret-looking files anywhere under the grant", () => {
    // The residual: a `.json` outside a dot-directory is readable anywhere below the grant.
    // That is why the grant is bounded (isGrantableViewerAssetDirectory), and closing it
    // properly needs a real CSP, not a filename filter.
    expect(
      classifyViewerAssetPath("/Users/me/proto", "/Users/me/proto/deep/nested/data.json"),
    ).not.toBeNull();
  });

  it("allows dot segments in the grant itself, so a document under one still loads", () => {
    // Only the portion BELOW the grant is filtered: a prototype checked out at
    // ~/.local/share/proto must still be able to load its own assets.
    expect(
      classifyViewerAssetPath("/Users/me/.local/proto", "/Users/me/.local/proto/app.js")
        ?.contentType,
    ).toBe("text/javascript; charset=utf-8");
  });
});

describe("assetResponseHeaders", () => {
  it("sandboxes SVG and other XML assets", () => {
    expect(assetResponseHeaders("/attachments/user-image.svg")).toMatchObject({
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      "X-Content-Type-Options": "nosniff",
    });
    expect(assetResponseHeaders("/attachments/user-image.SVG")).toHaveProperty(
      "Content-Security-Policy",
    );
    for (const name of ["page.xhtml", "page.XHT", "feed.xml", "sheet.xsl", "feed.rss"]) {
      expect(assetResponseHeaders(`/workspace/${name}`)).toHaveProperty(
        "Content-Security-Policy",
        "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      );
    }
    expect(assetResponseHeaders("/workspace/photo.png")).not.toHaveProperty(
      "Content-Security-Policy",
    );
  });

  it("chooses the sandbox from the same type it serves", () => {
    for (const name of ["page.html", "page.HTM", "page.shtml"]) {
      expect(assetResponseHeaders(`/workspace/${name}`)).toMatchObject({
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": "sandbox allow-scripts allow-forms allow-popups allow-downloads",
      });
    }
    expect(assetResponseHeaders("/workspace/page.xhtml")).toMatchObject({
      "Content-Type": "application/xhtml+xml",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    });
    expect(assetResponseHeaders("/workspace/report.docx")).toHaveProperty(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    );
    expect(assetResponseHeaders("/attachments/upload.bin")).toHaveProperty(
      "Content-Type",
      "application/octet-stream",
    );
  });
  it("serves inline attachment documents with their declared mime type", () => {
    expect(
      assetResponseHeaders("/attachments/upload.bin", { mimeType: "application/pdf" }),
    ).toMatchObject({
      "Content-Type": "application/pdf",
    });
    expect(
      assetResponseHeaders("/attachments/upload.bin", { mimeType: "text/html" }),
    ).toMatchObject({
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "sandbox allow-scripts allow-forms allow-popups allow-downloads",
    });
  });

  it("serves the real filename and mime type when the claims carry them", () => {
    expect(
      assetResponseHeaders("/attachments/thread-1-abc-pdf.pdf", {
        download: true,
        fileName: "Q3 report.pdf",
        mimeType: "application/pdf",
      }),
    ).toMatchObject({
      "Content-Disposition": 'attachment; filename="Q3 report.pdf"',
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Content-Type": "application/pdf",
    });
  });

  it("keeps renderable mime types as octet-stream downloads", () => {
    for (const mimeType of [
      "text/html",
      "text/xml",
      "image/svg+xml",
      "application/xhtml+xml",
      "application/rss+xml",
      "APPLICATION/XML",
      "IMAGE/SVG+XML",
      "application/xml-dtd",
      "application/xml-external-parsed-entity",
      "not a mime",
    ]) {
      expect(
        assetResponseHeaders("/attachments/upload.bin", { download: true, mimeType }),
      ).toHaveProperty("Content-Type", "application/octet-stream");
    }
  });
});

describe("downloadContentDisposition", () => {
  it("keeps percent escapes out of the legacy filename and literal in filename*", () => {
    expect(downloadContentDisposition("build%20notes.txt")).toBe(
      "attachment; filename=\"build_20notes.txt\"; filename*=UTF-8''build%2520notes.txt",
    );
    expect(downloadContentDisposition("50% complete.txt")).toBe(
      'attachment; filename="50% complete.txt"',
    );
  });

  it("quotes plain names and strips quotes and control characters", () => {
    expect(downloadContentDisposition("report.pdf")).toBe('attachment; filename="report.pdf"');
    expect(downloadContentDisposition('we"ird\n.pdf')).toBe('attachment; filename="we_ird_.pdf"');
  });
});

describe("resolveViewerAssetGrantDecision", () => {
  // Drives the REAL decision (ancestor walk, containment probe, null handling) over a fake
  // filesystem where one directory is reachable by two unrelated paths. Every past bypass was
  // that shape, and the suite missed them all by testing only the final comparison.
  const dirname = (path: string) => {
    const trimmed = path.length > 1 ? path.replace(/\/+$/, "") : path;
    const cut = trimmed.lastIndexOf("/");
    return cut <= 0 ? "/" : trimmed.slice(0, cut);
  };
  const join = (...segments: ReadonlyArray<string>) => segments.join("/").replace(/\/+/g, "/");

  // "/" and "/Users" and home, plus an alias namespace under "/alias/data" that
  // reaches the SAME home directory — the firmlink shape.
  const tree: Record<string, { dev: number; ino: number }> = {
    "/": { dev: 1, ino: 1 },
    "/Users": { dev: 1, ino: 2 },
    "/Users/me": { dev: 1, ino: 3 },
    "/Users/me/proto": { dev: 1, ino: 4 },
    "/tmp": { dev: 1, ino: 5 },
    "/alias": { dev: 1, ino: 6 },
    "/alias/data": { dev: 1, ino: 7 },
    "/alias/data/Users": { dev: 1, ino: 2 },
    "/alias/data/Users/me": { dev: 1, ino: 3 },
    "/alias/data/Users/me/proto": { dev: 1, ino: 4 },
  };
  const decide = (directory: string) =>
    resolveViewerAssetGrantDecision({
      directory,
      homeDirectory: "/Users/me",
      identityOf: (path) => tree[path] ?? null,
      dirname,
      join,
    });

  it("refuses home, its ancestors, and their aliases", () => {
    expect(decide("/Users/me")).toBe(false);
    expect(decide("/Users")).toBe(false);
    expect(decide("/")).toBe(false);
    // The alias of home shares home's identity, so the chain catches it.
    expect(decide("/alias/data/Users/me")).toBe(false);
    expect(decide("/alias/data/Users")).toBe(false);
    // The alias ROOT has an identity of its own and appears nowhere in the chain —
    // this is the one the identity rewrite still granted, caught only by the
    // containment probe.
    expect(decide("/alias/data")).toBe(false);
  });

  it("does NOT cover an alias grandparent, which is the documented residual", () => {
    // "/alias" contains home too, but the probe tests only join("/alias", "Users/me") and misses.
    // This is the real /System case, unexploitable only because it is a sealed root-owned volume.
    // Asserted so widening the probe later shows up as a failure here.
    expect(decide("/alias")).toBe(true);
  });

  it("still grants a directory a prototype lives in", () => {
    expect(decide("/Users/me/proto")).toBe(true);
    expect(decide("/alias/data/Users/me/proto")).toBe(true);
    expect(decide("/tmp")).toBe(true);
  });

  it("refuses when either side cannot be identified, rather than only the grant", () => {
    expect(decide("/does/not/exist")).toBe(false);
    expect(
      resolveViewerAssetGrantDecision({
        directory: "/Users/me/proto",
        homeDirectory: "/unreadable",
        identityOf: (path) => tree[path] ?? null,
        dirname,
        join,
      }),
    ).toBe(false);
  });
});

describe("viewerMediaContentType", () => {
  it("pins a type for every video extension the classifier admits", () => {
    expect(viewerMediaContentType("/Users/me/demo.mp4")).toEqual({ "Content-Type": "video/mp4" });
    expect(viewerMediaContentType("/Users/me/demo.WEBM")).toEqual({ "Content-Type": "video/webm" });
    expect(viewerMediaContentType("/Users/me/clip.mov")).toEqual({
      "Content-Type": "video/quicktime",
    });
  });

  // The 416 and 413 bodies are text. Spreading a video Content-Type onto them
  // labels "Requested range not satisfiable" as video/mp4, which is why this is a
  // separate object rather than part of the shared video header block.
  it("is empty for a path it cannot vouch for, so nothing is asserted by default", () => {
    expect(viewerMediaContentType("/Users/me/clip.avi")).toEqual({});
    expect(viewerMediaContentType("/Users/me/Makefile")).toEqual({});
  });
});

describe("assetVideoRangeResponse", () => {
  it("advertises Range on a rangeless response rather than a bare 200", () => {
    expect(assetVideoRangeResponse(undefined, 3_014_000)).toEqual({
      status: 200,
      headers: { "Accept-Ranges": "bytes" },
    });
  });

  // The open-ended range is what a media element actually sends first, so this is
  // the path every <video> takes, not an edge case.
  it("answers an open-ended range with a 206 clamped to the 8 MiB per-response bound", () => {
    expect(assetVideoRangeResponse("bytes=0-", 100 * 1024 * 1024)).toEqual({
      status: 206,
      offset: 0,
      bytesToRead: 8 * 1024 * 1024,
      headers: {
        "Accept-Ranges": "bytes",
        "Content-Range": `bytes 0-${8 * 1024 * 1024 - 1}/${100 * 1024 * 1024}`,
      },
    });
  });

  it("serves a small file whole and reports the real end byte", () => {
    expect(assetVideoRangeResponse("bytes=0-", 1024)).toEqual({
      status: 206,
      offset: 0,
      bytesToRead: 1024,
      headers: {
        "Accept-Ranges": "bytes",
        "Content-Range": "bytes 0-1023/1024",
      },
    });
  });

  it("returns 416 with a size-only Content-Range for a start past the end", () => {
    expect(assetVideoRangeResponse("bytes=5000-", 1024)).toEqual({
      status: 416,
      headers: { "Accept-Ranges": "bytes", "Content-Range": "bytes */1024" },
    });
  });

  // RFC 9110 lets a server answer an unusable Range with the full representation,
  // which is what the parser's `undefined` means here.
  it("falls back to the full response for a header it cannot use", () => {
    expect(assetVideoRangeResponse("bytes=abc-def", 1024).status).toBe(200);
    expect(assetVideoRangeResponse("bytes=0-1,5-6", 1024).status).toBe(200);
  });

  // The cap bounds the ONE branch a range cannot bound. Both sides are asserted
  // because a cap applied to the ranged branch too would silently break seeking
  // in a large file, which is the case Range exists for.
  it("refuses a rangeless response past the size cap, and only that branch", () => {
    const overCap = 2 * 1024 * 1024 * 1024 + 1;
    expect(assetVideoRangeResponse(undefined, overCap)).toEqual({ status: 413 });
    expect(assetVideoRangeResponse(undefined, 2 * 1024 * 1024 * 1024).status).toBe(200);
    // A header the parser cannot use degrades to the full response, so it is the
    // rangeless branch and must be capped with it.
    expect(assetVideoRangeResponse("bytes=abc-def", overCap)).toEqual({ status: 413 });
    // A real range over the same file still streams its clamped window.
    expect(assetVideoRangeResponse("bytes=0-", overCap)).toEqual({
      status: 206,
      offset: 0,
      bytesToRead: 8 * 1024 * 1024,
      headers: {
        "Accept-Ranges": "bytes",
        "Content-Range": `bytes 0-${8 * 1024 * 1024 - 1}/${overCap}`,
      },
    });
  });
});

describe("viewerMediaContentType", () => {
  // The type must reach the byte responses and NOT the 416/413 ones, whose bodies
  // are text: spreading it there labels "Requested range not satisfiable" as an
  // audio file. Same split the video path already had.
  it("pins a type for both media families", () => {
    expect(viewerMediaContentType("/a/b.mp4")).toEqual({ "Content-Type": "video/mp4" });
    expect(viewerMediaContentType("/a/b.mp3")).toEqual({ "Content-Type": "audio/mpeg" });
    // Containers, not extensions: .m4a is MP4 and .opus is Ogg, and the decoders
    // key on that rather than on the suffix.
    expect(viewerMediaContentType("/a/b.m4a")).toEqual({ "Content-Type": "audio/mp4" });
    expect(viewerMediaContentType("/a/b.opus")).toEqual({ "Content-Type": "audio/ogg" });
    expect(viewerMediaContentType("/a/b.M4V")).toEqual({ "Content-Type": "video/mp4" });
  });

  it("stays empty for anything neither map carries", () => {
    // An empty object leaves the platform's own Mime lookup in place rather than
    // asserting a type this route cannot vouch for.
    expect(viewerMediaContentType("/a/b.mkv")).toEqual({});
    expect(viewerMediaContentType("/a/b.txt")).toEqual({});
  });
});

describe("viewer asset content types", () => {
  // The allow-list stays narrower than what the viewer plays on purpose, but
  // where it names the same extension it must serve the same type: one file
  // arriving as two types on two routes is the `.m4v` class of bug review already
  // caught once.
  it("agrees with the shared media tables wherever they overlap", () => {
    let overlapping = 0;
    for (const [extension, contentType] of Object.entries(VIEWER_ASSET_CONTENT_TYPES)) {
      const shared =
        VIDEO_CONTENT_TYPE_BY_EXTENSION[extension] ?? AUDIO_CONTENT_TYPE_BY_EXTENSION[extension];
      if (shared === undefined) continue;
      overlapping += 1;
      expect(contentType).toBe(shared);
    }
    // Without this the loop passes vacuously if the overlap ever drops to zero.
    expect(overlapping).toBeGreaterThan(0);
  });
});

describe("assetResponseByteCap", () => {
  // The policy, not the arithmetic: which kinds get an unbounded response bounded.
  it("caps images at the value /viewer already uses", () => {
    expect(assetResponseByteCap("/w/logo.png")).toBe(64 * 1024 * 1024);
    for (const path of [
      "/w/a.jpg",
      "/w/a.JPEG",
      "/w/a.gif",
      "/w/a.webp",
      "/w/a.avif",
      "/w/a.ico",
    ]) {
      expect(assetResponseByteCap(path)).toBe(64 * 1024 * 1024);
    }
  });

  it("leaves the kinds /viewer never served uncapped, so no new refusal appears", () => {
    // A PDF past 64 MiB is ordinary. Capping it would be a regression, not a fix.
    expect(assetResponseByteCap("/w/report.pdf")).toBeNull();
    expect(assetResponseByteCap("/w/report.html")).toBeNull();
    expect(assetResponseByteCap("/w/report.htm")).toBeNull();
  });

  it("leaves video to the Range branch, which bounds it per response", () => {
    expect(assetResponseByteCap("/w/demo.mp4")).toBeNull();
    expect(assetResponseByteCap("/w/demo.webm")).toBeNull();
  });
});

describe("viewer route auth ordering", () => {
  // Guards the invariant, not the implementation: everything reachable before
  // `authenticateRawRouteWithScope` must be pure string work over the URL. A stat
  // ahead of it turns 404-vs-416 into an existence oracle and `Content-Range:
  // bytes */N` into a size oracle, for a caller with no credentials at all.
  it("classifies a video path without touching the filesystem", () => {
    const classified = classifyViewerPath("/definitely/does/not/exist/anywhere.mp4");
    expect(classified).toEqual({
      absolutePath: "/definitely/does/not/exist/anywhere.mp4",
      kind: "video",
    });
  });

  // Pins the ORDER, not just the condition: a mutation run showed the waiver assertion
  // survives deleting the auth call and moving the stat ahead of it. Asserts the video
  // branch's first filesystem call comes after the auth call.
  it("authenticates before the video branch touches the filesystem", () => {
    const source = NodeFS.readFileSync(new URL("./http.ts", import.meta.url), "utf8");
    const routeStart = source.indexOf("export const viewerRouteLayer");
    expect(routeStart).toBeGreaterThan(-1);
    const route = source.slice(routeStart);
    const authIndex = route.indexOf("authenticateRawRouteWithScope(AuthOrchestrationReadScope)");
    const videoBranchIndex = route.indexOf('if (kind === "video" || kind === "audio")');
    expect(authIndex).toBeGreaterThan(-1);
    expect(videoBranchIndex).toBeGreaterThan(-1);
    expect(authIndex).toBeLessThan(videoBranchIndex);
    // And the branch really is the thing that stats, so the ordering above is
    // about the call that matters rather than an unrelated landmark.
    expect(route.slice(videoBranchIndex)).toContain("fileSystem.stat(absolutePath)");
  });

  // A co-located reverse proxy is indistinguishable from a local process, and seven of eight
  // measured proxy configurations let a remote unauthenticated visitor read any file through a
  // local-process waiver. Pins that no condition of any shape precedes the auth call again.
  it("authenticates unconditionally, with no branch ahead of the auth call", () => {
    const source = NodeFS.readFileSync(new URL("./http.ts", import.meta.url), "utf8");
    // A waiver predicate must not come back under any name.
    expect(source).not.toContain("WaivableLocalRequest");
    expect(source).not.toContain("LocalLoopbackRequest");

    const routeStart = source.indexOf("export const viewerRouteLayer");
    expect(routeStart).toBeGreaterThan(-1);
    const route = source.slice(routeStart);
    // Route-body indent (four spaces) with no `if` wrapping it. A conditional would
    // indent the call further, so the exact prefix is the assertion.
    const authStatement = "\n    yield* authenticateRawRouteWithScope(AuthOrchestrationReadScope);";
    expect(route).toContain(authStatement);
    // And nothing keyed on the file kind may run before it, or a kind could skip auth.
    const authIndex = route.indexOf(authStatement);
    const firstKindBranch = route.indexOf('kind === "');
    expect(firstKindBranch).toBeGreaterThan(-1);
    expect(authIndex).toBeLessThan(firstKindBranch);

    // The assertions above still let a bypass back in above the auth call, so the route may
    // contain exactly the two documented early returns before it authenticates. Line-based and
    // comment-skipping on purpose: a substring scan tripped on prose and missed a bypass placed
    // above the destructuring.
    const earlyReturns = route
      .slice(0, authIndex)
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => {
        if (line.startsWith("//") || line.startsWith("*") || line.startsWith("/*")) return false;
        return /\breturn\b/.test(line);
      });
    // Both 400s stay ahead of auth so a bad URL or extension is not reported as "not signed in".
    // The status check stops a bypass swapped in for one of them from keeping the count at 2.
    // If this fails on `status: 400` rather than the count, suspect the formatter wrapping the
    // `!target` return (it sits near the line width).
    expect(earlyReturns).toHaveLength(2);
    for (const line of earlyReturns) {
      expect(line).toContain("status: 400");
    }
  });
});

describe("logRouteRefusals", () => {
  const captureLogs = () => {
    const logs: Array<{ readonly message: unknown }> = [];
    const logger = Logger.make(({ message }) => {
      logs.push({ message });
    });
    return { logs, layer: Logger.layer([logger], { mergeWithExisting: false }) };
  };

  const run = (status: number) =>
    Effect.gen(function* () {
      const capture = captureLogs();
      yield* Effect.succeed(HttpServerResponse.text("body", { status })).pipe(
        logRouteRefusals("/viewer"),
        Effect.provideService(HttpServerRequest.HttpServerRequest, {
          url: "/viewer/Users/me/clip.mp4",
        } as HttpServerRequest.HttpServerRequest),
        Effect.provide(capture.layer),
      );
      return capture.logs;
    });

  // Refusals are what is invisible today; a per-request line on a route that
  // streams a 561 MB file in 8 MiB windows would be its own problem.
  it.effect("logs every refusal status the byte routes answer with", () =>
    Effect.gen(function* () {
      for (const status of [400, 404, 413, 416, 500]) {
        const logs = yield* run(status);
        expect(logs).toHaveLength(1);
        expect(String(logs[0]?.message)).toContain("refused");
      }
    }),
  );

  it.effect("stays silent on every success, including a 206 range", () =>
    Effect.gen(function* () {
      for (const status of [200, 206, 304]) {
        expect(yield* run(status)).toEqual([]);
      }
    }),
  );

  // The unit tests above cover the wrapper; nothing in them notices if a route
  // stops using it. This asserts each byte-serving route is actually wrapped,
  // which is the seam the whole change lives on.
  it("wraps every byte-serving route, and leaves the static route alone", () => {
    const source = NodeFS.readFileSync(new URL("./http.ts", import.meta.url), "utf8");
    for (const [layer, prefix] of [
      ["export const layerAssetRoute", "ASSET_ROUTE_PREFIX"],
      ["export const viewerRouteLayer", "VIEWER_ROUTE_PREFIX"],
      ["export const viewerAssetRouteLayer", "VIEWER_ASSET_ROUTE_PREFIX"],
    ] as const) {
      const start = source.indexOf(layer);
      expect(start).toBeGreaterThan(-1);
      const body = source.slice(start, source.indexOf("export const", start + layer.length));
      expect(body).toContain(`logRouteRefusals(${prefix})`);
    }
    // The static route 404s constantly in normal operation — wrapping it would
    // turn ordinary traffic into a warning stream.
    const staticStart = source.indexOf("export const layerStaticAndDevRoute");
    expect(staticStart).toBeGreaterThan(-1);
    expect(source.slice(staticStart)).not.toContain("logRouteRefusals");
  });
});
