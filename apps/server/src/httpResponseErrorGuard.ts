// These guards run on the raw Node HTTP server before Effect handles requests.
// oxlint-disable effecttsgo/node-builtin-import
import type * as NodeHttp from "node:http";
import type * as NodeStream from "node:stream";
import type { DatabaseMigrationProgress, ServerStartupStatus } from "@t3tools/contracts";

/**
 * Statuses and methods that carry no body, so a zero-length write against a
 * declared `Content-Length` is correct rather than truncated.
 */
const BODILESS_STATUSES = new Set([204, 304]);

/**
 * Destroy the connection when a body ends short of its declared length (a file shrank mid-stream):
 * keep-alive would write the NEXT response into what the client still counts as this body. Not
 * fixed by re-stat (the race spans the whole stream) or by buffering (8 MB heap per response).
 */
function guardShortResponseBody(
  request: NodeHttp.IncomingMessage,
  response: NodeHttp.ServerResponse,
  onError?: (error: unknown) => void,
): void {
  if (request.method === "HEAD") return;
  let written = 0;
  // Headers passed to `writeHead(status, headers)` never reach the header map,
  // so `getHeader("content-length")` is undefined for them — a guard that only
  // consulted `getHeader` was measurably inert. Both paths are captured.
  let declaredViaWriteHead: number | undefined;
  const writeHead = response.writeHead.bind(response);
  response.writeHead = ((...args: Parameters<typeof writeHead>) => {
    for (const argument of args) {
      if (typeof argument !== "object" || argument === null || Array.isArray(argument)) continue;
      for (const [name, value] of Object.entries(argument as Record<string, unknown>)) {
        if (name.toLowerCase() === "content-length") declaredViaWriteHead = Number(value);
      }
    }
    return writeHead(...args);
  }) as typeof response.writeHead;
  const countChunk = (chunk: unknown, encoding: unknown): void => {
    if (typeof chunk === "string") {
      written +=
        typeof encoding === "string"
          ? Buffer.byteLength(chunk, encoding as BufferEncoding)
          : Buffer.byteLength(chunk);
    } else if (chunk instanceof Uint8Array) {
      written += chunk.byteLength;
    }
  };
  const write = response.write.bind(response) as (...args: unknown[]) => boolean;
  response.write = ((...args: unknown[]) => {
    countChunk(args[0], args[1]);
    return write(...args);
  }) as typeof response.write;
  const end = response.end.bind(response) as (...args: unknown[]) => unknown;
  response.end = ((...args: unknown[]) => {
    // A callback in the first slot means "no body chunk", so it must not be
    // counted as one.
    if (typeof args[0] !== "function") countChunk(args[0], args[1]);
    end(...args);
    return response;
  }) as typeof response.end;

  response.on("finish", () => {
    if (BODILESS_STATUSES.has(response.statusCode)) return;
    const declared = declaredViaWriteHead ?? Number(response.getHeader("content-length"));
    // No declared length means a chunked body, whose framing already says where
    // it ends. Only an under-delivery desyncs the connection; over-delivery is
    // rejected by Node itself.
    if (!Number.isFinite(declared) || written >= declared) return;
    onError?.(
      new Error(
        `HTTP response body ended ${declared - written} bytes short of its declared Content-Length; destroying the connection to avoid a keep-alive desync.`,
      ),
    );
    response.socket?.destroy();
  });
}

export function guardHttpResponseWriteErrors<T extends NodeHttp.Server>(
  server: T,
  onError?: (error: unknown) => void,
): T {
  server.on("request", (request, response) => {
    response.on("error", (error) => {
      onError?.(error);
    });
    guardShortResponseBody(request, response, onError);
  });
  server.on("upgrade", (_request, socket) => {
    socket.on("error", (error) => {
      onError?.(error);
    });
  });
  return server;
}

// cloudflared and Tailscale serve keep an idle connection to this server for 90
// seconds. Node's 5 second default closes it first, so they can send a request
// into a closed connection, and a slow client reconnects in the middle of a connect.
const HTTP_KEEP_ALIVE_TIMEOUT_MS = 95_000;

export function keepIdleConnections<T extends NodeHttp.Server>(server: T): T {
  server.keepAliveTimeout = HTTP_KEEP_ALIVE_TIMEOUT_MS;
  // `close` drops only the connections idle at that moment. One that finishes
  // its responses later would hold shutdown for the whole keep-alive time.
  // `closeIdleConnections` cannot do this: it destroys a socket whose next
  // pipelined response is ended but still has output to send.
  const responsesInFlight = new WeakMap<object, number>();
  server.on("request", (request, response) => {
    const socket = request.socket;
    responsesInFlight.set(socket, (responsesInFlight.get(socket) ?? 0) + 1);
    response.once("close", () => {
      const left = (responsesInFlight.get(socket) ?? 1) - 1;
      responsesInFlight.set(socket, left);
      // Pipelined requests share the socket, so the last response ends it.
      if (left === 0 && !server.listening) socket.end();
    });
  });
  return server;
}

