export type MonitorBaselineMode = "suppress_existing" | "emit_existing";

export function shouldEmitMonitorSignal(input: {
  matched: boolean;
  changed: boolean;
  needsBaseline: boolean;
  baselineMode: MonitorBaselineMode;
  quietPeriodActive: boolean;
}) {
  if (!input.matched || input.quietPeriodActive) return false;
  if (input.needsBaseline && input.baselineMode === "suppress_existing") return false;
  if (!input.changed && !(input.needsBaseline && input.baselineMode === "emit_existing")) return false;
  return true;
}

export function isMonitorQuietPeriodActive(lastSignalAt: Date | null, quietPeriodMinutes: number, now: Date) {
  if (!lastSignalAt || !Number.isSafeInteger(quietPeriodMinutes) || quietPeriodMinutes <= 0) return false;
  return now.getTime() < lastSignalAt.getTime() + quietPeriodMinutes * 60_000;
}
