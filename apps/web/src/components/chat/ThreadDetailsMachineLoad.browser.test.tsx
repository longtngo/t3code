import "~/index.css";
import { EnvironmentId, type HostPressure, type HostResourcesSnapshot } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { RegistryProvider } from "@effect/atom-react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";

// FORK: the GPU row and the fullness colors of upstream's Machine load (registry 5d).
const holders = vi.hoisted(() => ({
  live: null as any,
  pressure: null as any,
  presentations: null as any,
}));
const env = "environment" as never;

vi.mock(import("../../state/server"), async (original) => {
  const mod = await original();
  const { Atom, AsyncResult } = await import("effect/reactivity");
  holders.live = Atom.make(AsyncResult.initial()).pipe(Atom.keepAlive);
  return {
    ...mod,
    serverEnvironment: new Proxy(mod.serverEnvironment, {
      get: (target, key) =>
        key === "liveHostResources" ? () => holders.live : Reflect.get(target, key),
    }),
  };
});
vi.mock(import("../../state/presentation"), async (original) => {
  const mod = await original();
  const { Atom } = await import("effect/reactivity");
  holders.pressure = Atom.make(new Map()).pipe(Atom.keepAlive);
  holders.presentations = Atom.make(new Map()).pipe(Atom.keepAlive);
  return {
    ...mod,
    environmentHostPressureAtom: holders.pressure,
    environmentPresentations: new Proxy(mod.environmentPresentations, {
      get: (target, key) =>
        key === "presentationsAtom" ? holders.presentations : Reflect.get(target, key),
    }),
  };
});

const { ThreadDetailsMachineLoad } = await import("./ThreadDetailsMachineLoad");

const GiB = 1024 ** 3;
const calm: HostPressure = {
  memory: "none",
  cpu: "none",
  io: "none",
  disk: "none",
  diskFreeBytes: null,
  heaviestAgents: [],
};

let initialValues: Array<readonly [any, any]> = [];
function arm(snapshot: HostResourcesSnapshot, pressure: HostPressure | undefined) {
  initialValues = [
    [holders.live, AsyncResult.success(snapshot)],
    [
      holders.pressure,
      new Map(pressure === undefined ? [] : [[EnvironmentId.make("environment"), pressure]]),
    ],
    [
      holders.presentations,
      new Map([[EnvironmentId.make("environment"), { connection: { phase: "connected" } }]]),
    ],
  ];
}
const ui = () => (
  <RegistryProvider initialValues={initialValues}>
    <ThreadDetailsMachineLoad environmentId={env} />
  </RegistryProvider>
);

const base: HostResourcesSnapshot = {
  sampledAt: 1,
  cpuUtilization: 0.3, // 30% green
  cpuCount: 8,
  totalMemoryBytes: 100 * GiB,
  availableMemoryBytes: 40 * GiB, // 60% yellow
  diskFreeBytes: 5 * GiB,
  diskTotalBytes: 100 * GiB, // 95% red
};

function rowValueClass(label: string): string | null {
  const row = document.querySelector(`[aria-label^="${label}:"]`);
  if (row === null) return null;
  const spans = row.querySelectorAll(":scope > span:not([hidden])");
  return spans[spans.length - 1]!.className;
}
function rowBarClass(label: string): string | null {
  const row = document.querySelector(`[aria-label^="${label}:"]`);
  return row?.querySelector(":scope > span > span.absolute")?.className ?? null;
}

const parse = (c: string) => {
  const ctx = document.createElement("canvas").getContext("2d")!;
  ctx.fillStyle = c;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
  return [r!, g!, b!, a! / 255] as const;
};
const lum = ([r, g, b]: readonly number[]) => {
  const f = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r!) + 0.7152 * f(g!) + 0.0722 * f(b!);
};
const over = (top: readonly number[], bottom: readonly number[]) =>
  [0, 1, 2].map((i) => top[i]! * top[3]! + bottom[i]! * (1 - top[3]!));
function contrast(fg: string, layers: string[]): number {
  let bg: number[] = [255, 255, 255];
  for (const layer of layers) bg = over(parse(layer), bg);
  const text = over(parse(fg), bg);
  const [a, b] = [lum(text), lum(bg)].sort((x, y) => y - x);
  return (a! + 0.05) / (b! + 0.05);
}

/** A card to render into, removed (with the dark theme) when the test ends, pass or fail. */
function mountCard(theme: "light" | "dark" = "light") {
  if (theme === "dark") document.documentElement.classList.add("dark");
  const host = document.createElement("div");
  host.className = "bg-background p-4";
  const card = document.createElement("div");
  card.className = "dropdown-glass w-72 rounded-2xl";
  host.append(card);
  document.body.append(host);
  return {
    host,
    card,
    [Symbol.dispose]() {
      host.remove();
      document.documentElement.classList.remove("dark");
    },
  };
}

