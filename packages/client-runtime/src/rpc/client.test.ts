import {
  EnvironmentId,
  type RelayClientInstallProgressEvent,
  type ServerConfig,
  type ServerLifecycleStreamEvent,
  WS_METHODS,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import { RpcClientError } from "effect/rpc";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import * as RpcSession from "../rpc/session.ts";
import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import {
  refreshVcsBranch,
  runStream,
  subscribe,
  subscribeDynamicWithSession,
  subscriptionRetryDelay,
} from "./client.ts";

const TARGET = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("environment-1"),
  label: "Test environment",
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
});

const INSTALL_CHECKING: RelayClientInstallProgressEvent = {
  type: "progress",
  stage: "checking",
};
const INSTALL_DOWNLOADING: RelayClientInstallProgressEvent = {
  type: "progress",
  stage: "downloading",
};

const decodeNumber = Schema.decodeUnknownEffect(Schema.Number);

function session(client: WsRpcProtocolClient): RpcSession.RpcSession {
  return {
    client,
    initialConfig: Effect.never,
    subscribeServerConfig: (input = {}) => client.subscribeServerConfig(input),
    ready: Effect.void,
    probe: Effect.void,
    inboundFrames: Effect.succeed(0),
    awaitingReply: Effect.succeed(false),
    closed: Effect.never,
  };
}

const makeHarness = Effect.fn("TestEnvironmentRpc.makeHarness")(function* () {
  const state = yield* SubscriptionRef.make<SupervisorConnectionState>(AVAILABLE_CONNECTION_STATE);
  const activeSession = yield* SubscriptionRef.make<Option.Option<RpcSession.RpcSession>>(
    Option.none(),
  );
  const prepared = yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(Option.none());
  const retryCount = yield* Ref.make(0);
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: TARGET,
    state,
    session: activeSession,
    prepared,
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Ref.update(retryCount, (count) => count + 1),
  } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
  return {
    activeSession,
    retryCount,
    supervisor,
  };
});

