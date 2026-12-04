export type MaintenanceRecurrence = "daily" | "weekly";
export type MaintenanceScheduleInput = {
  timezone: string;
  recurrence: MaintenanceRecurrence;
  daysOfWeek: number[];
  localStartTime: string;
  durationMinutes: number;
  startsOn: string;
  endsOn: string | null;
};
export type MaintenanceOccurrence = { occurrenceKey: string; startsAt: Date; endsAt: Date };

type ZonedParts = { year: number; month: number; day: number; hour: number; minute: number };
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function parseDate(value: string): { year: number; month: number; day: number } | null {
  if (!DATE.test(value)) return null;
  const [year = Number.NaN, month = Number.NaN, day = Number.NaN] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() + 1 === month && date.getUTCDate() === day
    ? { year, month, day } : null;
}

function zonedParts(date: Date, timezone: string): ZonedParts {
  const values = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(values.find((item) => item.type === type)?.value);
  return { year: part("year"), month: part("month"), day: part("day"), hour: part("hour"), minute: part("minute") };
}

function sameWallTime(actual: ZonedParts, expected: ZonedParts) {
  return actual.year === expected.year && actual.month === expected.month && actual.day === expected.day
    && actual.hour === expected.hour && actual.minute === expected.minute;
}

/** Resolve a wall-clock time to UTC. Ambiguous fall-back times choose the earlier instant;
 * nonexistent spring-forward times are skipped rather than silently shifted. */
export function resolveZonedLocalTime(input: ZonedParts, timezone: string): Date | null {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone }).format(0);
    const wall = Date.UTC(input.year, input.month - 1, input.day, input.hour, input.minute);
    const offsets = new Set<number>();
    for (const hours of [-36, -24, -12, 0, 12, 24, 36]) {
      const sample = wall + hours * 60 * 60 * 1000;
      const parts = zonedParts(new Date(sample), timezone);
      offsets.add(Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute) - sample);
    }
    const matches = [...offsets].map((offset) => new Date(wall - offset))
      .filter((candidate) => sameWallTime(zonedParts(candidate, timezone), input))
      .sort((a, b) => a.getTime() - b.getTime());
    return matches[0] ?? null;
  } catch {
    return null;
  }
}

export function validateMaintenanceRecurrence(input: MaintenanceScheduleInput) {
  if (!input.timezone || input.timezone.length > 100) return "invalid_timezone" as const;
  try { new Intl.DateTimeFormat("en-US", { timeZone: input.timezone }).format(0); }
  catch { return "invalid_timezone" as const; }
  if (input.recurrence !== "daily" && input.recurrence !== "weekly") return "invalid_recurrence" as const;
  if (!TIME.test(input.localStartTime)) return "invalid_local_time" as const;
  if (!Number.isInteger(input.durationMinutes) || input.durationMinutes < 5 || input.durationMinutes > 10080) return "invalid_duration" as const;
  if (!parseDate(input.startsOn) || (input.endsOn !== null && !parseDate(input.endsOn))) return "invalid_date" as const;
  if (input.endsOn && input.endsOn < input.startsOn) return "invalid_date_range" as const;
  if (!Array.isArray(input.daysOfWeek) || input.daysOfWeek.some((day) => !Number.isInteger(day) || day < 0 || day > 6)
    || new Set(input.daysOfWeek).size !== input.daysOfWeek.length) return "invalid_weekdays" as const;
  if (input.recurrence === "weekly" && input.daysOfWeek.length === 0) return "weekdays_required" as const;
  return null;
}

function addCalendarDays(date: { year: number; month: number; day: number }, days: number) {
  const next = new Date(Date.UTC(date.year, date.month - 1, date.day + days));
  return { year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate() };
}
function dateKey(date: { year: number; month: number; day: number }) {
  return [date.year, String(date.month).padStart(2, "0"), String(date.day).padStart(2, "0")].join("-");
}

export function buildMaintenanceOccurrences(input: MaintenanceScheduleInput, now: Date, horizonDays = 45): MaintenanceOccurrence[] {
  if (validateMaintenanceRecurrence(input) || !Number.isFinite(now.getTime())) return [];
  const todayParts = zonedParts(now, input.timezone);
  const today = { year: todayParts.year, month: todayParts.month, day: todayParts.day };
  const startsOn = parseDate(input.startsOn)!;
  const from = dateKey(startsOn) > dateKey(today) ? startsOn : today;
  const horizonEnd = dateKey(addCalendarDays(today, Math.min(90, Math.max(1, horizonDays))));
  const output: MaintenanceOccurrence[] = [];
  for (let date = from; dateKey(date) <= horizonEnd; date = addCalendarDays(date, 1)) {
    const key = dateKey(date);
    if (input.endsOn && key > input.endsOn) break;
    const weekday = new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay();
    if (input.recurrence === "weekly" && !input.daysOfWeek.includes(weekday)) continue;
    const [hour = 0, minute = 0] = input.localStartTime.split(":").map(Number);
    const startsAt = resolveZonedLocalTime({ ...date, hour, minute }, input.timezone);
    if (!startsAt) continue;
    const endsAt = new Date(startsAt.getTime() + input.durationMinutes * 60_000);
    if (endsAt <= now) continue;
    output.push({ occurrenceKey: key + "T" + input.localStartTime, startsAt, endsAt });
  }
  return output;
}
