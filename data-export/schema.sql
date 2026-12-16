CREATE TABLE IF NOT EXISTS "__drizzle_migrations" (
			id SERIAL PRIMARY KEY,
			hash text NOT NULL,
			created_at numeric
		);
CREATE TABLE sqlite_sequence(name,seq);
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
, client_revision INTEGER NOT NULL DEFAULT 0, client_uuid TEXT);
CREATE INDEX workout_sessions_status_idx ON workout_sessions(status);
CREATE INDEX workout_sessions_week_idx ON workout_sessions(week_start);
CREATE TABLE weekly_status (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  week_start TEXT NOT NULL UNIQUE,
  completed_days TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL
, day_overrides TEXT NOT NULL DEFAULT '{}');
CREATE TABLE `day_notes` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `day_number` integer NOT NULL,
  `note` text DEFAULT '' NOT NULL,
  `updated_at` integer NOT NULL
);
CREATE UNIQUE INDEX `day_notes_day_number_unique` ON `day_notes` (`day_number`);
CREATE TABLE `exercise_notes` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `day_number` integer NOT NULL,
  `exercise_name` text NOT NULL,
  `note` text DEFAULT '' NOT NULL,
  `updated_at` integer NOT NULL
);
CREATE UNIQUE INDEX `exercise_notes_day_exercise_unique` ON `exercise_notes` (`day_number`,`exercise_name`);
CREATE TABLE `body_weight_logs` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `log_date` text NOT NULL,
  `weight_lb_x10` integer NOT NULL,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL
);
CREATE UNIQUE INDEX `body_weight_logs_date_unique` ON `body_weight_logs` (`log_date`);
CREATE TABLE `training_settings` (
  `id` integer PRIMARY KEY NOT NULL,
  `phase` text DEFAULT 'cut' NOT NULL,
  `updated_at` integer NOT NULL
);
CREATE TABLE `cardio_sessions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`external_id` text NOT NULL,
	`started_at` text NOT NULL,
	`local_date` text NOT NULL,
	`week_key` text NOT NULL,
	`duration_min` integer NOT NULL,
	`kcal` integer NOT NULL,
	`avg_hr` integer,
	`classification` text DEFAULT 'break_walk' NOT NULL,
	`classification_reason` text DEFAULT '' NOT NULL,
	`is_manual_override` integer DEFAULT 0 NOT NULL,
	`needs_review` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
CREATE UNIQUE INDEX `cardio_sessions_external_id_unique` ON `cardio_sessions` (`external_id`);
CREATE TABLE `cardio_weeks_meta` (
	`week_key` text PRIMARY KEY NOT NULL,
	`mode` text DEFAULT 'standard' NOT NULL,
	`target_min` integer DEFAULT 120 NOT NULL
);
CREATE UNIQUE INDEX `workout_sessions_client_uuid_unique` ON `workout_sessions` (`client_uuid`);
