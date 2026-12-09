import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";

import { makeGpuReader } from "./HostGpu.ts";

/** A wedged driver: no output, and tearing the process down blocks until `release`. */
const wedgedSpawner = (release: Deferred.Deferred<void>) => {
  const state = { spawns: 0, teardowns: 0 };
  const spawner = ChildProcessSpawner.make(() =>
    Effect.acquireRelease(
      Effect.sync(() => {
        state.spawns += 1;
        return ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(1),
          exitCode: Effect.never,
          exitStatus: Effect.never,
          isRunning: Effect.succeed(true),
          kill: () => Effect.void,
          unref: Effect.succeed(Effect.void),
          stdin: Sink.drain,
          stdout: Stream.never,
          stderr: Stream.empty,
          all: Stream.never,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        });
      }),
      () =>
        Effect.suspend(() => {
          state.teardowns += 1;
          return Deferred.await(release);
        }),
    ),
  );
  return { spawner, state };
};

const readerIn = (
  scope: Scope.Scope,
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
) =>
  makeGpuReader.pipe(
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    Effect.provideService(HostProcess.Platform, "linux"),
    Scope.provide(scope),
  );

it.effect("answers at the timeout while the probe cannot be killed, and never stacks probes", () =>
  Effect.gen(function* () {
    const release = yield* Deferred.make<void>();
    const { spawner, state } = wedgedSpawner(release);
    const probe = yield* readerIn(yield* Effect.scope, spawner);
    // Runs before the reader's own finalizer, so a failed assertion still tears down.
    yield* Effect.addFinalizer(() => Deferred.succeed(release, undefined));

    const first = yield* Effect.forkChild(probe);
    yield* TestClock.adjust("900 millis");
    expect(yield* Fiber.join(first)).toBeNull();
    // The first process is still being torn down, so a second read starts no new one.
    const second = yield* Effect.forkChild(probe);
    yield* TestClock.adjust("900 millis");
    expect(yield* Fiber.join(second)).toBeNull();
    expect(state.spawns).toBe(1);
  }).pipe(Effect.scoped),
);

it.effect("closing the scope stops the probe and waits at most 3 s for one that never ends", () =>
  Effect.gen(function* () {
    // Never released: SIGKILL cannot end this process.
    const release = yield* Deferred.make<void>();
    const { spawner, state } = wedgedSpawner(release);
    const scope = yield* Scope.make();
    const probe = yield* readerIn(scope, spawner);
    // Lets a failed run end: the close below otherwise waits on this process forever.
    yield* Effect.addFinalizer(() => Deferred.succeed(release, undefined));

    const read = yield* Effect.forkChild(probe);
    yield* TestClock.adjust("900 millis");
    expect(yield* Fiber.join(read)).toBeNull();
    expect(state.teardowns).toBe(1);

    const closing = yield* Effect.forkChild(Scope.close(scope, Exit.void));
    yield* TestClock.adjust("2900 millis");
    expect(closing.pollUnsafe()).toBeUndefined();
    yield* TestClock.adjust("100 millis");
    // Shutdown finished although the process never exited.
    expect(closing.pollUnsafe()).toBeDefined();
  }).pipe(Effect.scoped),
);

it.effect("closing the scope interrupts a probe that is still reading", () =>
  Effect.gen(function* () {
    const release = yield* Deferred.make<void>();
    const { spawner, state } = wedgedSpawner(release);
    const scope = yield* Scope.make();
    const probe = yield* readerIn(scope, spawner);

    yield* Effect.forkChild(probe);
    yield* TestClock.adjust("100 millis");
    expect(state.spawns).toBe(1);
    expect(state.teardowns).toBe(0);

    const closing = yield* Effect.forkChild(Scope.close(scope, Exit.void));
    yield* TestClock.adjust("100 millis");
    // The process is being torn down because the scope closed, not because the probe timed out.
    expect(state.teardowns).toBe(1);
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(closing);
  }),
);