describe("environment RPC", () => {
  it.effect("binds finite streaming commands to one active session", () =>
    Effect.gen(function* () {
      const firstEvents = yield* Queue.unbounded<RelayClientInstallProgressEvent>();
      const secondEvents = yield* Queue.unbounded<RelayClientInstallProgressEvent>();
      const firstClient = {
        [WS_METHODS.cloudInstallRelayClient]: () => Stream.fromQueue(firstEvents),
      } as unknown as WsRpcProtocolClient;
      const secondClient = {
        [WS_METHODS.cloudInstallRelayClient]: () => Stream.fromQueue(secondEvents),
      } as unknown as WsRpcProtocolClient;
      const { activeSession, supervisor } = yield* makeHarness();

      yield* SubscriptionRef.set(activeSession, Option.some(session(firstClient)));
      const resultFiber = yield* runStream(WS_METHODS.cloudInstallRelayClient, {}).pipe(
        Stream.take(2),
        Stream.runCollect,
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.forkChild,
      );
      yield* Effect.yieldNow;

      yield* Queue.offer(firstEvents, INSTALL_CHECKING);
      yield* SubscriptionRef.set(activeSession, Option.some(session(secondClient)));
      yield* Queue.offer(secondEvents, INSTALL_DOWNLOADING);
      yield* Queue.offer(firstEvents, INSTALL_DOWNLOADING);

      expect(yield* Fiber.join(resultFiber)).toEqual([INSTALL_CHECKING, INSTALL_DOWNLOADING]);
    }),
  );

  it.effect("switches durable subscriptions when the supervisor replaces the session", () =>
    Effect.gen(function* () {
      const subscriptions: string[] = [];
      const subscriptionChanges = yield* Queue.make<void>();
      const firstClient = {
        [WS_METHODS.subscribeTerminalMetadata]: () => {
          subscriptions.push("first");
          Queue.offerUnsafe(subscriptionChanges, undefined);
          return Stream.never;
        },
      } as unknown as WsRpcProtocolClient;
      const secondClient = {
        [WS_METHODS.subscribeTerminalMetadata]: () => {
          subscriptions.push("second");
          Queue.offerUnsafe(subscriptionChanges, undefined);
          return Stream.never;
        },
      } as unknown as WsRpcProtocolClient;
      const { activeSession, retryCount, supervisor } = yield* makeHarness();
      const awaitSubscriptions = Effect.fn("TestEnvironmentRpc.awaitSubscriptions")(function* (
        count: number,
      ) {
        for (;;) {
          if (subscriptions.length >= count) {
            return;
          }
          yield* Queue.take(subscriptionChanges);
        }
      });

      const subscriptionFiber = yield* subscribe(WS_METHODS.subscribeTerminalMetadata, {}).pipe(
        Stream.runDrain,
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.forkChild,
      );
      yield* SubscriptionRef.set(activeSession, Option.some(session(firstClient)));
      yield* awaitSubscriptions(1);
      yield* SubscriptionRef.set(activeSession, Option.some(session(secondClient)));
      yield* awaitSubscriptions(2);
      yield* Fiber.interrupt(subscriptionFiber);

      expect(subscriptions).toEqual(["first", "second"]);
      expect(yield* Ref.get(retryCount)).toBe(0);
    }),
  );

  it.effect("keeps the producer session on an old value buffered across a session switch", () =>
    Effect.gen(function* () {
      const firstSubscribed = yield* Deferred.make<void>();
      const secondSubscribed = yield* Deferred.make<void>();
      const firstValueBlocked = yield* Deferred.make<void>();
      const releaseFirstValue = yield* Deferred.make<void>();
      const firstValue = { source: "first", index: 1 } as unknown as ServerLifecycleStreamEvent;
      const bufferedFirstValue = {
        source: "first",
        index: 2,
      } as unknown as ServerLifecycleStreamEvent;
      const secondValue = { source: "second", index: 1 } as unknown as ServerLifecycleStreamEvent;
      const firstClient = {
        [WS_METHODS.subscribeServerLifecycle]: () =>
          Stream.fromEffect(Deferred.succeed(firstSubscribed, undefined)).pipe(
            Stream.drain,
            Stream.concat(Stream.fromIterable([firstValue, bufferedFirstValue])),
            Stream.concat(Stream.never),
          ),
      } as unknown as WsRpcProtocolClient;
      const secondClient = {
        [WS_METHODS.subscribeServerLifecycle]: () =>
          Stream.fromEffect(Deferred.succeed(secondSubscribed, undefined)).pipe(
            Stream.drain,
            Stream.concat(Stream.make(secondValue)),
            Stream.concat(Stream.never),
          ),
      } as unknown as WsRpcProtocolClient;
      const firstSession = session(firstClient);
      const secondSession = session(secondClient);
      const { activeSession, supervisor } = yield* makeHarness();

      const resultFiber = yield* subscribeDynamicWithSession(
        WS_METHODS.subscribeServerLifecycle,
        () => Effect.succeed({}),
      ).pipe(
        Stream.mapEffect(([producerSession, value]) =>
          value === firstValue
            ? Deferred.succeed(firstValueBlocked, undefined).pipe(
                Effect.andThen(Deferred.await(releaseFirstValue)),
                Effect.as([producerSession, value] as const),
              )
            : Effect.succeed([producerSession, value] as const),
        ),
        Stream.take(3),
        Stream.runCollect,
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.forkChild,
      );

      yield* SubscriptionRef.set(activeSession, Option.some(firstSession));
      yield* Deferred.await(firstSubscribed);
      yield* Deferred.await(firstValueBlocked);
      yield* SubscriptionRef.set(activeSession, Option.some(secondSession));
      yield* Deferred.await(secondSubscribed);
      yield* Deferred.succeed(releaseFirstValue, undefined);

      const result = yield* Fiber.join(resultFiber);
      expect(result).toEqual([
        [firstSession, firstValue],
        [firstSession, bufferedFirstValue],
        [secondSession, secondValue],
      ]);
    }),
  );

  it.effect("keeps durable subscriptions alive across a transport failure and new session", () =>
    Effect.gen(function* () {
      const subscriptions: string[] = [];
      const subscriptionChanges = yield* Queue.make<void>();
      const firstClient = {
        [WS_METHODS.subscribeTerminalMetadata]: () => {
          subscriptions.push("first");
          Queue.offerUnsafe(subscriptionChanges, undefined);
          return Stream.fail(
            new RpcClientError.RpcClientError({
              reason: new RpcClientError.RpcClientDefect({
                message: "socket closed",
                cause: new Error("socket closed"),
              }),
            }),
          );
        },
      } as unknown as WsRpcProtocolClient;
      const secondClient = {
        [WS_METHODS.subscribeTerminalMetadata]: () => {
          subscriptions.push("second");
          Queue.offerUnsafe(subscriptionChanges, undefined);
          return Stream.never;
        },
      } as unknown as WsRpcProtocolClient;
      const { activeSession, retryCount, supervisor } = yield* makeHarness();

      const subscriptionFiber = yield* subscribe(WS_METHODS.subscribeTerminalMetadata, {}).pipe(
        Stream.runDrain,
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.forkChild,
      );
      yield* SubscriptionRef.set(activeSession, Option.some(session(firstClient)));
      while (subscriptions.length < 1) {
        yield* Queue.take(subscriptionChanges);
      }
      yield* SubscriptionRef.set(activeSession, Option.none());
      yield* SubscriptionRef.set(activeSession, Option.some(session(secondClient)));

      while (subscriptions.length < 2) {
        yield* Queue.take(subscriptionChanges);
      }
      // The pending same-session retry must not resubscribe the replaced session.
      yield* TestClock.adjust("1 minute");
      yield* Fiber.interrupt(subscriptionFiber);

      expect(subscriptions).toEqual(["first", "second"]);
      expect(yield* Ref.get(retryCount)).toBe(0);
    }),
  );

  it.effect("keeps durable subscriptions alive when a failed opening route closes its client", () =>
    Effect.gen(function* () {
      const subscriptions: string[] = [];
      const subscriptionChanges = yield* Queue.make<void>();
      // Stands in for the opening route's RpcClient, whose scope fails open stream queues with
      // an interrupt when the route attempt fails.
      const openingStream = yield* Queue.unbounded<never, Cause.NoSuchElementError>();
      const openingClient = {
        [WS_METHODS.subscribeTerminalMetadata]: () => {
          subscriptions.push("opening");
          Queue.offerUnsafe(subscriptionChanges, undefined);
          return Stream.fromQueue(openingStream);
        },
      } as unknown as WsRpcProtocolClient;
      const fallbackClient = {
        [WS_METHODS.subscribeTerminalMetadata]: () => {
          subscriptions.push("fallback");
          Queue.offerUnsafe(subscriptionChanges, undefined);
          return Stream.never;
        },
      } as unknown as WsRpcProtocolClient;
      const { activeSession, supervisor } = yield* makeHarness();
      const openingSession = yield* SubscriptionRef.make<Option.Option<RpcSession.RpcSession>>(
        Option.none(),
      );

      const subscriptionFiber = yield* subscribe(
        WS_METHODS.subscribeTerminalMetadata,
        {},
        { includeOpeningSession: true },
      ).pipe(
        Stream.runDrain,
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, {
          ...supervisor,
          openingSession,
        }),
        Effect.forkChild,
      );
      yield* SubscriptionRef.set(openingSession, Option.some(session(openingClient)));
      while (subscriptions.length < 1) {
        yield* Queue.take(subscriptionChanges);
      }
      // The route scope closes before the supervisor clears the opening session.
      yield* Queue.failCause(openingStream, Cause.interrupt(1));
      yield* Effect.yieldNow;
      yield* SubscriptionRef.set(openingSession, Option.none());
      yield* SubscriptionRef.set(activeSession, Option.some(session(fallbackClient)));
      yield* Effect.yieldNow;

      expect(
        subscriptionFiber.pollUnsafe(),
        "durable subscription ended when the failed opening route's client closed",
      ).toBeUndefined();
      expect(subscriptions).toEqual(["opening", "fallback"]);
      yield* Fiber.interrupt(subscriptionFiber);
    }),
  );

  // The session stays healthy (`closed` never resolves), as when one stream chunk fails to decode,
  // so the supervisor will not replace it and only resubscribing restores delivery.
  const resumesOnTheSameSession = Effect.fn("TestEnvironmentRpc.resumesOnTheSameSession")(
    function* (streamFailure: Stream.Stream<never, unknown>) {
      const resumedValue = { source: "resumed" } as unknown as ServerLifecycleStreamEvent;
      const firstSubscribed = yield* Deferred.make<void>();
      let subscriptions = 0;
      const client = {
        [WS_METHODS.subscribeServerLifecycle]: () => {
          subscriptions += 1;
          return subscriptions === 1
            ? Stream.fromEffect(Deferred.succeed(firstSubscribed, undefined)).pipe(
                Stream.drain,
                Stream.concat(streamFailure),
              )
            : Stream.make(resumedValue).pipe(Stream.concat(Stream.never));
        },
      } as unknown as WsRpcProtocolClient;
      const { activeSession, retryCount, supervisor } = yield* makeHarness();

      yield* SubscriptionRef.set(activeSession, Option.some(session(client)));
      const resultFiber = yield* subscribe(WS_METHODS.subscribeServerLifecycle, {}).pipe(
        Stream.runHead,
        Effect.timeoutOption("2 seconds"),
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.forkChild,
      );
      yield* Deferred.await(firstSubscribed);
      yield* TestClock.adjust("2 seconds");

      expect(
        yield* Fiber.join(resultFiber),
        "durable subscription stopped delivering after its stream ended on a healthy session",
      ).toEqual(Option.some(Option.some(resumedValue)));
      expect(subscriptions).toBe(2);
      expect(yield* Ref.get(retryCount)).toBe(0);
    },
  );

  it.effect("resubscribes on the same session after a transport failure", () =>
    resumesOnTheSameSession(
      Stream.fail(
        new RpcClientError.RpcClientError({
          reason: new RpcClientError.RpcClientDefect({
            message: "stream failed",
            cause: new Error("stream failed"),
          }),
        }),
      ),
    ),
  );

  it.effect("resubscribes on the same session after a stream chunk fails to decode", () =>
    // Mirrors RpcClient, which decodes each chunk with `Effect.orDie`.
    resumesOnTheSameSession(
      Stream.fromEffect(decodeNumber("not a number").pipe(Effect.orDie)).pipe(Stream.drain),
    ),
  );

  it.effect(
    "backs off a same-session stream that keeps failing to decode after its first value",
    () =>
      Effect.gen(function* () {
        // Like the shell stream: a valid value (metadata) arrives, then a chunk fails to decode.
        const value = { source: "metadata" } as unknown as ServerLifecycleStreamEvent;
        const decodeDefect = decodeNumber("not a number").pipe(Effect.orDie);
        const subscriptions = yield* Queue.unbounded<{
          readonly session: "first" | "second";
          readonly at: number;
        }>();
        let secondSubscriptions = 0;
        const failingClient = (name: "first" | "second") =>
          ({
            [WS_METHODS.subscribeServerLifecycle]: () =>
              Stream.unwrap(
                Effect.gen(function* () {
                  yield* Queue.offer(subscriptions, {
                    session: name,
                    at: yield* Clock.currentTimeMillis,
                  });
                  if (name === "second" && ++secondSubscriptions > 2) return Stream.never;
                  return Stream.make(value).pipe(
                    Stream.concat(Stream.fromEffect(decodeDefect).pipe(Stream.drain)),
                  );
                }),
              ),
          }) as unknown as WsRpcProtocolClient;
        const { activeSession, retryCount, supervisor } = yield* makeHarness();

        yield* SubscriptionRef.set(activeSession, Option.some(session(failingClient("first"))));
        const subscriptionFiber = yield* subscribe(
          WS_METHODS.subscribeServerLifecycle,
          {},
          {
            onExpectedFailure: () => Effect.void,
            retryExpectedFailureAfter: "250 millis",
          },
        ).pipe(
          Stream.runDrain,
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
          Effect.forkChild,
        );

        const expectedFirstSessionDelays = [250, 500, 1_000, 2_000, 4_000, 8_000, 16_000, 30_000];
        const firstSessionDelays: number[] = [];
        let previous = yield* Queue.take(subscriptions);
        for (const delay of expectedFirstSessionDelays) {
          yield* TestClock.adjust(delay);
          const next = yield* Queue.take(subscriptions);
          firstSessionDelays.push(next.at - previous.at);
          previous = next;
        }

        // A replacement session starts a fresh backoff.
        yield* SubscriptionRef.set(activeSession, Option.some(session(failingClient("second"))));
        const replaced = yield* Queue.take(subscriptions);
        yield* TestClock.adjust(250);
        const retried = yield* Queue.take(subscriptions);
        yield* Fiber.interrupt(subscriptionFiber);

        expect(
          firstSessionDelays,
          "same-session decode retries reset to the base delay after every first value",
        ).toEqual(expectedFirstSessionDelays);
        expect([replaced.session, retried.session]).toEqual(["second", "second"]);
        expect(retried.at - replaced.at).toBe(250);
        expect(yield* Ref.get(retryCount)).toBe(0);
      }),
  );

  it.effect("surfaces domain subscription failures without reconnecting", () =>
    Effect.gen(function* () {
      const domainError = new Error("terminal subscription rejected");
      const client = {
        [WS_METHODS.subscribeTerminalMetadata]: () => Stream.fail(domainError),
      } as unknown as WsRpcProtocolClient;
      const { activeSession, retryCount, supervisor } = yield* makeHarness();

      yield* SubscriptionRef.set(activeSession, Option.some(session(client)));
      const error = yield* subscribe(WS_METHODS.subscribeTerminalMetadata, {}).pipe(
        Stream.runDrain,
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.flip,
      );

      expect(error).toBe(domainError);
      expect(yield* Ref.get(retryCount)).toBe(0);
    }),
  );

  it.effect("keeps handled domain failures dormant until a replacement session arrives", () =>
    Effect.gen(function* () {
      const domainError = new Error("terminal subscription rejected");
      const subscriptions: string[] = [];
      const subscriptionChanges = yield* Queue.make<void>();
      const observedFailures: Error[] = [];
      const failureObserved = yield* Deferred.make<void>();
      const firstClient = {
        [WS_METHODS.subscribeTerminalMetadata]: () => {
          subscriptions.push("first");
          Queue.offerUnsafe(subscriptionChanges, undefined);
          return Stream.fail(domainError);
        },
      } as unknown as WsRpcProtocolClient;
      const secondClient = {
        [WS_METHODS.subscribeTerminalMetadata]: () => {
          subscriptions.push("second");
          Queue.offerUnsafe(subscriptionChanges, undefined);
          return Stream.never;
        },
      } as unknown as WsRpcProtocolClient;
      const { activeSession, retryCount, supervisor } = yield* makeHarness();

      yield* SubscriptionRef.set(activeSession, Option.some(session(firstClient)));
      const subscriptionFiber = yield* subscribe(
        WS_METHODS.subscribeTerminalMetadata,
        {},
        {
          onExpectedFailure: (cause) =>
            Effect.sync(() => {
              observedFailures.push(Cause.squash(cause) as Error);
              Deferred.doneUnsafe(failureObserved, Effect.void);
            }),
        },
      ).pipe(
        Stream.runDrain,
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.forkChild,
      );
      yield* Deferred.await(failureObserved);

      expect(subscriptions).toEqual(["first"]);
      expect(observedFailures).toEqual([domainError]);

      yield* SubscriptionRef.set(activeSession, Option.some(session(secondClient)));
      while (subscriptions.length < 2) {
        yield* Queue.take(subscriptionChanges);
      }
      yield* Fiber.interrupt(subscriptionFiber);

      expect(subscriptions).toEqual(["first", "second"]);
      expect(yield* Ref.get(retryCount)).toBe(0);
    }),
  );

  it.effect.each(["input", "stream"] as const)(
    "reports %s subscription defects and resubscribes on the next session",
    (where) =>
      Effect.gen(function* () {
        const defect = new Error("subscription invariant failed");
        let expectedFailureCount = 0;
        let inputs = 0;
        let streams = 0;
        const observedDefects: unknown[] = [];
        const defectObserved = yield* Deferred.make<void>();
        const resubscribed = yield* Deferred.make<void>();
        const firstClient = {
          [WS_METHODS.subscribeTerminalMetadata]: () => {
            streams += 1;
            return where === "stream" ? Stream.die(defect) : Stream.never;
          },
        } as unknown as WsRpcProtocolClient;
        const secondClient = {
          [WS_METHODS.subscribeTerminalMetadata]: () => {
            Deferred.doneUnsafe(resubscribed, Effect.void);
            return Stream.never;
          },
        } as unknown as WsRpcProtocolClient;
        const { activeSession, supervisor } = yield* makeHarness();

        yield* SubscriptionRef.set(activeSession, Option.some(session(firstClient)));
        const subscriptionFiber = yield* subscribeDynamicWithSession(
          WS_METHODS.subscribeTerminalMetadata,
          () =>
            Effect.suspend(() => {
              inputs += 1;
              return where === "input" && inputs === 1 ? Effect.die(defect) : Effect.succeed({});
            }),
          {
            onDefect: (cause) =>
              Effect.sync(() => {
                observedDefects.push(Cause.squash(cause));
                Deferred.doneUnsafe(defectObserved, Effect.void);
              }),
            onExpectedFailure: () =>
              Effect.sync(() => {
                expectedFailureCount += 1;
              }),
            retryExpectedFailureAfter: "250 millis",
          },
        ).pipe(
          Stream.runDrain,
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
          Effect.forkChild,
        );
        yield* Deferred.await(defectObserved);

        expect(inputs).toBe(1);
        expect(streams).toBe(where === "input" ? 0 : 1);
        expect(expectedFailureCount).toBe(0);
        expect(observedDefects).toEqual([defect]);

        // Let the defect settle before the next session arrives, as it does on a real device.
        yield* TestClock.adjust("1 second");
        expect(subscriptionFiber.pollUnsafe()).toBeUndefined();
        yield* SubscriptionRef.set(activeSession, Option.some(session(secondClient)));
        yield* Deferred.await(resubscribed);
        yield* Fiber.interrupt(subscriptionFiber);

        expect(inputs).toBe(2);
      }),
  );

  it.effect("stops retrying a subscription the server permanently refuses", () =>
    Effect.gen(function* () {
      // A thread the server has never heard of, or an archived one, fails the
      // snapshot every time. This used to resubscribe every 250ms forever,
      // re-issuing the HTTP snapshot fetch on each attempt: measured at 3.35
      // requests a second, indefinitely, against one dead thread id.
      const domainError = new Error("Thread abc was not found");
      const subscriptionCount = yield* Ref.make(0);
      const client = {
        [WS_METHODS.subscribeTerminalMetadata]: () =>
          Stream.unwrap(
            Ref.update(subscriptionCount, (count) => count + 1).pipe(
              Effect.as(Stream.fail(domainError)),
            ),
          ),
      } as unknown as WsRpcProtocolClient;
      const { activeSession, supervisor } = yield* makeHarness();

      yield* SubscriptionRef.set(activeSession, Option.some(session(client)));
      const subscriptionFiber = yield* subscribe(
        WS_METHODS.subscribeTerminalMetadata,
        {},
        { onExpectedFailure: () => Effect.void, retryExpectedFailureAfter: "250 millis" },
      ).pipe(
        Stream.runDrain,
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.forkChild,
      );

      // An hour of simulated time, far past the backoff budget. Under the old
      // fixed 250ms retry this would be ~14,400 subscriptions.
      for (let tick = 0; tick < 60; tick += 1) {
        yield* TestClock.adjust("60 seconds");
        for (let pump = 0; pump < 40; pump += 1) {
          yield* Effect.yieldNow;
        }
      }
      yield* Fiber.interrupt(subscriptionFiber);

      // One initial attempt plus the retry limit.
      expect(yield* Ref.get(subscriptionCount)).toBe(13);
    }),
  );

  it.effect("gives a subscription its retry budget back once it produces a value", () =>
    Effect.gen(function* () {
      // Otherwise a subscription that flaps occasionally over a long session
      // would eventually exhaust a cap meant for permanent refusals.
      const subscriptionCount = yield* Ref.make(0);
      const client = {
        [WS_METHODS.subscribeTerminalMetadata]: () =>
          Stream.unwrap(
            Ref.getAndUpdate(subscriptionCount, (count) => count + 1).pipe(
              Effect.map((count) =>
                count % 2 === 0
                  ? Stream.fail(new Error("transient"))
                  : Stream.make({ ok: true }).pipe(Stream.concat(Stream.fail(new Error("again")))),
              ),
            ),
          ),
      } as unknown as WsRpcProtocolClient;
      const { activeSession, supervisor } = yield* makeHarness();

      yield* SubscriptionRef.set(activeSession, Option.some(session(client)));
      const subscriptionFiber = yield* subscribe(
        WS_METHODS.subscribeTerminalMetadata,
        {},
        { onExpectedFailure: () => Effect.void, retryExpectedFailureAfter: "250 millis" },
      ).pipe(
        Stream.runDrain,
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.forkChild,
      );

      // 30 s tells a reset backoff (~81 attempts) from one that never resets (7); one counter
      // drives both the delay and the give-up limit, so the reset re-arms both. Longer runs
      // made this CPU-bound loop overrun the test timeout on a busy host.
      for (let tick = 0; tick < 3; tick += 1) {
        yield* TestClock.adjust("10 seconds");
        for (let pump = 0; pump < 40; pump += 1) {
          yield* Effect.yieldNow;
        }
      }
      yield* Fiber.interrupt(subscriptionFiber);

      // Every other attempt emits, so the budget never runs out and the
      // subscription keeps recovering well past the cap a dead one gets.
      expect(yield* Ref.get(subscriptionCount)).toBeGreaterThan(13);
    }),
  );

  it.effect(
    "resubscribes after the server ENDS the stream normally when resubscribeOnCompletionAfter is set",
    () =>
      Effect.gen(function* () {
        // Models the server-side bounded-buffer overflow: the subscription stream
        // COMPLETES (no error). With the option set, the client must reconnect
        // (resync) rather than stall.
        const subscriptionCount = yield* Ref.make(0);
        const subscribed = yield* Queue.unbounded<number>();
        const client = {
          [WS_METHODS.subscribeTerminalMetadata]: () =>
            Stream.unwrap(
              Ref.updateAndGet(subscriptionCount, (count) => count + 1).pipe(
                Effect.tap((count) => Queue.offer(subscribed, count)),
                Effect.as(Stream.empty),
              ),
            ),
        } as unknown as WsRpcProtocolClient;
        const { activeSession, supervisor } = yield* makeHarness();

        yield* SubscriptionRef.set(activeSession, Option.some(session(client)));
        const subscriptionFiber = yield* subscribe(
          WS_METHODS.subscribeTerminalMetadata,
          {},
          { resubscribeOnCompletionAfter: "100 millis" },
        ).pipe(
          Stream.runDrain,
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
          Effect.forkChild,
        );

        // First subscription completed; the client is now waiting out the delay.
        expect(yield* Queue.take(subscribed)).toBe(1);

        yield* TestClock.adjust("100 millis");
        // The clean completion triggered a resubscribe (the resync path).
        expect(yield* Queue.take(subscribed)).toBe(2);

        // Client unsubscribe (scope close) is interruption, NOT a completion, so it
        // must not spawn further resubscriptions.
        yield* Fiber.interrupt(subscriptionFiber);
        yield* TestClock.adjust("500 millis");
        expect(yield* Ref.get(subscriptionCount)).toBe(2);
      }),
  );

  it.effect("backs off when the server keeps ending the stream immediately", () =>
    Effect.gen(function* () {
      // A client that cannot keep up re-overflows the server's live buffer on
      // every attempt, so every resubscribe ends the same way. At a flat delay
      // that is a hot loop re-issuing the snapshot fetch four times a second.
      const subscriptionCount = yield* Ref.make(0);
      const subscribed = yield* Queue.unbounded<number>();
      const client = {
        [WS_METHODS.subscribeTerminalMetadata]: () =>
          Stream.unwrap(
            Ref.updateAndGet(subscriptionCount, (count) => count + 1).pipe(
              Effect.tap((count) => Queue.offer(subscribed, count)),
              Effect.as(Stream.empty),
            ),
          ),
      } as unknown as WsRpcProtocolClient;
      const { activeSession, supervisor } = yield* makeHarness();

      yield* SubscriptionRef.set(activeSession, Option.some(session(client)));
      const subscriptionFiber = yield* subscribe(
        WS_METHODS.subscribeTerminalMetadata,
        {},
        { resubscribeOnCompletionAfter: "100 millis" },
      ).pipe(
        Stream.runDrain,
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.forkChild,
      );

      const settleAt = (count: number) =>
        Effect.gen(function* () {
          expect(yield* Queue.take(subscribed)).toBe(count);
        });

      yield* settleAt(1);
      // First resubscribe is still the caller's own delay: nothing changes for a
      // subscription that overflows once and recovers.
      yield* TestClock.adjust("100 millis");
      yield* settleAt(2);

      // Second one has doubled. The old flat delay would have fired here.
      yield* TestClock.adjust("100 millis");
      expect(yield* Ref.get(subscriptionCount)).toBe(2);
      yield* TestClock.adjust("100 millis");
      yield* settleAt(3);

      yield* Fiber.interrupt(subscriptionFiber);
    }),
  );

  it.effect("a subscription that lasts re-arms the resubscribe budget", () =>
    Effect.gen(function* () {
      // Backing off forever would punish a thread that overflows once an hour.
      // Surviving the healthy window is the evidence that clears the budget --
      // not an emitted value, which an overflowing stream also produces.
      const subscriptionCount = yield* Ref.make(0);
      const subscribed = yield* Queue.unbounded<number>();
      const client = {
        [WS_METHODS.subscribeTerminalMetadata]: () =>
          Stream.unwrap(
            Ref.updateAndGet(subscriptionCount, (count) => count + 1).pipe(
              Effect.tap((count) => Queue.offer(subscribed, count)),
              Effect.map((count) =>
                count === 3
                  ? Stream.fromEffect(Effect.sleep("10 seconds")).pipe(Stream.drain)
                  : Stream.empty,
              ),
            ),
          ),
      } as unknown as WsRpcProtocolClient;
      const { activeSession, supervisor } = yield* makeHarness();

      yield* SubscriptionRef.set(activeSession, Option.some(session(client)));
      const subscriptionFiber = yield* subscribe(
        WS_METHODS.subscribeTerminalMetadata,
        {},
        { resubscribeOnCompletionAfter: "100 millis" },
      ).pipe(
        Stream.runDrain,
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.forkChild,
      );

      const settleAt = (count: number) =>
        Effect.gen(function* () {
          expect(yield* Queue.take(subscribed)).toBe(count);
        });

      yield* settleAt(1);
      yield* TestClock.adjust("100 millis");
      yield* settleAt(2);
      // Budget is at one now, so this wait is 200ms.
      yield* TestClock.adjust("200 millis");
      yield* settleAt(3);

      // The third subscription lives the full healthy window before ending.
      yield* TestClock.adjust("10 seconds");
      // Back to the caller's own delay: 100ms is enough again.
      yield* TestClock.adjust("100 millis");
      yield* settleAt(4);

      yield* Fiber.interrupt(subscriptionFiber);
    }),
  );

  it.effect("does NOT resubscribe on a clean completion when the option is absent", () =>
    Effect.gen(function* () {
      const subscriptionCount = yield* Ref.make(0);
      const subscribed = yield* Queue.unbounded<number>();
      const client = {
        [WS_METHODS.subscribeTerminalMetadata]: () =>
          Stream.unwrap(
            Ref.updateAndGet(subscriptionCount, (count) => count + 1).pipe(
              Effect.tap((count) => Queue.offer(subscribed, count)),
              Effect.as(Stream.empty),
            ),
          ),
      } as unknown as WsRpcProtocolClient;
      const { activeSession, supervisor } = yield* makeHarness();

      yield* SubscriptionRef.set(activeSession, Option.some(session(client)));
      const subscriptionFiber = yield* subscribe(WS_METHODS.subscribeTerminalMetadata, {}).pipe(
        Stream.runDrain,
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.forkChild,
      );

      expect(yield* Queue.take(subscribed)).toBe(1);
      yield* TestClock.adjust("1 second");
      // Without the option, a clean completion is terminal — no resubscribe.
      expect(yield* Ref.get(subscriptionCount)).toBe(1);
      yield* Fiber.interrupt(subscriptionFiber);
    }),
  );
});

