-- "Completed this week" is now derived from completed workout_sessions plus
-- explicit manual overrides ({"<day>": {"completed": bool, "at": ms}}).
-- Backfill: every day in the legacy completed_days array becomes a manual
-- "completed" override, and every day with a completed session that the
-- array did NOT show becomes a manual "not completed" override, both stamped
-- with the row's updated_at — so each existing week displays exactly what it
-- displayed before. completed_days is kept (no longer read) for rollback.
ALTER TABLE weekly_status ADD COLUMN day_overrides TEXT NOT NULL DEFAULT '{}';
--> statement-breakpoint
UPDATE weekly_status SET day_overrides = (
  SELECT COALESCE(json_group_object(CAST(d AS TEXT), json_object('completed', json(c), 'at', weekly_status.updated_at)), '{}')
  FROM (
    SELECT DISTINCT j.value AS d, 'true' AS c
    FROM json_each(CASE WHEN json_valid(weekly_status.completed_days) THEN CASE WHEN json_type(weekly_status.completed_days) = 'array' THEN weekly_status.completed_days ELSE '[]' END ELSE '[]' END) AS j
    WHERE j.type = 'integer' AND j.value BETWEEN 1 AND 6
    UNION
    SELECT DISTINCT s.day_number AS d, 'false' AS c
    FROM workout_sessions s
    WHERE s.week_start = weekly_status.week_start
      AND s.status = 'completed'
      AND s.day_number NOT IN (
        SELECT j2.value
        FROM json_each(CASE WHEN json_valid(weekly_status.completed_days) THEN CASE WHEN json_type(weekly_status.completed_days) = 'array' THEN weekly_status.completed_days ELSE '[]' END ELSE '[]' END) AS j2
        WHERE j2.type = 'integer'
      )
  )
);
