-- One-time seed of the inaugural cardio week (Oct 11–17, 2026), previously
-- inserted by ensureCardioSeed on every getCardio/syncHealthKitWalks call.
-- Classifications were confirmed by the user on 2026-10-16, so they are
-- sticky manual overrides. INSERT OR IGNORE makes this a no-op on databases
-- where the read-path seed already ran.
INSERT OR IGNORE INTO cardio_weeks_meta (week_key, mode, target_min) VALUES ('2026-10-11', 'baseline', 120);
--> statement-breakpoint
INSERT OR IGNORE INTO cardio_sessions (external_id, started_at, local_date, week_key, duration_min, kcal, avg_hr, classification, classification_reason, is_manual_override, needs_review, created_at, updated_at) VALUES
  ('hk-seed-2026-10-11-protocol', '2026-10-11T13:52:00', '2026-10-11', '2026-10-11', 15, 153, NULL, 'protocol', '10.2 kcal/min · confirmed protocol session', 1, 0, CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('hk-seed-2026-10-12-protocol', '2026-10-12T17:00:00', '2026-10-12', '2026-10-11', 45, 433, NULL, 'protocol', '9.6 kcal/min · confirmed protocol session', 1, 0, CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('hk-seed-2026-10-16-protocol', '2026-10-16T15:15:00', '2026-10-16', '2026-10-11', 35, 398, NULL, 'protocol', '11.4 kcal/min · confirmed protocol session', 1, 0, CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('hk-seed-2026-10-12-breakwalk', '2026-10-12T15:37:00', '2026-10-12', '2026-10-11', 42, 181, NULL, 'break_walk', '4.3 kcal/min · confirmed break walk', 1, 0, CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('hk-seed-2026-10-13-breakwalk', '2026-10-13T22:43:00', '2026-10-13', '2026-10-11', 31, 157, NULL, 'break_walk', '5.1 kcal/min · confirmed break walk', 1, 0, CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('hk-seed-2026-10-14-breakwalk', '2026-10-14T22:24:00', '2026-10-14', '2026-10-11', 35, 186, NULL, 'break_walk', '5.3 kcal/min · confirmed break walk', 1, 0, CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('hk-seed-2026-10-15-breakwalk', '2026-10-15T22:11:00', '2026-10-15', '2026-10-11', 34, 257, NULL, 'break_walk', '7.6 kcal/min · confirmed break walk', 1, 0, CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000);
