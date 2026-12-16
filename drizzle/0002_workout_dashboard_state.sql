CREATE TABLE workout_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  day_number INTEGER NOT NULL,
  week_start TEXT NOT NULL,
  session_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  started_at INTEGER,
  elapsed_seconds INTEGER NOT NULL DEFAULT 0,
  exercise_data TEXT NOT NULL,
  completed_at INTEGER,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX workout_sessions_status_idx ON workout_sessions(status);
--> statement-breakpoint
CREATE INDEX workout_sessions_week_idx ON workout_sessions(week_start);
--> statement-breakpoint
CREATE TABLE weekly_status (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  week_start TEXT NOT NULL UNIQUE,
  completed_days TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL
);