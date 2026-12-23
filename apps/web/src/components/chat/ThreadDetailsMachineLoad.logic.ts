import type { HostPressureLevel } from "@t3tools/contracts";

import { fullnessArc, type Severity } from "../../lib/vitals";

const SEVERITY_ORDER: ReadonlyArray<Severity> = ["ok", "warn", "high", "crit"];

/**
 * FORK: a machine load row's color. The fork's fullness ramp (green to red by percent used),
 * raised to orange or red while upstream's pressure says work there stalls.
 */
export function machineLoadSeverity(
  fill: number | null,
  pressure: HostPressureLevel | undefined,
): Severity | null {
  const full = fullnessArc(fill).level;
  const pressed: Severity | null =
    pressure === "severe" ? "crit" : pressure === "elevated" ? "high" : null;
  if (full === null) return pressed;
  if (pressed === null) return full;
  return SEVERITY_ORDER.indexOf(pressed) > SEVERITY_ORDER.indexOf(full) ? pressed : full;
}