describe("subscriptionRetryDelay", () => {
  it("starts at the caller's delay and doubles", () => {
    expect(Duration.toMillis(subscriptionRetryDelay("250 millis", 0))).toBe(250);
    expect(Duration.toMillis(subscriptionRetryDelay("250 millis", 1))).toBe(500);
    expect(Duration.toMillis(subscriptionRetryDelay("250 millis", 4))).toBe(4_000);
  });

  it("caps, so a long-lived dead subscription settles at twice a minute", () => {
    expect(Duration.toMillis(subscriptionRetryDelay("250 millis", 7))).toBe(30_000);
    expect(Duration.toMillis(subscriptionRetryDelay("250 millis", 99))).toBe(30_000);
  });

  it("does not overflow into an unwaitable delay", () => {
    // 2 ** 1024 is Infinity, and a Duration of Infinity never fires.
    const delay = subscriptionRetryDelay("250 millis", 5_000);
    expect(Number.isFinite(Duration.toMillis(delay))).toBe(true);
    expect(Duration.toMillis(delay)).toBe(30_000);
  });
});

it.effect.each([true, false])(
  "refreshes branches using the connected server capability (%s)",
  (supported) =>
    Effect.gen(function* () {
      const { activeSession, supervisor } = yield* makeHarness();
      const inputs: unknown[] = [];
      const client = {
        [supported ? WS_METHODS.vcsRefreshBranch : WS_METHODS.vcsRefreshStatus]: (
          input: unknown,
        ) => {
          inputs.push(input);
          return Effect.void;
        },
      } as unknown as WsRpcProtocolClient;
      yield* SubscriptionRef.set(
        activeSession,
        Option.some({
          ...session(client),
          initialConfig: Effect.succeed({
            environment: { capabilities: supported ? { vcsBranchStatus: true } : {} },
          } as ServerConfig),
        }),
      );
      expect(
        yield* refreshVcsBranch({ cwd: "/repo" }).pipe(
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        ),
      ).toBeUndefined();
      expect(inputs).toEqual(supported ? [{ cwd: "/repo" }] : []);
    }),
);

