ALTER TABLE workout_sessions ADD COLUMN client_uuid TEXT;
--> statement-breakpoint
CREATE UNIQUE INDEX `workout_sessions_client_uuid_unique` ON `workout_sessions` (`client_uuid`);
