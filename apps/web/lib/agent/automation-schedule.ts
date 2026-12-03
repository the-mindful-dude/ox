const FIELD_RANGES = [[0,59],[0,23],[1,31],[1,12],[0,7]] as const;
type FieldRange = readonly [number, number];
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
    formatter = new Intl.DateTimeFormat("en-US", { timeZone: timezone, minute: "numeric", hour: "numeric", day: "numeric", month: "numeric", weekday: "short", hourCycle: "h23" });
    if (formatterCache.size >= 64) formatterCache.delete(formatterCache.keys().next().value!);
    formatterCache.set(timezone, formatter);
  }
  return formatter;
}
function localParts(date: Date, timezone: string) {
  const parts = formatterFor(timezone).formatToParts(date);
  const get = (key: string) => parts.find((part) => part.type === key)?.value ?? "";
  return { minute: Number(get("minute")), hour: Number(get("hour")), day: Number(get("day")), month: Number(get("month")), weekday: ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"].indexOf(get("weekday")) };
}
export function isValidCronExpression(expression: string): boolean {
  if (!/^\\S+(?:\\s+\\S+){4}$/.test(expression)) return false;
  const fields = expression.trim().split(/\\s+/);
  return fields.length === 5 && fields.every((field, index) => { const range = FIELD_RANGES[index]; return range ? parseField(field, range) !== null : false; });
}
export function isCronScheduleMatch(expression: string, timezone: string, instant: Date): boolean {
  if (!Number.isFinite(instant.getTime()) || !/^\S+(?:\s+\S+){4}$/.test(expression)) return false;
  try { formatterFor(timezone).format(instant); } catch { return false; }
  const fields = expression.trim().split(/\s+/), parsed = fields.map((field, index) => { const range = FIELD_RANGES[index]; return range ? parseField(field, range) : null; });
  if (parsed.some((field) => field === null)) return false;
  const local = localParts(instant, timezone), day = parsed[2]!.has(local.day);
  const weekday = parsed[4]!.has(local.weekday) || (local.weekday === 0 && parsed[4]!.has(7));
  const calendar = fields[2] === "*" ? weekday : fields[4] === "*" ? day : day || weekday;
  return parsed[0]!.has(local.minute) && parsed[1]!.has(local.hour) && parsed[3]!.has(local.month) && calendar;
}
export function latestDueCronSlot(input: { expression: string; timezone: string; after: Date; through: Date; maxLookbackMinutes?: number }): Date | null {
  const { expression, timezone, after, through } = input;
  if (!Number.isFinite(after.getTime()) || !Number.isFinite(through.getTime()) || through <= after) return null;
  const limit = Math.min(10080, Math.max(1, input.maxLookbackMinutes ?? 1440));
  const end = Math.floor(through.getTime() / 60000) * 60000;
  const start = Math.max(Math.floor(after.getTime() / 60000) * 60000 + 60000, end - limit * 60000);
  for (let stamp = end; stamp >= start; stamp -= 60000) { const slot = new Date(stamp); if (isCronScheduleMatch(expression, timezone, slot)) return slot; }
  return null;
}