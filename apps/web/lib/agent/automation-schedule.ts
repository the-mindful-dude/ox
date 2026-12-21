const FIELD_RANGES = [[0,59],[0,23],[1,31],[1,12],[0,7]] as const;
type FieldRange = readonly [number, number];

export type AutomationScheduleConfig =
  | {
      mode: "once";
      runAt: string;
      timezone: string;
      missedRunPolicy: "run_once" | "skip";
      gracePeriodMinutes: number;
    }
  | {
      mode: "recurring";
      expression: string;
      timezone: string;
      missedRunPolicy: "latest_due_slot" | "skip";
      gracePeriodMinutes: number;
    };

export type ScheduleEvaluation =
  | { status: "not_due" }
  | { status: "due"; slot: Date }
  | { status: "missed"; slot: Date };

function parseField(source: string, range: FieldRange): Set<number> | null {
  const values = new Set<number>();
  for (const part of source.split(",")) {
    const segments = part.split("/");
    if (segments.length > 2) return null;
    const base = segments[0] ?? "", step = segments[1] === undefined ? 1 : Number(segments[1]);
    if (!Number.isInteger(step) || step < 1 || step > range[1] - range[0] + 1) return null;
    let start: number, end: number;
    if (base === "*") { start = range[0]; end = range[1]; }
    else if (/^\d+$/.test(base)) { start = Number(base); end = segments[1] === undefined ? start : range[1]; }
    else if (/^\d+-\d+$/.test(base)) { const values = base.split("-").map(Number); start = values[0] ?? range[0]; end = values[1] ?? range[1]; }
    else return null;
    if (start < range[0] || end > range[1] || start > end) return null;
    for (let value = start; value <= end; value += step) values.add(value);
  }
  return values;
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();
function formatterFor(timezone: string) {
  let formatter = formatterCache.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone, minute: "numeric", hour: "numeric", day: "numeric",
      month: "numeric", year: "numeric", weekday: "short", hourCycle: "h23",
    });
    if (formatterCache.size >= 64) formatterCache.delete(formatterCache.keys().next().value!);
    formatterCache.set(timezone, formatter);
  }
  return formatter;
}

function zonedParts(date: Date, timezone: string) {
  const parts = formatterFor(timezone).formatToParts(date);
  const get = (key: string) => parts.find((part) => part.type === key)?.value ?? "";
  return {
    minute: Number(get("minute")), hour: Number(get("hour")), day: Number(get("day")),
    month: Number(get("month")), year: Number(get("year")),
    weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday")),
  };
}

export function isValidIanaTimezone(timezone: string): boolean {
  if (!timezone || timezone.length > 80) return false;
  try { formatterFor(timezone).format(new Date(0)); return true; } catch { return false; }
}

export function isValidCronExpression(expression: string): boolean {
  if (!/^\S+(?:\s+\S+){4}$/.test(expression)) return false;
  const fields = expression.trim().split(/\s+/);
  return fields.length === 5 && fields.every((field, index) => {
    const range = FIELD_RANGES[index];
    return range ? parseField(field, range) !== null : false;
  });
}

export function isCronScheduleMatch(expression: string, timezone: string, instant: Date): boolean {
  if (!Number.isFinite(instant.getTime()) || !/^\S+(?:\s+\S+){4}$/.test(expression)) return false;
  try { formatterFor(timezone).format(instant); } catch { return false; }
  const fields = expression.trim().split(/\s+/);
  const parsed = fields.map((field, index) => {
    const range = FIELD_RANGES[index];
    return range ? parseField(field, range) : null;
  });
  if (parsed.some((field) => field === null)) return false;
  const local = zonedParts(instant, timezone);
  const day = parsed[2]!.has(local.day);
  const weekday = parsed[4]!.has(local.weekday) || (local.weekday === 0 && parsed[4]!.has(7));
  const calendar = fields[2] === "*" ? weekday : fields[4] === "*" ? day : day || weekday;
  return parsed[0]!.has(local.minute) && parsed[1]!.has(local.hour)
    && parsed[3]!.has(local.month) && calendar;
}