it.each([["light"], ["dark"]] as const)(
  "colors each row by fullness, readable in %s theme",
  async (theme) => {
    arm({ ...base, gpuUtilization: 0.8 /* 80% orange */ }, calm);
    using mounted = mountCard(theme);
    const { host, card } = mounted;
    await using _screen = await render(ui(), {
      container: card,
    });
    await expect.poll(() => rowValueClass("GPU")).not.toBeNull();
    const classes = {
      cpu: rowValueClass("CPU"),
      memory: rowValueClass("Memory"),
      gpu: rowValueClass("GPU"),
      disk: rowValueClass("Disk"),
      cpuBar: rowBarClass("CPU"),
      gpuBar: rowBarClass("GPU"),
    };
    expect(classes.cpu).toContain("text-green-700");
    expect(classes.memory).toContain("text-yellow-700");
    expect(classes.gpu).toContain("text-orange-700");
    expect(classes.disk).toContain("text-red-700");
    expect(classes.cpuBar).toContain("bg-green-500");
    expect(classes.gpuBar).toContain("bg-orange-400");
    const layers = [
      getComputedStyle(document.body).backgroundColor,
      getComputedStyle(host).backgroundColor,
      getComputedStyle(card).backgroundColor,
    ];
    const ratio: Record<string, number> = {};
    for (const label of ["CPU", "Memory", "GPU", "Disk"]) {
      const row = document.querySelector(`[aria-label^="${label}:"]`)!;
      const spans = row.querySelectorAll(":scope > span:not([hidden])");
      const valueSpan = spans[spans.length - 1]!;
      ratio[label] = Math.round(contrast(getComputedStyle(valueSpan).color, layers) * 100) / 100;
    }
    // Small text needs 4.5:1 against the card in both themes.
    for (const label of ["CPU", "Memory", "GPU", "Disk"]) {
      expect(ratio[label], `${theme} ${label}`).toBeGreaterThanOrEqual(4.5);
    }
  },
);

it("shows no GPU row without a reading, and pressure raises a calm row", async () => {
  arm(base, { ...calm, memory: "severe", cpu: "elevated" });
  using mounted = mountCard();
  const { card } = mounted;
  await using _screen = await render(ui(), {
    container: card,
  });
  await expect.poll(() => rowValueClass("CPU")).not.toBeNull();
  expect(rowValueClass("GPU")).toBeNull();
  expect(document.body.textContent).not.toContain("GPU");
  expect(rowValueClass("CPU")).toContain("text-orange-700"); // 30% + elevated
  expect(rowValueClass("Memory")).toContain("text-red-700"); // 60% + severe
});

it("colors the rounded reading, and shows a 0% GPU row", async () => {
  arm({ ...base, cpuUtilization: 0.504, gpuUtilization: 0 }, undefined);
  using mounted = mountCard();
  const { card } = mounted;
  await using _screen = await render(ui(), {
    container: card,
  });
  await expect.poll(() => rowValueClass("CPU")).not.toBeNull();
  expect(rowValueClass("CPU")).toContain("text-green-700");
  expect(rowValueClass("GPU")).toContain("text-green-700");
});

function rowDescription(label: string): string | null {
  const row = document.querySelector(`[aria-label^="${label}:"]`);
  const id = row?.getAttribute("aria-describedby");
  return id ? (document.getElementById(id)?.textContent ?? null) : null;
}

it.each([
  [false, "Memory on the graphics card"],
  [true, "The GPU shares memory with the CPU, so this is also counted in Memory"],
] as const)("shows GPU memory used of total (shared %s)", async (shared, description) => {
  arm(
    {
      ...base,
      gpuUtilization: 0.1,
      gpuMemory: { usedBytes: 7 * GiB, totalBytes: 8 * GiB, shared }, // 88% orange
    },
    calm,
  );
  using mounted = mountCard();
  const { card } = mounted;
  await using _screen = await render(ui(), {
    container: card,
  });
  await expect.poll(() => rowValueClass("VRAM")).not.toBeNull();
  expect(rowValueClass("VRAM")).toContain("text-orange-700");
  expect(document.querySelector('[aria-label^="VRAM:"]')?.getAttribute("aria-label")).toBe(
    "VRAM: 7.00 GB of 8.00 GB used",
  );
  expect(rowDescription("VRAM")).toBe(description);
  const row = document.querySelector('[aria-label^="VRAM:"]')!;
  expect(row.textContent).toContain("7.00 GB / 8.00 GB");
  await userEvent.hover(row);
  await expect.poll(() => document.body.textContent?.split(description).length).toBe(3);
});

it("shows the VRAM row without a GPU row when only memory reads", async () => {
  arm({ ...base, gpuMemory: { usedBytes: 7 * GiB, totalBytes: 8 * GiB, shared: false } }, calm);
  using mounted = mountCard();
  const { card } = mounted;
  await using _screen = await render(ui(), {
    container: card,
  });
  await expect.poll(() => rowValueClass("VRAM")).not.toBeNull();
  expect(rowValueClass("GPU")).toBeNull();
});

it("shows no GPU memory row when the GPU reports no memory", async () => {
  arm({ ...base, gpuUtilization: 0.1 }, calm);
  using mounted = mountCard();
  const { card } = mounted;
  await using _screen = await render(ui(), {
    container: card,
  });
  await expect.poll(() => rowValueClass("GPU")).not.toBeNull();
  expect(rowValueClass("VRAM")).toBeNull();
});