const UPLOAD_STALL_TIMEOUT_MS = 5 * 60_000;
const longUploadSockets = new WeakSet<object>();

/**
 * Node ends a request whose body is not complete within `requestTimeout`, which a large upload
 * on a slow link exceeds. Node reports that as a `clientError` and closes the socket only when
 * nothing takes the event, so taking it for a socket `allowLongUpload` marked keeps that upload
 * open and leaves the limit on every other request.
 */
export function exemptLongUploadsFromRequestTimeout<T extends NodeHttp.Server>(server: T): T {
  const emit = server.emit.bind(server);
  server.emit = (event: string, ...args: unknown[]) => {
    const [error, socket] = args;
    return event === "clientError" &&
      error instanceof Error &&
      "code" in error &&
      error.code === "ERR_HTTP_REQUEST_TIMEOUT" &&
      typeof socket === "object" &&
      socket !== null &&
      longUploadSockets.has(socket)
      ? true
      : emit(event, ...args);
  };
  return server;
}

/** Call once an upload is accepted. A socket that goes quiet is closed instead. */
export function allowLongUpload(request: {
  readonly socket: NodeStream.Duplex;
  setTimeout(msecs: number): unknown;
  once(event: "close", listener: () => void): unknown;
}): void {
  const { socket } = request;
  longUploadSockets.add(socket);
  request.setTimeout(UPLOAD_STALL_TIMEOUT_MS);
  // A kept-alive socket carries other requests next, which keep the usual limit.
  request.once("close", () => longUploadSockets.delete(socket));
}

const LONG_MIGRATION_HINT =
  "This step can take a while with a lot of chat history. T3 Code opens when it's done.";

// The hint always takes its space, so a long step does not shift the centered page.
function startupPage(migration: DatabaseMigrationProgress | null): string {
  const content = migration
    ? `<h1>Finishing update</h1><div class="track"><div style="width:${((migration.current - 1) / migration.total) * 100}%"></div></div><p>Step ${migration.current} of ${migration.total}</p><p class="hint${migration.long ? "" : " off"}">${LONG_MIGRATION_HINT}</p>`
    : "<h1>Starting T3 Code…</h1><p>The app opens when startup finishes.</p>";
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="1"><title>Starting T3 Code</title><style>:root{color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-content:center;text-align:center;font:15px system-ui}main{width:min(300px,80vw);display:grid;gap:10px;justify-items:center}h1{margin:0;font-size:17px;font-weight:500}p{margin:0;opacity:.6;font-variant-numeric:tabular-nums}.hint{font-size:13px;line-height:1.4}.off{visibility:hidden}.track{width:100%;height:4px;border-radius:999px;overflow:hidden;background:color-mix(in srgb,currentColor 12%,transparent)}.track>div{height:100%;background:currentColor}</style></head><body><main>${content}</main></body></html>`;
}

/**
 * NodeHttpServer listens before serve() attaches its handlers, so requests in
 * between would hang. Its own pre-listen fallback stays silent while any other
 * request listener exists, so only a listener added after listening takes over.
 */
export function rejectRequestsUntilServing<T extends NodeHttp.Server>(
  server: T,
  migrationProgress: () => DatabaseMigrationProgress | null = () => null,
): T {
  const rejectRequest = (request: NodeHttp.IncomingMessage, response: NodeHttp.ServerResponse) => {
    const migration = migrationProgress();
    const html = request.headers.accept?.includes("text/html") === true;
    const status: ServerStartupStatus = { status: "starting", migration };
    const body = html ? startupPage(migration) : JSON.stringify(status);
    response
      .writeHead(503, {
        "retry-after": "1",
        connection: "close",
        "cache-control": "no-store",
        "content-type": html ? "text/html; charset=utf-8" : "application/json; charset=utf-8",
        "content-security-policy":
          "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
        "x-content-type-options": "nosniff",
      })
      .end(body);
  };
  const rejectUpgrade = (_request: NodeHttp.IncomingMessage, socket: NodeStream.Duplex) => {
    socket.end(
      "HTTP/1.1 503 Service Unavailable\r\nRetry-After: 1\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
    );
  };
  server.on("request", rejectRequest);
  server.on("upgrade", rejectUpgrade);
  // Node emits newListener before adding the handler, making the handoff synchronous.
  server.on("newListener", function onNewListener(event) {
    if (!server.listening) return;
    if (event === "request") server.off("request", rejectRequest);
    if (event === "upgrade") server.off("upgrade", rejectUpgrade);
    if (
      !server.listeners("request").includes(rejectRequest) &&
      !server.listeners("upgrade").includes(rejectUpgrade)
    ) {
      server.off("newListener", onNewListener);
    }
  });
  return server;
}
