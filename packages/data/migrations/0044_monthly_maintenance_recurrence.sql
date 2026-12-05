-- Extend the maintenance calendar model with monthly and ordinal-weekday rules.
ALTER TABLE workspace_monitor_maintenance_schedules
  DROP CONSTRAINT IF EXISTS workspace_monitor_maintenance_schedules_recurrence_check;

ALTER TABLE workspace_monitor_maintenance_schedules
  ADD CONSTRAINT workspace_monitor_maintenance_schedules_recurrence_check
    CHECK (recurrence IN ('daily','weekly','monthly')),
  ADD COLUMN monthly_mode text NOT NULL DEFAULT 'day_of_month'
    CHECK (monthly_mode IN ('day_of_month','last_day','nth_weekday')),
  ADD COLUMN day_of_month integer,
  ADD COLUMN month_end_policy text NOT NULL DEFAULT 'skip'
    CHECK (month_end_policy IN ('skip','last_day')),
  ADD COLUMN weekday integer CHECK (weekday BETWEEN 0 AND 6),
  ADD COLUMN week_ordinal integer CHECK (week_ordinal IN (-1,1,2,3,4)),
  ADD COLUMN month_interval integer NOT NULL DEFAULT 1 CHECK (month_interval BETWEEN 1 AND 12),
  ADD CONSTRAINT workspace_monitor_maintenance_schedules_monthly_rule_check CHECK (
    recurrence <> 'monthly'
    OR (monthly_mode = 'day_of_month' AND day_of_month IS NOT NULL AND day_of_month BETWEEN 1 AND 31 AND weekday IS NULL AND week_ordinal IS NULL)
    OR (monthly_mode = 'last_day' AND day_of_month IS NULL AND weekday IS NULL AND week_ordinal IS NULL)
    OR (monthly_mode = 'nth_weekday' AND day_of_month IS NULL AND weekday IS NOT NULL AND weekday BETWEEN 0 AND 6 AND week_ordinal IS NOT NULL AND week_ordinal IN (-1,1,2,3,4))
  );
