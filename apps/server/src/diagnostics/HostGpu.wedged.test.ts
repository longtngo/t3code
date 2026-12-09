import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";

import { readGpu } from "./HostGpu.ts";

// Its own file: a probe left wedged here would hold `readGpu`'s one slot for the module.
it.effect("answers at the timeout while the probe cannot be killed, and never stacks probes", () =>
  Effect.gen(function* () {
    const release = yield* Deferred.make<void>();
    let spawns = 0;
    // A wedged driver: no output, and tearing the process down blocks until released.
    const wedged = ChildProcessSpawner.make(() =>
      Effect.acquireRelease(
        Effect.sync(() => {
          spawns += 1;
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
        () => Deferred.await(release),
      ),
    );
    const probe = readGpu.pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, wedged),
      Effect.provideService(HostProcess.Platform, "linux"),
    );

    const first = yield* Effect.forkChild(probe);
    yield* TestClock.adjust("800 millis");
    expect(yield* Fiber.join(first)).toBeNull();
    // The first process is still being torn down, so a second read starts no new one.
    expect(yield* probe).toBeNull();
    expect(spawns).toBe(1);

    yield* Deferred.succeed(release, undefined);
  }),
);
