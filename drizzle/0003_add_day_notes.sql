CREATE TABLE `day_notes` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `day_number` integer NOT NULL,
  `note` text DEFAULT '' NOT NULL,
  `updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `day_notes_day_number_unique` ON `day_notes` (`day_number`);
