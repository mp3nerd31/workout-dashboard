CREATE TABLE `exercise_notes` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `day_number` integer NOT NULL,
  `exercise_name` text NOT NULL,
  `note` text DEFAULT '' NOT NULL,
  `updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `exercise_notes_day_exercise_unique` ON `exercise_notes` (`day_number`,`exercise_name`);
