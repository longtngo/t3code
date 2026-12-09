import { describe, expect, it } from "vite-plus/test";

import { machineLoadSeverity } from "./ThreadDetailsMachineLoad.logic";

describe("machineLoadSeverity", () => {
  it.each([
    [0, "ok"],
    [50, "ok"],
    [51, "warn"],
    [75, "warn"],
    [76, "high"],
    [90, "high"],
    [91, "crit"],
    [100, "crit"],
  ] as const)("colors %i%% full as %s when nothing stalls", (fill, severity) => {
    expect(machineLoadSeverity(fill, "none")).toBe(severity);
    expect(machineLoadSeverity(fill, undefined)).toBe(severity);
  });

  it("raises a calm reading while pressure says work stalls", () => {
    expect(machineLoadSeverity(20, "elevated")).toBe("high");
    expect(machineLoadSeverity(20, "severe")).toBe("crit");
  });

  it("never lowers a fuller reading for milder pressure", () => {
    expect(machineLoadSeverity(95, "elevated")).toBe("crit");
  });

  it("colors pressure alone when there is no reading", () => {
    expect(machineLoadSeverity(null, undefined)).toBeNull();
    expect(machineLoadSeverity(null, "none")).toBeNull();
    expect(machineLoadSeverity(null, "severe")).toBe("crit");
  });
});
