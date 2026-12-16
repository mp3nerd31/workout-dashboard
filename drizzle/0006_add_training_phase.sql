CREATE TABLE `training_settings` (
  `id` integer PRIMARY KEY NOT NULL,
  `phase` text DEFAULT 'cut' NOT NULL,
  `updated_at` integer NOT NULL
);
