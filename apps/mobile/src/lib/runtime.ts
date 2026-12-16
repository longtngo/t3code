import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Socket from "effect/socket/Socket";

import { layerRemoteHttpClient } from "@t3tools/client-runtime/rpc";

import * as Dpop from "../features/cloud/dpop";
import * as ManagedRelayLayer from "../features/cloud/managedRelayLayer";
import { resolveCloudPublicConfig } from "../features/cloud/publicConfig";
import * as Tracing from "../features/observability/tracing";
import * as NativeWebSocket from "../native/nativeWebSocket";
import * as Persistence from "../persistence/layer";
import { disposeOnFoundationReplace, type FoundationHotModule } from "./foundation-fast-refresh";
import { isProtectedDataAvailableSync, whenProtectedDataAvailable } from "./protectedData";

declare const module: { readonly hot?: FoundationHotModule } | undefined;

function configuredRelayUrl(): string {
  return resolveCloudPublicConfig().relay.url ?? "http://relay.invalid";
}

const layerHttpClient = layerRemoteHttpClient(fetch);

// Force ArrayBuffer binary frames. The effect Socket layer async-decodes Blob
// frames via `event.data.arrayBuffer()`, which can reorder frames under load and
// permanently desync the msgpack codec. ArrayBuffer frames arrive synchronously
// in wire order, so no async decode is needed.
const layerWebSocketConstructor = Layer.succeed(Socket.WebSocketConstructor, (url, options) => {
  // Same guard as effect's `layerWebSocketConstructorGlobal`: the global constructor takes
  // protocols only, never client options.
  if (options !== undefined && typeof options !== "string" && !Array.isArray(options)) {
    throw new TypeError(
      "WebSocket client options are not supported by the global WebSocket constructor",
    );
  }
  const ws = new globalThis.WebSocket(url, options);
  ws.binaryType = "arraybuffer";
  return ws;
});

// The iOS native socket (T3WebSocket) delivers bytes synchronously, so it needs no override.
// Android, and an iOS dev client without the module, get effect's global constructor here,
// which is the one that needs the arraybuffer override above.
const layerSocket =
  NativeWebSocket.layer === Socket.layerWebSocketConstructorGlobal
    ? layerWebSocketConstructor
    : NativeWebSocket.layer;

type RuntimeLayerSource =
  | ReturnType<typeof ManagedRelayLayer.layer>
  | typeof layerSocket
  | typeof Dpop.layer
  | typeof layerHttpClient
  | typeof Persistence.layer
  | typeof Tracing.layer;

const layerRuntime = Layer.merge(ManagedRelayLayer.layer(configuredRelayUrl()), layerSocket).pipe(
  Layer.provideMerge(Dpop.layer),
  Layer.provideMerge(layerHttpClient),
  Layer.provideMerge(Tracing.layer.pipe(Layer.provide(layerHttpClient))),
  Layer.provideMerge(Persistence.layer),
  // These layers read the keychain and the database while they build, and a
  // failed build is kept for the life of the process.
  Layer.provide(
    Layer.effectDiscard(
      Effect.suspend(() =>
        isProtectedDataAvailableSync() ? Effect.void : Effect.promise(whenProtectedDataAvailable),
      ),
    ),
  ),
);

export const runtime: ManagedRuntime.ManagedRuntime<
  Layer.Success<RuntimeLayerSource>,
  Layer.Error<RuntimeLayerSource>
> = ManagedRuntime.make(layerRuntime);

export const layer: Layer.Layer<
  Layer.Success<RuntimeLayerSource>,
  Layer.Error<RuntimeLayerSource>
> = Layer.effectContext(runtime.contextEffect);

disposeOnFoundationReplace(typeof module === "undefined" ? undefined : module.hot, () =>
  runtime.dispose(),
);
