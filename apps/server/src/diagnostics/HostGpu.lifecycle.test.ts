import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Scheduler from "effect/Scheduler";
import * as Scope from "effect/Scope";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";

import { makeGpuReader } from "./HostGpu.ts";

const enc = new TextEncoder();

/** A probe that prints `out` once `gate` opens (or at once with no gate), then exits. */
const fakeSpawner = (opts: {
  out?: string;
  gate?: Deferred.Deferred<void>;
  fail?: boolean;
  stdoutNever?: boolean;
}) => {
  const state = { spawns: 0, teardowns: 0 };
  const spawner = ChildProcessSpawner.make(() =>
    opts.fail
      ? Effect.suspend(() => {
          state.spawns += 1;
          return Effect.die("spawn failed");
        })
      : Effect.acquireRelease(
          Effect.sync(() => {
            state.spawns += 1;
            const body = Stream.make(enc.encode(opts.out ?? "50, 100\n"));
            const stdout = opts.stdoutNever
              ? Stream.never
              : opts.gate
                ? Stream.fromEffect(Deferred.await(opts.gate)).pipe(Stream.flatMap(() => body))
                : body;
            return ChildProcessSpawner.makeHandle({
              pid: ChildProcessSpawner.ProcessId(1),
              exitCode: Effect.never,
              exitStatus: Effect.never,
              isRunning: Effect.succeed(true),
              kill: () => Effect.void,
              unref: Effect.succeed(Effect.void),
              stdin: Sink.drain,
              stdout,
              stderr: Stream.empty,
              all: Stream.never,
              getInputFd: () => Sink.drain,
              getOutputFd: () => Stream.empty,
            });
          }),
          () => Effect.sync(() => void (state.teardowns += 1)),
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

it.effect("a second read after a successful one probes again", () =>
  Effect.gen(function* () {
    const { spawner, state } = fakeSpawner({});
    const probe = yield* readerIn(yield* Effect.scope, spawner);
    const a = yield* Effect.forkChild(probe);
    yield* TestClock.adjust("10 millis");
    expect((yield* Fiber.join(a))?.pct).toBe(50);
    const b = yield* Effect.forkChild(probe);
    yield* TestClock.adjust("10 millis");
    expect((yield* Fiber.join(b))?.pct).toBe(50);
    expect(state.spawns).toBe(2);
  }).pipe(Effect.scoped),
);

it.effect("concurrent reads spawn once; the others answer null at once", () =>
  Effect.gen(function* () {
    const gate = yield* Deferred.make<void>();
    const { spawner, state } = fakeSpawner({ gate });
    const probe = yield* readerIn(yield* Effect.scope, spawner);
    const fibers = [];
    for (let i = 0; i < 5; i++) fibers.push(yield* Effect.forkChild(probe));
    for (let i = 0; i < 20; i++) yield* Effect.yieldNow;
    expect(state.spawns).toBe(1);
    const done = fibers.filter((f) => f.pollUnsafe() !== undefined);
    expect(done.length).toBe(4);
    yield* Deferred.succeed(gate, undefined);
    yield* TestClock.adjust("10 millis");
    const results = yield* Effect.forEach(fibers, Fiber.join);
    expect(results.filter((r) => r !== null).length).toBe(1);
  }).pipe(Effect.scoped),
);

it.effect("a failed spawn answers null at once, not at the read timeout", () =>
  Effect.gen(function* () {
    const { spawner } = fakeSpawner({ fail: true });
    const probe = yield* readerIn(yield* Effect.scope, spawner);
    const a = yield* Effect.forkChild(probe);
    for (let i = 0; i < 50; i++) yield* Effect.yieldNow;
    expect(a.pollUnsafe()).toBeDefined();
    expect(yield* Fiber.join(a)).toBeNull();
  }).pipe(Effect.scoped),
);

it.effect("a read after the scope closed spawns nothing", () =>
  Effect.gen(function* () {
    const { spawner, state } = fakeSpawner({ stdoutNever: true });
    const scope = yield* Scope.make();
    const probe = yield* readerIn(scope, spawner);
    yield* Scope.close(scope, Exit.void);
    const a = yield* Effect.forkChild(probe);
    yield* TestClock.adjust("10 millis");
    expect(state.spawns).toBe(0);
    yield* TestClock.adjust("2 seconds");
    yield* Fiber.join(a);
  }),
);

// Scope close racing a read whose claim is mid-flight (fiber yields every op).
const YIELDS = Array.from({ length: 12 }, (_, k) => k);

it.effect.each(YIELDS)(
  "a scope close racing a claim after %i yields leaves no probe running",
  (k) =>
    Effect.gen(function* () {
      const { spawner, state } = fakeSpawner({ stdoutNever: true });
      const scope = yield* Scope.make();
      const probe = yield* readerIn(scope, spawner);
      const read = yield* Effect.forkChild(probe);
      for (let i = 0; i < k; i++) yield* Effect.yieldNow;
      yield* Scope.close(scope, Exit.void);
      for (let i = 0; i < 20; i++) yield* Effect.yieldNow;
      // Everything spawned must already be torn down by the close, not by GPU_TIMEOUT later.
      expect({ k, spawns: state.spawns, teardowns: state.teardowns }).toEqual({
        k,
        spawns: state.teardowns,
        teardowns: state.teardowns,
      });
      yield* TestClock.adjust("2 seconds");
      yield* Fiber.join(read);
    }).pipe(Effect.provideService(Scheduler.MaxOpsBeforeYield, 1)),
);

// An interrupt landing inside the claim must not leave the slot claimed.
it.effect.each(YIELDS)(
  "interrupting a read %i yields into its claim leaves the reader usable",
  (k) =>
    Effect.gen(function* () {
      const { spawner, state } = fakeSpawner({});
      const probe = yield* readerIn(yield* Effect.scope, spawner);
      const read = yield* Effect.forkChild(probe);
      for (let i = 0; i < k; i++) yield* Effect.yieldNow;
      yield* Fiber.interrupt(read);
      // Let a probe the interrupted read started run to its end (each op yields here).
      for (let i = 0; i < 400; i++) yield* Effect.yieldNow;
      yield* TestClock.adjust("2 seconds");
      for (let i = 0; i < 400; i++) yield* Effect.yieldNow;
      const next = yield* Effect.forkChild(probe);
      for (let i = 0; i < 400; i++) yield* Effect.yieldNow;
      expect({
        k,
        value: (yield* Fiber.join(next))?.pct ?? null,
        spawns: state.spawns,
      }).toMatchObject({
        k,
        value: 50,
      });
    }).pipe(Effect.scoped, Effect.provideService(Scheduler.MaxOpsBeforeYield, 1)),
);

it.effect("reading again right after an answer probes again", () =>
  Effect.gen(function* () {
    const { spawner, state } = fakeSpawner({});
    const probe = yield* readerIn(yield* Effect.scope, spawner);
    const both = yield* Effect.forkChild(Effect.all([probe, probe, probe]));
    yield* TestClock.adjust("10 millis");
    const r = yield* Fiber.join(both);
    expect(r.map((x) => x?.pct ?? null)).toEqual([50, 50, 50]);
    expect(state.spawns).toBe(3);
  }).pipe(Effect.scoped),
);