it.effect("binds branch capability selection and execution to one session", () =>
  Effect.gen(function* () {
    const { activeSession, supervisor } = yield* makeHarness();
    const configRequested = yield* Deferred.make<void>();
    const config = yield* Deferred.make<ServerConfig>();
    const executed = yield* Deferred.make<void>();
    const original = {
      [WS_METHODS.vcsRefreshBranch]: () =>
        Deferred.succeed(executed, undefined).pipe(Effect.asVoid),
    } as unknown as WsRpcProtocolClient;
    const replacement = {
      [WS_METHODS.vcsRefreshStatus]: () => Effect.succeed({ refName: "replacement" }),
    } as unknown as WsRpcProtocolClient;
    yield* SubscriptionRef.set(
      activeSession,
      Option.some({
        ...session(original),
        initialConfig: Deferred.succeed(configRequested, undefined).pipe(
          Effect.andThen(Deferred.await(config)),
        ),
      }),
    );
    const refresh = yield* refreshVcsBranch({ cwd: "/repo" }).pipe(
      Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      Effect.forkChild,
    );
    yield* Deferred.await(configRequested);
    yield* SubscriptionRef.set(activeSession, Option.some(session(replacement)));
    yield* Deferred.succeed(config, {
      environment: { capabilities: { vcsBranchStatus: true } },
    } as ServerConfig);
    expect(yield* Fiber.join(refresh)).toBeUndefined();
    yield* Deferred.await(executed);
  }),
);

