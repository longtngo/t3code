import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { makeGpuReader, parseMacGpu, parseNvidiaSmiGpu } from "./HostGpu.ts";

/** One read from a fresh reader. */
const readGpu = Effect.scoped(Effect.flatten(makeGpuReader));

const REAL_IOREG_FRAGMENT =
  '"PerformanceStatistics" = {"In use system memory (driver)"=0,"Alloc system memory"=6930890752,' +
  '"Tiler Utilization %"=0,"recoveryCount"=0,"lastRecoveryTime"=0,"Renderer Utilization %"=0,' +
  '"TiledSceneBytes"=1179648,"Device Utilization %"=97,"SplitSceneCount"=0,' +
  '"Allocated PB Size"=128974848,"In use system memory"=1444118528}';

it("parses GPU utilization and VRAM from real ioreg output", () => {
  const gpu = parseMacGpu(REAL_IOREG_FRAGMENT);
  expect(gpu).not.toBeNull();
  expect(gpu?.pct).toBe(97);
  expect(gpu?.vramUsedBytes).toBe(1_444_118_528);
  expect(gpu?.sharedMemory).toBe(true);
});

it("leaves the memory out when ioreg reports none", () => {
  expect(parseMacGpu('"Device Utilization %"=5')).toEqual({ pct: 5 });
});

it("returns null when ioreg output lacks a utilization field", () => {
  expect(parseMacGpu('"SomethingElse"=5')).toBeNull();
  expect(parseMacGpu("")).toBeNull();
});

it("clamps an out-of-range utilization reading", () => {
  expect(parseMacGpu('"Device Utilization %"=250')?.pct).toBe(100);
});

it("reads the busiest GPU's use and the fullest GPU's memory from nvidia-smi", () => {
  // The idle third card holds a model: its memory is the one worth showing.
  expect(parseNvidiaSmiGpu("12, 100, 4096\n87, 2048, 8192\n3, 23552, 24576\n")).toEqual({
    pct: 87,
    vramUsedBytes: 23552 * 1024 * 1024,
    vramTotalBytes: 24576 * 1024 * 1024,
  });
  expect(parseNvidiaSmiGpu("87, 2048, 8192\n")).toEqual({
    pct: 87,
    vramUsedBytes: 2048 * 1024 * 1024,
    vramTotalBytes: 8192 * 1024 * 1024,
  });
});

it("ranks memory by how full a card is, not by how much it holds", () => {
  // The small card is 95% full; the large one holds more but is 81% full.
  expect(parseNvidiaSmiGpu("5, 3900, 4096\n5, 20000, 24576\n")).toMatchObject({
    vramUsedBytes: 3900 * 1024 * 1024,
    vramTotalBytes: 4096 * 1024 * 1024,
  });
});

it("keeps a card's memory when its utilization reads [N/A]", () => {
  expect(parseNvidiaSmiGpu("[N/A], 70000, 81920\n")).toEqual({
    vramUsedBytes: 70000 * 1024 * 1024,
    vramTotalBytes: 81920 * 1024 * 1024,
  });
  expect(parseNvidiaSmiGpu("[N/A], 70000, 81920\n5, 100, 8192\n")).toEqual({
    pct: 5,
    vramUsedBytes: 70000 * 1024 * 1024,
    vramTotalBytes: 81920 * 1024 * 1024,
  });
});

it("ignores lines that do not start like a GPU line, and reads the GPU lines after them", () => {
  expect(parseNvidiaSmiGpu("Error, 100, 200\n, 100, 200\n")).toBeNull();
  const gpu = { pct: 5, vramUsedBytes: 100 * 1024 * 1024, vramTotalBytes: 200 * 1024 * 1024 };
  expect(parseNvidiaSmiGpu("Error\n5, 100, 200\n")).toEqual(gpu);
  expect(parseNvidiaSmiGpu("[WARNING] x, 3000, 4000\n5, 100, 200\n")).toEqual(gpu);
});

it("keeps the memory of a card with any bracketed utilization status", () => {
  expect(parseNvidiaSmiGpu("[Not Supported], 100, 200\n")).toEqual({
    vramUsedBytes: 100 * 1024 * 1024,
    vramTotalBytes: 200 * 1024 * 1024,
  });
});

it("rounds fractional MiB to whole bytes", () => {
  expect(parseNvidiaSmiGpu("1, 0.3, 1\n")?.vramUsedBytes).toBe(314_573);
});

it("keeps the utilization when nvidia-smi reports no memory", () => {
  expect(parseNvidiaSmiGpu("30, [N/A], [N/A]\n")).toEqual({ pct: 30 });
  expect(parseNvidiaSmiGpu("30, 100, 0\n")).toEqual({ pct: 30 });
});

it("reads nvidia-smi's driver mismatch message as no GPU", () => {
  expect(
    parseNvidiaSmiGpu("Failed to initialize NVML: Driver/library version mismatch\n"),
  ).toBeNull();
});

it.live.each(["darwin", "linux"] as const)(
  "spawns the %s gpu probe without a cwd, with a force kill, and degrades a failed spawn to null",
  (platform) =>
    Effect.gen(function* () {
      const commands: unknown[] = [];
      const recordingSpawner = ChildProcessSpawner.make((command) => {
        commands.push(command);
        return Effect.die("no gpu tool in tests");
      });
      const gpu = yield* readGpu.pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, recordingSpawner),
        Effect.provideService(HostProcess.Platform, platform),
      );
      expect(gpu).toBeNull();
      // `process.cwd()` throws once the server's cwd is deleted, so the probe must not pass one.
      expect(commands.length).toBe(1);
      const options = (commands[0] as { options: { cwd?: string; forceKillAfter?: unknown } })
        .options;
      expect(options.cwd).toBeUndefined();
      // A tool that ignores SIGTERM (a wedged driver) must still be killed.
      expect(options.forceKillAfter).toBe("1 second");
    }),
);

it.live("reports no GPU on a platform without a probe, without spawning", () =>
  Effect.gen(function* () {
    const spawner = ChildProcessSpawner.make(() => Effect.die("unexpected spawn"));
    const gpu = yield* readGpu.pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(HostProcess.Platform, "win32"),
    );
    expect(gpu).toBeNull();
  }),
);
