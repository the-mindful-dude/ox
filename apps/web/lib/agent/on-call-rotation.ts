export function getCurrentOnCallMember(input: {
  startsAt: Date;
  intervalMinutes: number;
  now: Date;
  members: Array<{ userId: string; position: number }>;
}): string | null {
  if (!Number.isInteger(input.intervalMinutes) || input.intervalMinutes < 60 || input.intervalMinutes > 10_080) return null;
  if (!Number.isFinite(input.startsAt.getTime()) || !Number.isFinite(input.now.getTime()) || input.now.getTime() < input.startsAt.getTime()) return null;
  const members = [...input.members].sort((a, b) => a.position - b.position);
  if (!members.length || members.some((member) => !member.userId || !Number.isInteger(member.position) || member.position < 1)) return null;
  const intervalMs = input.intervalMinutes * 60_000;
  const slot = Math.floor((input.now.getTime() - input.startsAt.getTime()) / intervalMs);
  return members[slot % members.length]?.userId ?? null;
}
