import { integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const workoutSessions = sqliteTable("workout_sessions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  dayNumber: integer("day_number").notNull(),
  weekStart: text("week_start").notNull(),
  sessionDate: text("session_date").notNull(),
  status: text("status", { enum: ["active", "completed", "abandoned"] })
    .notNull()
    .default("active"),
  startedAt: integer("started_at", { mode: "timestamp_ms" }),
  elapsedSeconds: integer("elapsed_seconds").notNull().default(0),
  exerciseData: text("exercise_data").notNull(),
  clientRevision: integer("client_revision").notNull().default(0),
  // Client-generated id for the draft that created this row, so a retried
  // offline start is idempotent. Null for rows created before 0009 and for
  // assistant-recorded sessions.
  clientUuid: text("client_uuid"),
  completedAt: integer("completed_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  uniqueIndex("workout_sessions_client_uuid_unique").on(table.clientUuid),
]);

export const weeklyStatus = sqliteTable("weekly_status", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  weekStart: text("week_start").notNull().unique(),
  // Legacy hand-maintained list. No longer read or written since 0010; kept
  // only so a rollback to an older build still finds the column.
  completedDays: text("completed_days").notNull().default("[]"),
  // Manual "completed this week" overrides keyed by day number:
  // {"3": {"completed": false, "at": <ms>}}. See weekCompletedDays in actions.ts.
  dayOverrides: text("day_overrides").notNull().default("{}"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const dayNotes = sqliteTable("day_notes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  dayNumber: integer("day_number").notNull().unique(),
  note: text("note").notNull().default(""),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const exerciseNotes = sqliteTable("exercise_notes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  dayNumber: integer("day_number").notNull(),
  exerciseName: text("exercise_name").notNull(),
  note: text("note").notNull().default(""),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  uniqueIndex("exercise_notes_day_exercise_unique").on(table.dayNumber, table.exerciseName),
]);

export const trainingSettings = sqliteTable("training_settings", {
  id: integer("id").primaryKey(),
  phase: text("phase", { enum: ["cut", "maintain", "build"] }).notNull().default("cut"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const cardioSessions = sqliteTable("cardio_sessions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  externalId: text("external_id").notNull(),
  startedAt: text("started_at").notNull(),
  localDate: text("local_date").notNull(),
  weekKey: text("week_key").notNull(),
  durationMin: integer("duration_min").notNull(),
  kcal: integer("kcal").notNull(),
  avgHr: integer("avg_hr"),
  classification: text("classification", { enum: ["protocol", "break_walk", "ignored"] })
    .notNull()
    .default("break_walk"),
  classificationReason: text("classification_reason").notNull().default(""),
  isManualOverride: integer("is_manual_override").notNull().default(0),
  needsReview: integer("needs_review").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  uniqueIndex("cardio_sessions_external_id_unique").on(table.externalId),
]);

export const cardioWeeksMeta = sqliteTable("cardio_weeks_meta", {
  weekKey: text("week_key").primaryKey(),
  mode: text("mode", { enum: ["standard", "baseline"] }).notNull().default("standard"),
  targetMin: integer("target_min").notNull().default(120),
});

export const bodyWeightLogs = sqliteTable("body_weight_logs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  logDate: text("log_date").notNull(),
  weightLb: integer("weight_lb_x10").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  uniqueIndex("body_weight_logs_date_unique").on(table.logDate),
]);
