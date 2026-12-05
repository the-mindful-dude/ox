import { and, asc, eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { workspaceMonitorMaintenanceSchedules, workspaceMonitorMaintenanceOccurrences } from "@/lib/db/schema";
import { buildMaintenanceOccurrences, type MaintenanceScheduleInput } from "@/lib/agent/maintenance-recurrence";

export async function materializeRecurringMaintenanceOccurrences(input: { scheduleId?: string; limit?: number } = {}) {
  const db = getDb();
  const limit = Math.max(1, Math.min(input.limit ?? 50, 100));
  const schedules = await db.select().from(workspaceMonitorMaintenanceSchedules)
    .where(and(eq(workspaceMonitorMaintenanceSchedules.enabled, true),
      ...(input.scheduleId ? [eq(workspaceMonitorMaintenanceSchedules.id, input.scheduleId)] : [])))
    .orderBy(sql`${workspaceMonitorMaintenanceSchedules.lastMaterializedAt} ASC NULLS FIRST`, asc(workspaceMonitorMaintenanceSchedules.createdAt)).limit(limit);
  let inserted = 0;
  for (const schedule of schedules) {
    const config: MaintenanceScheduleInput = {
      timezone: schedule.timezone,
      recurrence: schedule.recurrence as "daily" | "weekly" | "monthly",
      daysOfWeek: schedule.daysOfWeek,
      monthlyMode: schedule.monthlyMode as "day_of_month" | "last_day" | "nth_weekday",
      dayOfMonth: schedule.dayOfMonth,
      monthEndPolicy: schedule.monthEndPolicy as "skip" | "last_day",
      weekday: schedule.weekday,
      weekOrdinal: schedule.weekOrdinal,
      monthInterval: schedule.monthInterval,
      localStartTime: schedule.localStartTime,
      durationMinutes: schedule.durationMinutes,
      startsOn: schedule.startsOn,
      endsOn: schedule.endsOn,
    };
    const occurrences = buildMaintenanceOccurrences(config, new Date(), 45);
    if (!occurrences.length) {
      await db.update(workspaceMonitorMaintenanceSchedules)
        .set({ lastMaterializedAt: new Date() })
        .where(and(
          eq(workspaceMonitorMaintenanceSchedules.workspaceId, schedule.workspaceId),
          eq(workspaceMonitorMaintenanceSchedules.id, schedule.id),
        ));
      continue;
    }
    const rows = await db.insert(workspaceMonitorMaintenanceOccurrences).values(occurrences.map((occurrence) => ({
      workspaceId: schedule.workspaceId,
      scheduleId: schedule.id,
      occurrenceKey: occurrence.occurrenceKey,
      startsAt: occurrence.startsAt,
      endsAt: occurrence.endsAt,
    }))).onConflictDoNothing().returning({ id: workspaceMonitorMaintenanceOccurrences.id });
    inserted += rows.length;
    await db.update(workspaceMonitorMaintenanceSchedules)
      .set({ lastMaterializedAt: new Date() })
      .where(and(
        eq(workspaceMonitorMaintenanceSchedules.workspaceId, schedule.workspaceId),
        eq(workspaceMonitorMaintenanceSchedules.id, schedule.id),
      ));
  }
  const expired = await db.execute(sql`WITH expired AS (
    SELECT id FROM workspace_monitor_maintenance_occurrences
    WHERE ends_at < now() - interval '90 days'
    ORDER BY ends_at ASC LIMIT 2000
  )
  DELETE FROM workspace_monitor_maintenance_occurrences occurrence
  USING expired WHERE occurrence.id = expired.id
  RETURNING occurrence.id`);
  const occurrencesPruned = (expired as unknown as { rows?: unknown[] }).rows?.length ?? 0;
  return { schedulesChecked: schedules.length, occurrencesInserted: inserted, occurrencesPruned };
}
