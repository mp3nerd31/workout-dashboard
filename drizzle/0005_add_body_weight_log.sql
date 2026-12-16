CREATE TABLE `body_weight_logs` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `log_date` text NOT NULL,
  `weight_lb_x10` integer NOT NULL,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `body_weight_logs_date_unique` ON `body_weight_logs` (`log_date`);
