import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Duration from "effect/Duration";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { collectUint8StreamText } from "@t3tools/provider-core/server/collectStreamText";

/**
 * The busiest GPU's utilization (0-100) and its memory, each when the tool reports it. A GPU with
 * `sharedMemory` (Apple silicon) uses system memory, so it has no total of its own.
 */
export interface HostGpu {
  readonly pct?: number;
  readonly name?: string;
  readonly vramUsedBytes?: number;
  readonly vramTotalBytes?: number;
  readonly sharedMemory?: boolean;
}

/** Best-effort GPU probe is bounded so a slow/missing tool never stalls a sample. */
const GPU_TIMEOUT = Duration.millis(800);
const GPU_MAX_OUTPUT_BYTES = 2_000_000;
/** A tool that ignores SIGTERM (a wedged driver) gets SIGKILL this long after it. */
const GPU_FORCE_KILL_AFTER = "1 second";

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

/** Parse macOS `ioreg` IOAccelerator output for GPU device utilization + VRAM in use. */
export function parseMacGpu(ioregOutput: string): HostGpu | null {
  const utilizationMatch = ioregOutput.match(/"Device Utilization %"=(\d+)/);
  if (!utilizationMatch) return null;
  const pct = clampPercent(Number(utilizationMatch[1]));
  const vramMatch = ioregOutput.match(/"In use system memory"=(\d+)/);
  const vram = vramMatch ? Number(vramMatch[1]) : Number.NaN;
  return Number.isFinite(vram) ? { pct, vramUsedBytes: vram, sharedMemory: true } : { pct };
}

const NUMBER = /^\d+(?:\.\d+)?$/;
const mebibytes = (field: string | undefined): number | undefined =>
  field !== undefined && NUMBER.test(field) ? Math.round(Number(field) * 1024 * 1024) : undefined;

/**
 * The busiest card's utilization and the fullest card's memory from `nvidia-smi` csv lines
 * (`pct, MiB, MiB`). A field that is not a number, such as `[N/A]`, leaves only that reading
 * out; output with neither (NVML's driver mismatch message) reads as no GPU.
 */
export function parseNvidiaSmiGpu(output: string): HostGpu | null {
  let busiest: number | null = null;
  // The fullest card's memory, which an idle card holding a model can be.
  let fullest: { used: number; total: number } | null = null;
  for (const line of output.split("\n")) {
    const [pctField, usedField, totalField] = line.split(",").map((field) => field.trim());
    // A GPU line starts with a number or a bracketed status such as `[N/A]`.
    if (pctField === undefined || !(NUMBER.test(pctField) || /^\[[^\]]+\]$/.test(pctField))) {
      continue;
    }
    if (NUMBER.test(pctField)) {
      const pct = clampPercent(Number(pctField));
      if (busiest === null || pct > busiest) busiest = pct;
    }
    const used = mebibytes(usedField);
    const total = mebibytes(totalField);
    if (used === undefined || total === undefined || total <= 0) continue;
    if (fullest === null || used / total > fullest.used / fullest.total) fullest = { used, total };
  }
  const memory =
    fullest === null ? {} : { vramUsedBytes: fullest.used, vramTotalBytes: fullest.total };
  if (busiest === null) return fullest === null ? null : memory;
  return { pct: busiest, ...memory };
}

const gpuCommand = (platform: string) =>
  platform === "darwin"
    ? {
        command: ChildProcess.make("ioreg", ["-r", "-c", "IOAccelerator", "-d", "1"], {
          forceKillAfter: GPU_FORCE_KILL_AFTER,
        }),
        parse: parseMacGpu,
      }
    : platform === "linux"
      ? {
          command: ChildProcess.make(
            "nvidia-smi",
            [
              "--query-gpu=utilization.gpu,memory.used,memory.total",
              "--format=csv,noheader,nounits",
            ],
            { forceKillAfter: GPU_FORCE_KILL_AFTER },
          ),
          parse: parseNvidiaSmiGpu,
        }
      : null;

/** How long a reader waits for a probe: its timeout plus room for the probe to hand over. */
const READ_TIMEOUT = Duration.sum(GPU_TIMEOUT, Duration.millis(100));

/** How long closing the reader's scope waits for a probe that is being stopped. */
const STOP_WAIT = Duration.seconds(3);

/**
 * A GPU reader (`ioreg` on macOS, `nvidia-smi` on Linux) whose reads are `null` on failure or
 * while an earlier probe's process lives. A read waits at most `READ_TIMEOUT` and one probe
 * process exists at a time. Closing the caller's scope stops the probe, waiting `STOP_WAIT`.
 */
export const makeGpuReader: Effect.Effect<
  Effect.Effect<HostGpu | null>,
  never,
  ChildProcessSpawner.ChildProcessSpawner | Scope.Scope
> = Effect.gen(function* () {
  const gpu = gpuCommand(yield* HostProcess.Platform);
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  let probeRunning = false;
  // A probe joins this scope as it forks (one forked after the close never starts), so closing
  // it stops every probe. A process SIGKILL cannot end (a wedged driver) must not hold
  // shutdown past STOP_WAIT.
  const probes = yield* Scope.make();
  yield* Effect.addFinalizer(() =>
    Scope.close(probes, Exit.void).pipe(
      Effect.forkDetach,
      Effect.flatMap(Fiber.await),
      Effect.timeoutOption(STOP_WAIT),
      Effect.asVoid,
    ),
  );

  const probe = Effect.fn("HostGpu.probe")(function* (
    command: NonNullable<ReturnType<typeof gpuCommand>>,
  ) {
    const reading = yield* Deferred.make<HostGpu | null>();
    yield* Effect.gen(function* () {
      // No cwd: the spawner checks a given cwd with fs.access, which fails once the server's
      // working directory is deleted; without one the child inherits it and still runs.
      const child = yield* spawner.spawn(command.command);
      const collected = yield* collectUint8StreamText({
        stream: child.stdout,
        maxBytes: GPU_MAX_OUTPUT_BYTES,
      });
      return command.parse(collected.text);
    }).pipe(
      Effect.scoped,
      Effect.timeoutOption(GPU_TIMEOUT),
      Effect.map(Option.getOrNull),
      Effect.catchCause(() => Effect.succeed(null)),
      // Free the slot before answering, so a caller that reads again at once may probe again.
      Effect.ensuring(
        Effect.sync(() => {
          probeRunning = false;
        }),
      ),
      Effect.flatMap((result) => Deferred.succeed(reading, result)),
      Effect.forkIn(probes),
    );
    return reading;
  });

  // Check, claim and fork in one uninterruptible step: an interrupt between them would leave
  // the slot claimed by a probe that never started.
  const claim = Effect.uninterruptible(
    Effect.suspend(() => {
      if (gpu === null || probeRunning) return Effect.succeed(null);
      probeRunning = true;
      return probe(gpu);
    }),
  );
  return claim.pipe(
    Effect.flatMap((reading) =>
      reading === null
        ? Effect.succeed(null)
        : Deferred.await(reading).pipe(
            Effect.timeoutOption(READ_TIMEOUT),
            Effect.map(Option.getOrNull),
          ),
    ),
  );
});
