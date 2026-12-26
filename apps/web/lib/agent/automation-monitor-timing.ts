export function elapsedMilliseconds(start: Date | null, end: Date | null) {
  if (!(start instanceof Date) || !(end instanceof Date)
    || !Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) return null;
  return Math.max(0, end.getTime() - start.getTime());
}
