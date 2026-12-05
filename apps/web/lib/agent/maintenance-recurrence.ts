export type MaintenanceRecurrence = "daily" | "weekly" | "monthly";
export type MonthlyMaintenanceMode = "day_of_month" | "last_day" | "nth_weekday";
export type MonthEndPolicy = "skip" | "last_day";
export type MaintenanceScheduleInput = {
  timezone: string;
  recurrence: MaintenanceRecurrence;
  daysOfWeek: number[];
  localStartTime: string;
  durationMinutes: number;
  startsOn: string;
  endsOn: string | null;
  monthlyMode?: MonthlyMaintenanceMode;
  dayOfMonth?: number | null;
  monthEndPolicy?: MonthEndPolicy;
  weekday?: number | null;
  weekOrdinal?: number | null;
  monthInterval?: number;
};
export type MaintenanceOccurrence = { occurrenceKey: string; startsAt: Date; endsAt: Date };

type ZonedParts = { year: number; month: number; day: number; hour: number; minute: number };
const DATE = /^\\d{4}-\\d{2}-\\d{2}$/;
const TIME = /^(?:[01]\\d|2[0-3]):[0-5]\\d$/;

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

/** Ambiguous fall-back wall times use the earlier instant; nonexistent spring-forward
 * times are skipped rather than silently shifted. */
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
  if (!["daily", "weekly", "monthly"].includes(input.recurrence)) return "invalid_recurrence" as const;
  if (!TIME.test(input.localStartTime)) return "invalid_local_time" as const;
  if (!Number.isInteger(input.durationMinutes) || input.durationMinutes < 5 || input.durationMinutes > 10080) return "invalid_duration" as const;
  if (!parseDate(input.startsOn) || (input.endsOn !== null && !parseDate(input.endsOn))) return "invalid_date" as const;
  if (input.endsOn && input.endsOn < input.startsOn) return "invalid_date_range" as const;
  if (!Array.isArray(input.daysOfWeek) || input.daysOfWeek.some((day) => !Number.isInteger(day) || day < 0 || day > 6)
    || new Set(input.daysOfWeek).size !== input.daysOfWeek.length) return "invalid_weekdays" as const;
  if (input.recurrence === "weekly" && input.daysOfWeek.length === 0) return "weekdays_required" as const;
  if (input.recurrence === "monthly") {
    const mode = input.monthlyMode ?? "day_of_month";
    const interval = input.monthInterval ?? 1;
    if (!Number.isInteger(interval) || interval < 1 || interval > 12) return "invalid_month_interval" as const;
    if (mode === "day_of_month") {
      if (!Number.isInteger(input.dayOfMonth) || Number(input.dayOfMonth) < 1 || Number(input.dayOfMonth) > 31) return "invalid_day_of_month" as const;
      if (input.monthEndPolicy !== "skip" && input.monthEndPolicy !== "last_day") return "invalid_month_end_policy" as const;
    } else if (mode === "last_day") {
      // No additional calendar fields are needed.
    } else if (mode === "nth_weekday") {
      if (!Number.isInteger(input.weekday) || Number(input.weekday) < 0 || Number(input.weekday) > 6) return "invalid_month_weekday" as const;
      if (!Number.isInteger(input.weekOrdinal) || ![1, 2, 3, 4, -1].includes(Number(input.weekOrdinal))) return "invalid_week_ordinal" as const;
    } else return "invalid_monthly_mode" as const;
  }
  return null;
}

function addCalendarDays(date: { year: number; month: number; day: number }, days: number) {
  const next = new Date(Date.UTC(date.year, date.month - 1, date.day + days));
  return { year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate() };
}
function dateKey(date: { year: number; month: number; day: number }) {
  return [date.year, String(date.month).padStart(2, "0"), String(date.day).padStart(2, "0")].join("-");
}
function daysInMonth(year: number, month: number) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}
function matchesMonthlyDate(input: MaintenanceScheduleInput, date: { year: number; month: number; day: number }, anchor: { year: number; month: number; day: number }) {
  const interval = input.monthInterval ?? 1;
  const monthDistance = (date.year - anchor.year) * 12 + date.month - anchor.month;
  if (monthDistance < 0 || monthDistance % interval !== 0) return false;
  const lastDay = daysInMonth(date.year, date.month);
  const mode = input.monthlyMode ?? "day_of_month";
  if (mode === "last_day") return date.day === lastDay;
  if (mode === "day_of_month") {
    const requested = input.dayOfMonth ?? anchor.day;
    const effective = requested <= lastDay ? requested : input.monthEndPolicy === "last_day" ? lastDay : -1;
    return date.day === effective;
  }
  const weekday = new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay();
  if (weekday !== input.weekday) return false;
  if (input.weekOrdinal === -1) return date.day + 7 > lastDay;
  return Math.ceil(date.day / 7) === input.weekOrdinal;
}

export function buildMaintenanceOccurrences(input: MaintenanceScheduleInput, now: Date, horizonDays = 45): MaintenanceOccurrence[] {
  if (validateMaintenanceRecurrence(input) || !Number.isFinite(now.getTime())) return [];
  const todayParts = zonedParts(now, input.timezone);
  const today = { year: todayParts.year, month: todayParts.month, day: todayParts.day };
  const startsOn = parseDate(input.startsOn)!;
  const from = dateKey(startsOn) > dateKey(today) ? startsOn : today;
  const anchor = { year: startsOn.year, month: startsOn.month, day: startsOn.day };
  const horizonEnd = dateKey(addCalendarDays(today, Math.min(90, Math.max(1, horizonDays))));
  const output: MaintenanceOccurrence[] = [];
  for (let date = from; dateKey(date) <= horizonEnd; date = addCalendarDays(date, 1)) {
    const key = dateKey(date);
    if (input.endsOn && key > input.endsOn) break;
    const weekday = new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay();
    if (input.recurrence === "weekly" && !input.daysOfWeek.includes(weekday)) continue;
    if (input.recurrence === "monthly" && !matchesMonthlyDate(input, date, anchor)) continue;
    const [hour = 0, minute = 0] = input.localStartTime.split(":").map(Number);
    const startsAt = resolveZonedLocalTime({ ...date, hour, minute }, input.timezone);
    if (!startsAt) continue;
    const endsAt = new Date(startsAt.getTime() + input.durationMinutes * 60_000);
    if (endsAt <= now) continue;
    output.push({ occurrenceKey: key + "T" + input.localStartTime, startsAt, endsAt });
  }
  return output;
}