describe("completion resubscribe budget", () => {
  it.effect("a new session re-arms the completion resubscribe budget", () =>
    Effect.gen(function* () {
      const subscribed = yield* Queue.unbounded<string>();
      const endsImmediately = (name: string) =>
        ({
          [WS_METHODS.subscribeTerminalMetadata]: () =>
            Stream.unwrap(Queue.offer(subscribed, name).pipe(Effect.as(Stream.empty))),
        }) as unknown as WsRpcProtocolClient;
      const { activeSession, supervisor } = yield* makeHarness();
      yield* SubscriptionRef.set(activeSession, Option.some(session(endsImmediately("a"))));
      const fiber = yield* subscribe(
        WS_METHODS.subscribeTerminalMetadata,
        {},
        { resubscribeOnCompletionAfter: "100 millis" },
      ).pipe(
        Stream.runDrain,
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.forkChild,
      );
      expect(yield* Queue.take(subscribed)).toBe("a");
      // Climb the budget on session a: waits of 100, 200, 400 ms.
      yield* TestClock.adjust("100 millis");
      expect(yield* Queue.take(subscribed)).toBe("a");
      yield* TestClock.adjust("200 millis");
      expect(yield* Queue.take(subscribed)).toBe("a");
      yield* TestClock.adjust("400 millis");
      expect(yield* Queue.take(subscribed)).toBe("a");
      // Next wait on a would be 800 ms. Switch sessions mid-wait.
      yield* SubscriptionRef.set(activeSession, Option.some(session(endsImmediately("b"))));
      expect(yield* Queue.take(subscribed)).toBe("b");
      // Fresh budget: b's first resubscribe waits the caller's own 100 ms.
      yield* TestClock.adjust("100 millis");
      expect(yield* Queue.take(subscribed)).toBe("b");
      yield* Fiber.interrupt(fiber);
    }),
  );
});
