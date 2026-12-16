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
--> statement-breakpoint
CREATE UNIQUE INDEX `cardio_sessions_external_id_unique` ON `cardio_sessions` (`external_id`);
--> statement-breakpoint
CREATE TABLE `cardio_weeks_meta` (
	`week_key` text PRIMARY KEY NOT NULL,
	`mode` text DEFAULT 'standard' NOT NULL,
	`target_min` integer DEFAULT 120 NOT NULL
);