export function latestDueCronSlot(input: {
  expression: string; timezone: string; after: Date; through: Date; maxLookbackMinutes?: number;
}): Date | null {
  const { expression, timezone, after, through } = input;
  if (!Number.isFinite(after.getTime()) || !Number.isFinite(through.getTime()) || through <= after) return null;
  const limit = Math.min(10080, Math.max(1, input.maxLookbackMinutes ?? 1440));
  const end = Math.floor(through.getTime() / 60000) * 60000;
  const start = Math.max(Math.floor(after.getTime() / 60000) * 60000 + 60000, end - limit * 60000);
  for (let stamp = end; stamp >= start; stamp -= 60000) {
    const slot = new Date(stamp);
    if (isCronScheduleMatch(expression, timezone, slot)) return slot;
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parse both the current schedule contract and legacy recurring snapshots. */
export function parseAutomationScheduleConfig(value: unknown): AutomationScheduleConfig | null {
  if (!isRecord(value) || typeof value.timezone !== "string" || !isValidIanaTimezone(value.timezone)) return null;
  const mode = value.mode === undefined ? "recurring" : value.mode;
  const gracePeriodMinutes = value.gracePeriodMinutes === undefined
    ? mode === "once" ? 60 : 1440
    : value.gracePeriodMinutes;
  if (typeof gracePeriodMinutes !== "number" || !Number.isInteger(gracePeriodMinutes)
    || gracePeriodMinutes < 1 || gracePeriodMinutes > 10080) return null;

  if (mode === "once") {
    const allowed = new Set(["mode", "runAt", "timezone", "missedRunPolicy", "gracePeriodMinutes"]);
    if (Object.keys(value).some((key) => !allowed.has(key))
      || typeof value.runAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value.runAt)) return null;
    const runAt = new Date(value.runAt);
    if (!Number.isFinite(runAt.getTime()) || runAt.toISOString() !== value.runAt) return null;
    const missedRunPolicy = value.missedRunPolicy === undefined ? "run_once" : value.missedRunPolicy;
    if (missedRunPolicy !== "run_once" && missedRunPolicy !== "skip") return null;
    return { mode, runAt: runAt.toISOString(), timezone: value.timezone, missedRunPolicy, gracePeriodMinutes };
  }

  if (mode !== "recurring") return null;
  const allowed = new Set(["mode", "expression", "timezone", "missedRunPolicy", "gracePeriodMinutes"]);
  if (Object.keys(value).some((key) => !allowed.has(key))
    || typeof value.expression !== "string" || !isValidCronExpression(value.expression)) return null;
  const missedRunPolicy = value.missedRunPolicy === undefined ? "latest_due_slot" : value.missedRunPolicy;
  if (missedRunPolicy !== "latest_due_slot" && missedRunPolicy !== "skip") return null;
  return { mode, expression: value.expression, timezone: value.timezone, missedRunPolicy, gracePeriodMinutes };
}

/**
 * Convert a wall-clock value from datetime-local into an absolute instant.
 * Ambiguous fall-back times choose the earlier occurrence; nonexistent
 * spring-forward times are rejected rather than silently shifted.
 */
export function localDateTimeToInstant(value: string, timezone: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match || !isValidIanaTimezone(timezone)) return null;
  const [, yearText, monthText, dayText, hourText, minuteText] = match;
  const year = Number(yearText), month = Number(monthText), day = Number(dayText);
  const hour = Number(hourText), minute = Number(minuteText);
  const wallClock = Date.UTC(year, month - 1, day, hour, minute);
  const validation = new Date(wallClock);
  if (validation.getUTCFullYear() !== year || validation.getUTCMonth() + 1 !== month
    || validation.getUTCDate() !== day || hour > 23 || minute > 59) return null;

  const offsets = new Set<number>();
  for (let deltaHours = -36; deltaHours <= 36; deltaHours += 6) {
    const probe = new Date(wallClock + deltaHours * 60 * 60 * 1000);
    const parts = zonedParts(probe, timezone);
    const represented = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
    offsets.add(represented - Math.floor(probe.getTime() / 60000) * 60000);
  }

  const candidates = [...offsets].map((offset) => new Date(wallClock - offset))
    .filter((candidate) => {
      const parts = zonedParts(candidate, timezone);
      return parts.year === year && parts.month === month && parts.day === day
        && parts.hour === hour && parts.minute === minute;
    }).sort((a, b) => a.getTime() - b.getTime());
  return candidates[0] ?? null;
}

export function instantToLocalDateTime(instant: Date, timezone: string): string {
  if (!Number.isFinite(instant.getTime()) || !isValidIanaTimezone(timezone)) return "";
  const parts = zonedParts(instant, timezone);
  return [String(parts.year).padStart(4, "0"), String(parts.month).padStart(2, "0"), String(parts.day).padStart(2, "0")].join("-")
    + "T" + String(parts.hour).padStart(2, "0") + ":" + String(parts.minute).padStart(2, "0");
}

export function evaluateAutomationSchedule(input: {
  config: AutomationScheduleConfig; after: Date; through: Date;
}): ScheduleEvaluation {
  const { config, after, through } = input;
  if (!Number.isFinite(through.getTime())) return { status: "not_due" };
  let slot: Date | null = null;
  if (config.mode === "once") {
    const runAt = new Date(config.runAt);
    if (runAt <= through) slot = runAt;
  } else {
    slot = latestDueCronSlot({
      expression: config.expression,
      timezone: config.timezone,
      after,
      through,
      maxLookbackMinutes: 10080,
    });
  }
  if (!slot) return { status: "not_due" };
  const shouldSkip = config.missedRunPolicy === "skip"
    && through.getTime() - slot.getTime() > config.gracePeriodMinutes * 60_000;
  return shouldSkip ? { status: "missed", slot } : { status: "due", slot };
}
