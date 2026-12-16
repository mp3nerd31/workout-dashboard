import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import * as schema from "./schema";

const statusSchema = z.enum(["active", "completed", "abandoned"]);
const trainingPhaseSchema = z.enum(["cut", "maintain", "build"]);
const sessionSchema = z.object({
  id: z.number(),
  day_number: z.number(),
  week_start: z.string(),
  session_date: z.string(),
  status: statusSchema,
  started_at: z.string().nullable(),
  elapsed_seconds: z.number(),
  exercise_data: z.string(),
  client_revision: z.number(),
  completed_at: z.string().nullable(),
  created_at: z.string(),
});

const dayNoteSchema = z.object({
  day_number: z.number(),
  note: z.string(),
});

const exerciseNoteSchema = z.object({
  day_number: z.number(),
  exercise_name: z.string(),
  note: z.string(),
});

const bodyWeightSchema = z.object({
  id: z.number(),
  log_date: z.string(),
  weight_lb: z.number(),
});

// Protocol cardio only, in chronological order. Both training calendars
// (Command and History) mark these as C1, C2, … in week order; break walks
// and ignored sessions never reach the calendar.
const calendarCardioSchema = z.object({
  id: z.number(),
  started_at: z.string(),
  local_date: z.string(),
  week_key: z.string(),
  duration_min: z.number(),
});

const dashboardResponse = z.object({
  training_phase: trainingPhaseSchema,
  completed_days: z.array(z.number()),
  total_workouts: z.number().int().nonnegative(),
  active_session: sessionSchema.nullable(),
  sessions: z.array(sessionSchema),
  calendar_cardio_sessions: z.array(calendarCardioSchema),
  day_notes: z.array(dayNoteSchema),
  exercise_notes: z.array(exerciseNoteSchema),
  body_weight_logs: z.array(bodyWeightSchema),
});

const loadUnitSchema = z.enum(["lb", "plates", "percent", "level"]);
// RPE is graded on the half-point scale the client offers (6.5, 7.5, 8.5,
// 9.5), so it is any number in range — never an integer-only field. An
// integer-only schema silently rejects every real session the user logs.
const rpeSchema = z.number().min(1).max(10);
const assistantSetSchema = z.object({
  weight: z.string(),
  reps: z.string(),
  confirmed: z.boolean(),
  unit: loadUnitSchema.optional(),
  rpe: rpeSchema.optional(),
  // ISO moment the set was confirmed, when known. Optional and never
  // fabricated server-side: a set recorded after the fact without a known
  // confirmation time stays unstamped rather than claiming "now".
  confirmed_at: z.string().max(40)
    .refine((value) => !Number.isNaN(Date.parse(value)), "confirmed_at must be an ISO timestamp")
    .optional(),
});
const assistantExerciseSchema = z.object({
  name: z.string().min(1).max(200),
  target: z.string().max(300).default("As performed"),
  category: z.enum(["compound", "isolation", "conditioning", "core"]),
  optional: z.boolean().optional(),
  rpe: rpeSchema.optional(),
  sets: z.array(assistantSetSchema).min(1).max(30),
});
const assistantSessionDataSchema = z.object({ exercises: z.array(assistantExerciseSchema).min(1).max(30) });
const progressionPointSchema = z.object({
  session_date: z.string(),
  load: z.number(),
  all_sets_confirmed: z.boolean(),
});
const recordSessionResponse = z.object({ id: z.number(), completed_days: z.array(z.number()) });
const restoreSessionResponse = z.object({ ok: z.literal(true), restored: z.boolean(), session_id: z.number().nullable(), completed_days: z.array(z.number()) });
const weekStatusResponse = z.object({ completed_days: z.array(z.number()), next_day: z.number().nullable(), sessions_completed: z.number() });
const liftProgressionResponse = z.object({ lift_name: z.string(), points: z.array(progressionPointSchema) });
// Every live-path write reports the server's state of the row afterwards.
// On a rejected write (applied:false) the client reconciles from this
// revision/status/data instead of refetching the dashboard and guessing.
const sessionWriteResponse = z.object({
  ok: z.literal(true),
  applied: z.boolean(),
  client_revision: z.number().nullable(),
  status: statusSchema.nullable(),
  exercise_data: z.string().nullable(),
});
type SessionWriteResult = z.infer<typeof sessionWriteResponse>;

function formatSession(row: typeof schema.workoutSessions.$inferSelect) {
  return {
    id: row.id,
    day_number: row.dayNumber,
    week_start: row.weekStart,
    session_date: row.sessionDate,
    status: row.status,
    started_at: row.startedAt?.toISOString() ?? null,
    elapsed_seconds: row.elapsedSeconds,
    exercise_data: row.exerciseData,
    client_revision: row.clientRevision,
    completed_at: row.completedAt?.toISOString() ?? null,
    created_at: row.createdAt.toISOString(),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function storedRpe(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 1 && value <= 10 ? value : null;
}

// Lenient structural validation for session data that already lives in the
// database, or that arrives from the client's completed-session editor (which
// round-trips stored data back). Real sessions carry half-point RPEs and
// other values the strict assistant write schema was never shaped for, and
// validating stored data against it silently refused every edit — the update
// reported "not updated" with no error. Like confirmedSetCounts below, this
// checks only the structure a write actually depends on — an exercises array
// whose sets carry weight, reps, and a confirmed flag — and leaves every
// other field exactly as stored.
//
// The live logger's writes (start/save/complete/abandon/finalize) run the
// same check with allowEmpty: finishing a bonus day where no optional
// movement was logged legitimately sends an empty exercises list.
function validateStoredSessionData(raw: string, options: { allowEmpty?: boolean } = {}): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.exercises)) return null;
  if (parsed.exercises.length < (options.allowEmpty ? 0 : 1) || parsed.exercises.length > 30) return null;
  for (const exercise of parsed.exercises) {
    if (!isRecord(exercise)) return null;
    if (typeof exercise.name !== "string" || exercise.name.length === 0) return null;
    if (!Array.isArray(exercise.sets) || exercise.sets.length < 1 || exercise.sets.length > 30) return null;
    for (const set of exercise.sets) {
      if (!isRecord(set) || typeof set.confirmed !== "boolean") return null;
      if (typeof set.weight !== "string" && typeof set.weight !== "number") return null;
      if (typeof set.reps !== "string" && typeof set.reps !== "number") return null;
    }
  }
  return parsed;
}

// Rejects with an error (not applied:false) so the client keeps its draft
// queued instead of reconciling against a write that can never land.
function assertLiveSessionData(raw: string): void {
  if (!validateStoredSessionData(raw, { allowEmpty: true })) {
    throw new Error("Session data is malformed and was not saved");
  }
}

const storedCategories = ["compound", "isolation", "conditioning", "core"] as const;
const storedUnits = ["lb", "plates", "percent", "level"] as const;

function parseSessionData(raw: string): z.infer<typeof assistantSessionDataSchema> | null {
  const parsed = validateStoredSessionData(raw);
  if (!parsed) return null;
  const exercises = (parsed.exercises as Record<string, unknown>[]).map((exercise) => {
    const sets = (exercise.sets as Record<string, unknown>[]).map((set) => {
      const unit = typeof set.unit === "string" && (storedUnits as readonly string[]).includes(set.unit)
        ? (set.unit as (typeof storedUnits)[number])
        : undefined;
      const rpe = storedRpe(set.rpe);
      // Preserve the confirmation stamp exactly as stored; it is the only
      // record of which day a set inside a multi-day session was done.
      const confirmedAt = set.confirmed === true && typeof set.confirmed_at === "string" && !Number.isNaN(Date.parse(set.confirmed_at))
        ? set.confirmed_at
        : undefined;
      return {
        weight: String(set.weight),
        reps: String(set.reps),
        confirmed: set.confirmed === true,
        ...(unit ? { unit } : {}),
        ...(rpe !== null ? { rpe } : {}),
        ...(confirmedAt ? { confirmed_at: confirmedAt } : {}),
      };
    });
    const category = typeof exercise.category === "string" && (storedCategories as readonly string[]).includes(exercise.category)
      ? (exercise.category as (typeof storedCategories)[number])
      : "isolation";
    const exerciseRpe = storedRpe(exercise.rpe);
    return {
      name: exercise.name as string,
      target: typeof exercise.target === "string" ? exercise.target : "As performed",
      category,
      ...(typeof exercise.optional === "boolean" ? { optional: exercise.optional } : {}),
      ...(exerciseRpe !== null ? { rpe: exerciseRpe } : {}),
      sets,
    };
  });
  return { exercises };
}

function parseExercises(raw: string): z.infer<typeof assistantExerciseSchema>[] {
  return parseSessionData(raw)?.exercises ?? [];
}

// Lenient on purpose: this only measures how much work was logged, and real
// session data carries half-point RPEs that the strict assistant write
// schema (integer RPE) would reject wholesale. Counting must never fail
// just because a stored session predates or exceeds that schema.
function confirmedSetCounts(raw: string): { confirmed: number; total: number } {
  let confirmed = 0;
  let total = 0;
  try {
    const parsed = JSON.parse(raw) as { exercises?: unknown };
    if (!Array.isArray(parsed.exercises)) return { confirmed: 0, total: 0 };
    for (const exercise of parsed.exercises) {
      if (typeof exercise !== "object" || exercise === null) continue;
      const sets = (exercise as { sets?: unknown }).sets;
      if (!Array.isArray(sets)) continue;
      for (const set of sets) {
        total += 1;
        if (typeof set === "object" && set !== null && (set as { confirmed?: unknown }).confirmed === true) confirmed += 1;
      }
    }
  } catch {
    return { confirmed: 0, total: 0 };
  }
  return { confirmed, total };
}

// A session where at least half the logged sets were confirmed is a workout
// that happened, even if it was never formally closed out. Sessions below
// that bar are treated as barely started.
function hasSubstantialWork(raw: string): boolean {
  const { confirmed, total } = confirmedSetCounts(raw);
  return total > 0 && confirmed * 2 >= total;
}

type DayOverride = { completed: boolean; at: number };

function parseDayOverrides(raw: string): Map<number, DayOverride> {
  const overrides = new Map<number, DayOverride>();
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return overrides;
  }
  if (!isRecord(value)) return overrides;
  for (const [key, entry] of Object.entries(value)) {
    const day = Number(key);
    if (!Number.isInteger(day) || day < 1 || day > 6 || !isRecord(entry)) continue;
    if (typeof entry.completed !== "boolean" || typeof entry.at !== "number") continue;
    overrides.set(day, { completed: entry.completed, at: entry.at });
  }
  return overrides;
}

// Single source of truth for "completed this week": a day is complete when
// it has a completed session in the week, unless a manual override
// (toggleDay / resetWeek) is newer than that session's completion. A manual
// "completed" override always shows the day. So a reset week stays reset
// until a session for that day is completed again — exactly what the old
// hand-maintained completed_days array did, without five copies of it.
function completedDaysFrom(sessions: ReadonlyArray<{ dayNumber: number; completedAt: Date | null }>, rawOverrides: string): number[] {
  const latestCompletion = new Map<number, number>();
  for (const session of sessions) {
    const at = session.completedAt?.getTime() ?? 0;
    latestCompletion.set(session.dayNumber, Math.max(latestCompletion.get(session.dayNumber) ?? 0, at));
  }
  const overrides = parseDayOverrides(rawOverrides);
  const days: number[] = [];
  for (let day = 1; day <= 6; day += 1) {
    const sessionAt = latestCompletion.get(day);
    const override = overrides.get(day);
    const completed = override
      ? override.completed || (sessionAt !== undefined && sessionAt > override.at)
      : sessionAt !== undefined;
    if (completed) days.push(day);
  }
  return days;
}

async function weekCompletedDays(db: Db, weekStart: string): Promise<number[]> {
  const [weekRows, sessionRows] = await Promise.all([
    db.select({ dayOverrides: schema.weeklyStatus.dayOverrides }).from(schema.weeklyStatus).where(eq(schema.weeklyStatus.weekStart, weekStart)).limit(1),
    db.select({ dayNumber: schema.workoutSessions.dayNumber, completedAt: schema.workoutSessions.completedAt })
      .from(schema.workoutSessions)
      .where(and(eq(schema.workoutSessions.weekStart, weekStart), eq(schema.workoutSessions.status, "completed"))),
  ]);
  return completedDaysFrom(sessionRows, weekRows[0]?.dayOverrides ?? "{}");
}

// The only writer of weekly_status: one atomic upsert that merges the new
// overrides into the stored object (json_patch), so there is no
// read-modify-write window.
async function setDayOverrides(db: Db, weekStart: string, days: readonly number[], completed: boolean): Promise<void> {
  const now = new Date();
  const patch = JSON.stringify(Object.fromEntries(days.map((day) => [String(day), { completed, at: now.getTime() }])));
  await db.insert(schema.weeklyStatus)
    .values({ weekStart, completedDays: "[]", dayOverrides: patch, updatedAt: now })
    .onConflictDoUpdate({
      target: schema.weeklyStatus.weekStart,
      set: { dayOverrides: sql`json_patch(${schema.weeklyStatus.dayOverrides}, ${patch})`, updatedAt: now },
    });
}

async function rejectedWrite(db: Db, id: number): Promise<SessionWriteResult> {
  const rows = await db.select({
    clientRevision: schema.workoutSessions.clientRevision,
    status: schema.workoutSessions.status,
    exerciseData: schema.workoutSessions.exerciseData,
  }).from(schema.workoutSessions).where(eq(schema.workoutSessions.id, id)).limit(1);
  const row = rows[0];
  return {
    ok: true,
    applied: false,
    client_revision: row?.clientRevision ?? null,
    status: row?.status ?? null,
    exercise_data: row?.exerciseData ?? null,
  };
}

function staleCloseStatement(db: Db, existing: typeof schema.workoutSessions.$inferSelect) {
  const where = and(eq(schema.workoutSessions.id, existing.id), eq(schema.workoutSessions.status, "active"));
  return hasSubstantialWork(existing.exerciseData)
    ? db.update(schema.workoutSessions).set({ status: "completed", completedAt: new Date() }).where(where)
    : db.update(schema.workoutSessions).set({ status: "abandoned" }).where(where);
}

async function sessionByClientUuid(db: Db, clientUuid: string) {
  const rows = await db.select().from(schema.workoutSessions).where(eq(schema.workoutSessions.clientUuid, clientUuid)).limit(1);
  return rows[0] ?? null;
}

/* ── Cardio Protocol ─────────────────────────────────────────────────────
   120 total minutes/week (Sun–Sat) at ~130 bpm. Treadmill incline walk,
   3 mph, incline as the dial. Minutes are the score; break walks never
   bank minutes. Sessions arrive from Apple Health via Muse's sync
   (syncHealthKitWalks) — there is no manual-entry path by design. The
   only in-app manual control is reclassification, and manual overrides
   are sticky: re-syncs never overwrite them. */

const cardioClassificationSchema = z.enum(["protocol", "break_walk", "ignored"]);
const cardioModeSchema = z.enum(["standard", "baseline"]);

const cardioSessionSchema = z.object({
  id: z.number(),
  external_id: z.string(),
  started_at: z.string(),
  local_date: z.string(),
  week_key: z.string(),
  duration_min: z.number(),
  kcal: z.number(),
  avg_hr: z.number().nullable(),
  classification: cardioClassificationSchema,
  classification_reason: z.string(),
  is_manual_override: z.boolean(),
  needs_review: z.boolean(),
});

const cardioWeekSummarySchema = z.object({
  week_key: z.string(),
  mode: cardioModeSchema,
  target_min: z.number(),
  banked_min: z.number(),
  is_current: z.boolean(),
});

const cardioDashboardResponse = z.object({
  current_week_key: z.string(),
  selected_week_key: z.string(),
  mode: cardioModeSchema,
  target_min: z.number(),
  banked_min: z.number(),
  streak: z.number(),
  current_week_hit: z.boolean(),
  protocol_sessions: z.array(cardioSessionSchema),
  review_sessions: z.array(cardioSessionSchema),
  break_walk_count: z.number(),
  break_walk_min: z.number(),
  history: z.array(cardioWeekSummarySchema),
});

const syncWalksResponse = z.object({
  inserted: z.number(),
  updated: z.number(),
  skipped_manual: z.number(),
  total: z.number(),
});

function cardioWeekKeyFor(localDate: string): string {
  const date = new Date(`${localDate}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - date.getUTCDay());
  return date.toISOString().slice(0, 10);
}

function shiftWeekKey(weekKey: string, weeks: number): string {
  const date = new Date(`${weekKey}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + weeks * 7);
  return date.toISOString().slice(0, 10);
}

type CardioClassificationResult = {
  classification: z.infer<typeof cardioClassificationSchema>;
  reason: string;
  needsReview: boolean;
};

function classifyWalk(durationMin: number, kcal: number, avgHr: number | null): CardioClassificationResult {
  const kcalPerMin = durationMin > 0 ? kcal / durationMin : 0;
  const rate = kcalPerMin.toFixed(1);
  if (durationMin < 10) {
    return { classification: "ignored", reason: `Under the 10 min floor · ${rate} kcal/min`, needsReview: false };
  }
  if (avgHr !== null) {
    if (avgHr >= 120) return { classification: "protocol", reason: `Avg HR ${avgHr} bpm · at protocol intensity`, needsReview: false };
    if (avgHr < 115) return { classification: "break_walk", reason: `Avg HR ${avgHr} bpm · below protocol intensity`, needsReview: false };
    return kcalPerMin >= 9.0
      ? { classification: "protocol", reason: `Avg HR ${avgHr} bpm grey zone · ${rate} kcal/min tiebreak`, needsReview: true }
      : { classification: "break_walk", reason: `Avg HR ${avgHr} bpm grey zone · ${rate} kcal/min tiebreak`, needsReview: true };
  }
  if (kcalPerMin >= 9.0) return { classification: "protocol", reason: `${rate} kcal/min · protocol burn rate`, needsReview: false };
  if (kcalPerMin >= 8.2) return { classification: "break_walk", reason: `${rate} kcal/min · borderline, just under protocol rate`, needsReview: true };
  return { classification: "break_walk", reason: `${rate} kcal/min · break-walk rate`, needsReview: false };
}

function formatCardioSession(row: typeof schema.cardioSessions.$inferSelect): z.infer<typeof cardioSessionSchema> {
  return {
    id: row.id,
    external_id: row.externalId,
    started_at: row.startedAt,
    local_date: row.localDate,
    week_key: row.weekKey,
    duration_min: row.durationMin,
    kcal: row.kcal,
    avg_hr: row.avgHr,
    classification: row.classification,
    classification_reason: row.classificationReason,
    is_manual_override: row.isManualOverride === 1,
    needs_review: row.needsReview === 1,
  };
}

// The inaugural baseline week (Oct 11–17, 2026) and its confirmed sessions
// are seeded once by drizzle/0011_seed_cardio_baseline_week.sql.

function getDb(ctx: Ctx) {
  return ctx.db<typeof schema>();
}
type Db = ReturnType<typeof getDb>;

export const Actions = {
  getDashboard: defineAction({
    description: "Loads the full workout dashboard for a week: training phase, completed days, active session, all sessions, notes, and body-weight logs.",
    request: z.object({ weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }),
    response: dashboardResponse,
    async handler(ctx, args): Promise<z.infer<typeof dashboardResponse>> {
      const db = ctx.db<typeof schema>();
      // The full session history, not a recent window: History, the
      // calendar, streaks, progression charts, lastWeight and the paused
      // bench e1RM seed are all computed client-side from this list.
      const [settingRows, completedDays, activeRows, sessionRows, totalWorkoutRows, noteRows, exerciseNoteRows, bodyWeightRows, calendarCardioRows] = await Promise.all([
        db.select().from(schema.trainingSettings).where(eq(schema.trainingSettings.id, 1)).limit(1),
        weekCompletedDays(db, args.weekStart),
        // Latest session date first: a late-synced offline start for an
        // earlier day never displaces today's active workout.
        db.select().from(schema.workoutSessions).where(eq(schema.workoutSessions.status, "active")).orderBy(desc(schema.workoutSessions.sessionDate), desc(schema.workoutSessions.id)).limit(1),
        db.select().from(schema.workoutSessions).orderBy(desc(schema.workoutSessions.id)),
        db.select({ count: sql<number>`count(*)` }).from(schema.workoutSessions).where(eq(schema.workoutSessions.status, "completed")),
        db.select().from(schema.dayNotes).orderBy(schema.dayNotes.dayNumber),
        db.select().from(schema.exerciseNotes).orderBy(schema.exerciseNotes.dayNumber, schema.exerciseNotes.exerciseName),
        db.select().from(schema.bodyWeightLogs).orderBy(schema.bodyWeightLogs.logDate),
        // Full protocol-cardio history so both calendars can mark C1, C2, …
        // for any month the user navigates to, not just the current week.
        db.select().from(schema.cardioSessions)
          .where(eq(schema.cardioSessions.classification, "protocol"))
          .orderBy(schema.cardioSessions.startedAt, schema.cardioSessions.id),
      ]);
      const active = activeRows[0];
      return {
        training_phase: settingRows[0]?.phase ?? "cut",
        completed_days: completedDays,
        total_workouts: totalWorkoutRows[0]?.count ?? 0,
        active_session: active ? formatSession(active) : null,
        sessions: sessionRows.map(formatSession),
        calendar_cardio_sessions: calendarCardioRows.map((row) => ({
          id: row.id,
          started_at: row.startedAt,
          local_date: row.localDate,
          week_key: row.weekKey,
          duration_min: row.durationMin,
        })),
        day_notes: noteRows.map((row) => ({ day_number: row.dayNumber, note: row.note })),
        exercise_notes: exerciseNoteRows.map((row) => ({ day_number: row.dayNumber, exercise_name: row.exerciseName, note: row.note })),
        body_weight_logs: bodyWeightRows.map((row) => ({ id: row.id, log_date: row.logDate, weight_lb: row.weightLb / 10 })),
      };
    },
  }),

  setTrainingPhase: defineAction({
    description: "Sets the current training phase (cut, maintain, or build).",
    request: z.object({ phase: trainingPhaseSchema }),
    response: z.object({ training_phase: trainingPhaseSchema }),
    async handler(ctx, args): Promise<{ training_phase: z.infer<typeof trainingPhaseSchema> }> {
      const db = ctx.db<typeof schema>();
      const existing = await db.select({ id: schema.trainingSettings.id }).from(schema.trainingSettings).where(eq(schema.trainingSettings.id, 1)).limit(1);
      if (existing[0]) {
        await db.update(schema.trainingSettings).set({ phase: args.phase, updatedAt: new Date() }).where(eq(schema.trainingSettings.id, 1));
      } else {
        await db.insert(schema.trainingSettings).values({ id: 1, phase: args.phase, updatedAt: new Date() });
      }
      ctx.invalidateQueries();
      return { training_phase: args.phase };
    },
  }),

  toggleDay: defineAction({
    description: "Manually marks or unmarks one training day as completed for the given week.",
    request: z.object({
      weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      dayNumber: z.number().int().min(1).max(6),
      completed: z.boolean(),
    }),
    response: z.object({ completed_days: z.array(z.number()) }),
    async handler(ctx, args): Promise<{ completed_days: number[] }> {
      const db = ctx.db<typeof schema>();
      await setDayOverrides(db, args.weekStart, [args.dayNumber], args.completed);
      ctx.invalidateQueries();
      return { completed_days: await weekCompletedDays(db, args.weekStart) };
    },
  }),

  resetWeek: defineAction({
    description: "Clears the completed-day marks for every training day in the given week.",
    request: z.object({ weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      await setDayOverrides(db, args.weekStart, [1, 2, 3, 4, 5, 6], false);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  startSession: defineAction({
    description: "Starts a new active workout session, resuming an existing one for the same day when present and closing out stale earlier sessions.",
    request: z.object({
      weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      sessionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      dayNumber: z.number().int().min(1).max(6),
      exerciseData: z.string().min(2).max(100000),
      clientRevision: z.number().int().min(0).default(1),
      // The client's id for this draft. A retry with the same id always
      // returns the row it created — never a duplicate, never a conflict.
      clientUuid: z.string().min(8).max(100).optional(),
    }),
    response: z.object({ id: z.number(), resumed: z.boolean(), conflict: z.boolean(), client_revision: z.number() }),
    async handler(ctx, args): Promise<{ id: number; resumed: boolean; conflict: boolean; client_revision: number }> {
      const db = ctx.db<typeof schema>();
      assertLiveSessionData(args.exerciseData);
      if (args.clientUuid) {
        const prior = await sessionByClientUuid(db, args.clientUuid);
        if (prior) return { id: prior.id, resumed: true, conflict: false, client_revision: prior.clientRevision };
      }
      const active = await db.select().from(schema.workoutSessions).where(eq(schema.workoutSessions.status, "active")).orderBy(desc(schema.workoutSessions.id));
      const sameDate = active.filter((row) => row.sessionDate === args.sessionDate);
      const sameSession = sameDate.find((row) => row.dayNumber === args.dayNumber);
      if (sameSession) return { id: sameSession.id, resumed: true, conflict: false, client_revision: sameSession.clientRevision };
      const conflicting = sameDate[0];
      if (conflicting) return { id: conflicting.id, resumed: true, conflict: true, client_revision: conflicting.clientRevision };
      // Stale sessions: a workout left open on an earlier day must never
      // trap a new day behind it, but it must not silently vanish either.
      // A mostly-logged workout is closed out as completed — the work
      // happened — and only a barely-started one is set aside as
      // abandoned, where History can still offer to restore it. The
      // close-outs and the new row commit together (one batch). Only
      // earlier days are closed: a late-synced offline start for an earlier
      // day leaves a newer active workout alone.
      const closeStale = active.filter((row) => row.sessionDate < args.sessionDate).map((row) => staleCloseStatement(db, row));
      const insert = db.insert(schema.workoutSessions).values({
        dayNumber: args.dayNumber,
        weekStart: args.weekStart,
        sessionDate: args.sessionDate,
        status: "active",
        startedAt: new Date(),
        elapsedSeconds: 0,
        exerciseData: args.exerciseData,
        clientRevision: args.clientRevision,
        clientUuid: args.clientUuid ?? null,
        createdAt: new Date(),
      }).returning({ id: schema.workoutSessions.id, clientRevision: schema.workoutSessions.clientRevision });
      let inserted: { id: number; clientRevision: number } | undefined;
      try {
        const results = await db.batch([insert, ...closeStale]);
        inserted = results[0][0];
      } catch (error) {
        // A concurrent retry carrying the same client_uuid won the insert.
        const prior = args.clientUuid ? await sessionByClientUuid(db, args.clientUuid) : null;
        if (prior) return { id: prior.id, resumed: true, conflict: false, client_revision: prior.clientRevision };
        throw error;
      }
      if (!inserted) throw new Error("Session could not be started");
      ctx.invalidateQueries();
      return { id: inserted.id, resumed: false, conflict: false, client_revision: inserted.clientRevision };
    },
  }),

  saveSession: defineAction({
    description: "Saves in-progress exercise data and elapsed time for the active session, guarded by the client revision.",
    request: z.object({
      id: z.number().int().positive(),
      exerciseData: z.string().min(2).max(100000),
      elapsedSeconds: z.number().int().min(0),
      clientRevision: z.number().int().min(0).default(0),
    }),
    response: sessionWriteResponse,
    async handler(ctx, args): Promise<SessionWriteResult> {
      const db = ctx.db<typeof schema>();
      assertLiveSessionData(args.exerciseData);
      const updated = await db.update(schema.workoutSessions).set({
        exerciseData: args.exerciseData,
        elapsedSeconds: args.elapsedSeconds,
        clientRevision: args.clientRevision,
      }).where(and(
        eq(schema.workoutSessions.id, args.id),
        eq(schema.workoutSessions.status, "active"),
        lt(schema.workoutSessions.clientRevision, args.clientRevision),
      )).returning({ id: schema.workoutSessions.id });
      if (updated.length === 0) return rejectedWrite(db, args.id);
      ctx.invalidateQueries();
      return { ok: true, applied: true, client_revision: args.clientRevision, status: "active", exercise_data: null };
    },
  }),

  completeSession: defineAction({
    description: "Marks the active session as completed with its final exercise data and elapsed time.",
    request: z.object({
      id: z.number().int().positive(),
      // weekStart/dayNumber are accepted for older clients; the week's
      // completed days are derived from the session row itself.
      weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      dayNumber: z.number().int().min(1).max(6),
      exerciseData: z.string().min(2).max(100000),
      elapsedSeconds: z.number().int().min(0),
      clientRevision: z.number().int().min(0).default(0),
    }),
    response: sessionWriteResponse,
    async handler(ctx, args): Promise<SessionWriteResult> {
      const db = ctx.db<typeof schema>();
      assertLiveSessionData(args.exerciseData);
      const updated = await db.update(schema.workoutSessions).set({
        status: "completed",
        exerciseData: args.exerciseData,
        elapsedSeconds: args.elapsedSeconds,
        clientRevision: args.clientRevision,
        completedAt: new Date(),
      }).where(and(
        eq(schema.workoutSessions.id, args.id),
        eq(schema.workoutSessions.status, "active"),
        lt(schema.workoutSessions.clientRevision, args.clientRevision),
      )).returning({ id: schema.workoutSessions.id });
      if (updated.length === 0) return rejectedWrite(db, args.id);
      ctx.invalidateQueries();
      return { ok: true, applied: true, client_revision: args.clientRevision, status: "completed", exercise_data: null };
    },
  }),

  // Applies a device's final data to a row the server already closed — e.g.
  // a stale session auto-closed by startSession from the server's copy while
  // the phone still held offline sets. Revision-guarded like the live
  // writes: it lands only when the incoming revision is strictly newer.
  finalizeSession: defineAction({
    description: "Applies a device's final data to a session the server already closed, when the incoming revision is newer.",
    request: z.object({
      id: z.number().int().positive(),
      status: z.enum(["completed", "abandoned"]),
      exerciseData: z.string().min(2).max(100000),
      elapsedSeconds: z.number().int().min(0),
      clientRevision: z.number().int().min(1),
    }),
    response: sessionWriteResponse,
    async handler(ctx, args): Promise<SessionWriteResult> {
      const db = ctx.db<typeof schema>();
      assertLiveSessionData(args.exerciseData);
      const updated = await db.update(schema.workoutSessions).set({
        status: args.status,
        exerciseData: args.exerciseData,
        // An already-completed row keeps its recorded duration too: a stale
        // phone draft finalizing late must never overwrite a corrected
        // finish time/length with the draft's stale elapsed clock. Only a
        // row that becomes completed (or abandoned) here takes the device's.
        elapsedSeconds: sql`CASE WHEN ${schema.workoutSessions.status} = 'completed' THEN ${schema.workoutSessions.elapsedSeconds} ELSE ${args.elapsedSeconds} END`,
        clientRevision: args.clientRevision,
        // An already-completed row keeps its completion time; one that
        // becomes completed here is completed now.
        completedAt: args.status === "completed"
          ? sql`CASE WHEN ${schema.workoutSessions.status} = 'completed' AND ${schema.workoutSessions.completedAt} IS NOT NULL THEN ${schema.workoutSessions.completedAt} ELSE ${Date.now()} END`
          : sql`${schema.workoutSessions.completedAt}`,
      }).where(and(
        eq(schema.workoutSessions.id, args.id),
        inArray(schema.workoutSessions.status, ["completed", "abandoned"]),
        lt(schema.workoutSessions.clientRevision, args.clientRevision),
      )).returning({ id: schema.workoutSessions.id });
      if (updated.length === 0) return rejectedWrite(db, args.id);
      ctx.invalidateQueries();
      return { ok: true, applied: true, client_revision: args.clientRevision, status: args.status, exercise_data: null };
    },
  }),

  updateCompletedSession: defineAction({
    description: "Edits the stored exercise data of an already-completed session.",
    request: z.object({
      id: z.number().int().positive(),
      weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      exerciseData: z.string().min(2).max(100000),
    }),
    response: z.object({ ok: z.literal(true), updated: z.boolean(), client_revision: z.number().nullable() }),
    async handler(ctx, args): Promise<{ ok: true; updated: boolean; client_revision: number | null }> {
      const db = ctx.db<typeof schema>();
      // Stored-data validation, not the strict assistant write schema: an
      // edit round-trips the session's real data (half-point RPEs included),
      // and the stored object is written back exactly as supplied so no
      // logged field is stripped or re-graded on the way through.
      const validated = validateStoredSessionData(args.exerciseData);
      if (!validated) return { ok: true, updated: false, client_revision: null };

      const updatedRows = await db.update(schema.workoutSessions)
        .set({
          exerciseData: JSON.stringify(validated),
          clientRevision: sql`${schema.workoutSessions.clientRevision} + 1`,
        })
        .where(and(
          eq(schema.workoutSessions.id, args.id),
          eq(schema.workoutSessions.weekStart, args.weekStart),
          eq(schema.workoutSessions.status, "completed"),
        ))
        .returning({ clientRevision: schema.workoutSessions.clientRevision });
      const updated = updatedRows[0];
      if (updated) ctx.invalidateQueries();
      return { ok: true, updated: Boolean(updated), client_revision: updated?.clientRevision ?? null };
    },
  }),

  updateSessionTiming: defineAction({
    description: "Corrects a completed session's finish time (completed_at) and recorded duration (elapsed_seconds) without touching its logged sets.",
    request: z.object({
      id: z.number().int().positive(),
      weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      completedAt: z.string().max(40)
        .refine((value) => !Number.isNaN(Date.parse(value)), "completedAt must be an ISO timestamp"),
      elapsedSeconds: z.number().int().min(0).max(604800),
    }),
    response: z.object({
      ok: z.literal(true),
      updated: z.boolean(),
      client_revision: z.number().nullable(),
      completed_at: z.string().nullable(),
      elapsed_seconds: z.number().nullable(),
    }),
    async handler(ctx, args): Promise<{ ok: true; updated: boolean; client_revision: number | null; completed_at: string | null; elapsed_seconds: number | null }> {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.workoutSessions).where(eq(schema.workoutSessions.id, args.id)).limit(1);
      const row = rows[0];
      if (!row || row.weekStart !== args.weekStart || row.status !== "completed") {
        return { ok: true, updated: false, client_revision: null, completed_at: null, elapsed_seconds: null };
      }
      const completedAt = new Date(args.completedAt);
      if (row.startedAt && completedAt.getTime() < row.startedAt.getTime()) {
        throw new Error("Finish time can't be before the workout started");
      }
      // Small grace for clock skew between the phone and the server.
      if (completedAt.getTime() > Date.now() + 5 * 60 * 1000) {
        throw new Error("Finish time can't be in the future");
      }
      // The revision bump supersedes any stale phone draft of this session:
      // its next sync reconciles against this row instead of overwriting
      // the corrected timing (finalizeSession also preserves both fields
      // on an already-completed row).
      const updatedRows = await db.update(schema.workoutSessions)
        .set({
          completedAt,
          elapsedSeconds: args.elapsedSeconds,
          clientRevision: sql`${schema.workoutSessions.clientRevision} + 1`,
        })
        .where(and(
          eq(schema.workoutSessions.id, args.id),
          eq(schema.workoutSessions.weekStart, args.weekStart),
          eq(schema.workoutSessions.status, "completed"),
        ))
        .returning({
          clientRevision: schema.workoutSessions.clientRevision,
          completedAt: schema.workoutSessions.completedAt,
          elapsedSeconds: schema.workoutSessions.elapsedSeconds,
        });
      const updated = updatedRows[0];
      if (!updated) return { ok: true, updated: false, client_revision: null, completed_at: null, elapsed_seconds: null };
      ctx.invalidateQueries();
      return {
        ok: true,
        updated: true,
        client_revision: updated.clientRevision,
        completed_at: updated.completedAt?.toISOString() ?? null,
        elapsed_seconds: updated.elapsedSeconds,
      };
    },
  }),

  record_session: defineAction({
    description: "Records a completed workout session on the user's behalf from structured exercise data, preserving each set's confirmed_at ISO timestamp when known.",
    request: z.object({
      week_start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      session_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      day_number: z.number().int().min(1).max(6),
      exercises: z.array(assistantExerciseSchema).min(1).max(30),
      elapsed_seconds: z.number().int().min(0).default(0),
    }),
    response: recordSessionResponse,
    async handler(ctx, args): Promise<z.infer<typeof recordSessionResponse>> {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      const insertedRows = await db.insert(schema.workoutSessions).values({
        dayNumber: args.day_number,
        weekStart: args.week_start,
        sessionDate: args.session_date,
        status: "completed",
        startedAt: null,
        elapsedSeconds: args.elapsed_seconds,
        exerciseData: JSON.stringify({ exercises: args.exercises }),
        completedAt: now,
        createdAt: now,
      }).returning({ id: schema.workoutSessions.id });
      const inserted = insertedRows[0];
      if (!inserted) throw new Error("Session could not be recorded");
      ctx.invalidateQueries();
      return { id: inserted.id, completed_days: await weekCompletedDays(db, args.week_start) };
    },
  }),

  get_week_status: defineAction({
    description: "Returns the completed days, next uncompleted day, and completed-session count for a week.",
    request: z.object({ week_start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }),
    response: weekStatusResponse,
    async handler(ctx, args): Promise<z.infer<typeof weekStatusResponse>> {
      const db = ctx.db<typeof schema>();
      const [completedDays, sessions] = await Promise.all([
        weekCompletedDays(db, args.week_start),
        db.select({ id: schema.workoutSessions.id }).from(schema.workoutSessions).where(and(eq(schema.workoutSessions.weekStart, args.week_start), eq(schema.workoutSessions.status, "completed"))),
      ]);
      const nextDay = [1, 2, 3, 4, 5].find((day) => !completedDays.includes(day)) ?? null;
      return { completed_days: completedDays, next_day: nextDay, sessions_completed: sessions.length };
    },
  }),

  get_lift_progression: defineAction({
    description: "Returns the top confirmed load per completed session for a named lift, oldest to newest.",
    request: z.object({ lift_name: z.string().min(1).max(200) }),
    response: liftProgressionResponse,
    async handler(ctx, args): Promise<z.infer<typeof liftProgressionResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.workoutSessions).where(eq(schema.workoutSessions.status, "completed")).orderBy(schema.workoutSessions.sessionDate, schema.workoutSessions.id).limit(200);
      const needle = args.lift_name.toLowerCase();
      const points: z.infer<typeof progressionPointSchema>[] = [];
      for (const row of rows) {
        const exercise = parseExercises(row.exerciseData).find((item) => item.name.toLowerCase().includes(needle) || needle.includes(item.name.toLowerCase()));
        if (!exercise) continue;
        const confirmedLoads = exercise.sets.filter((set) => set.confirmed).map((set) => Number(set.weight)).filter((value) => Number.isFinite(value));
        if (confirmedLoads.length === 0) continue;
        points.push({
          session_date: row.sessionDate,
          load: Math.max(...confirmedLoads),
          all_sets_confirmed: exercise.sets.every((set) => set.confirmed),
        });
      }
      return { lift_name: args.lift_name, points };
    },
  }),

  logBodyWeight: defineAction({
    description: "Logs or updates the user's body weight for a given date.",
    request: z.object({
      logDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      weightLb: z.number().min(50).max(700),
    }),
    response: z.object({ id: z.number(), log_date: z.string(), weight_lb: z.number() }),
    async handler(ctx, args): Promise<{ id: number; log_date: string; weight_lb: number }> {
      const db = ctx.db<typeof schema>();
      const storedWeight = Math.round(args.weightLb * 10);
      const rows = await db.select({ id: schema.bodyWeightLogs.id })
        .from(schema.bodyWeightLogs)
        .where(eq(schema.bodyWeightLogs.logDate, args.logDate))
        .limit(1);
      let id: number;
      if (rows[0]) {
        id = rows[0].id;
        await db.update(schema.bodyWeightLogs)
          .set({ weightLb: storedWeight, updatedAt: new Date() })
          .where(eq(schema.bodyWeightLogs.id, id));
      } else {
        const inserted = await db.insert(schema.bodyWeightLogs).values({
          logDate: args.logDate,
          weightLb: storedWeight,
          createdAt: new Date(),
          updatedAt: new Date(),
        }).returning({ id: schema.bodyWeightLogs.id });
        const row = inserted[0];
        if (!row) throw new Error("Weight could not be saved");
        id = row.id;
      }
      ctx.invalidateQueries();
      return { id, log_date: args.logDate, weight_lb: storedWeight / 10 };
    },
  }),

  saveExerciseNote: defineAction({
    description: "Saves a note for one exercise on one training day; an empty note deletes the stored note.",
    request: z.object({
      dayNumber: z.number().int().min(1).max(6),
      exerciseName: z.string().min(1).max(200),
      note: z.string().max(500),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      const where = and(eq(schema.exerciseNotes.dayNumber, args.dayNumber), eq(schema.exerciseNotes.exerciseName, args.exerciseName));
      if (args.note.trim().length === 0) {
        // An empty note deletes the stored note for this movement.
        await db.delete(schema.exerciseNotes).where(where);
        ctx.invalidateQueries();
        return { ok: true };
      }
      const rows = await db.select({ id: schema.exerciseNotes.id })
        .from(schema.exerciseNotes)
        .where(where)
        .limit(1);
      if (rows[0]) {
        await db.update(schema.exerciseNotes)
          .set({ note: args.note, updatedAt: new Date() })
          .where(eq(schema.exerciseNotes.id, rows[0].id));
      } else {
        await db.insert(schema.exerciseNotes).values({
          dayNumber: args.dayNumber,
          exerciseName: args.exerciseName,
          note: args.note,
          updatedAt: new Date(),
        });
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  saveDayNote: defineAction({
    description: "Saves the free-text note attached to one training day.",
    request: z.object({
      dayNumber: z.number().int().min(1).max(6),
      note: z.string().max(4000),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      const rows = await db.select({ id: schema.dayNotes.id }).from(schema.dayNotes).where(eq(schema.dayNotes.dayNumber, args.dayNumber)).limit(1);
      if (rows[0]) {
        await db.update(schema.dayNotes).set({ note: args.note, updatedAt: new Date() }).where(eq(schema.dayNotes.dayNumber, args.dayNumber));
      } else {
        await db.insert(schema.dayNotes).values({ dayNumber: args.dayNumber, note: args.note, updatedAt: new Date() });
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  abandonSession: defineAction({
    description: "Discards the active session as abandoned with its final logged data.",
    request: z.object({
      id: z.number().int().positive(),
      exerciseData: z.string().min(2).max(100000),
      elapsedSeconds: z.number().int().min(0),
      clientRevision: z.number().int().min(0).default(0),
    }),
    response: sessionWriteResponse,
    async handler(ctx, args): Promise<SessionWriteResult> {
      const db = ctx.db<typeof schema>();
      assertLiveSessionData(args.exerciseData);
      const updated = await db.update(schema.workoutSessions).set({
        status: "abandoned",
        exerciseData: args.exerciseData,
        elapsedSeconds: args.elapsedSeconds,
        clientRevision: args.clientRevision,
      }).where(and(
        eq(schema.workoutSessions.id, args.id),
        eq(schema.workoutSessions.status, "active"),
        lt(schema.workoutSessions.clientRevision, args.clientRevision),
      )).returning({ id: schema.workoutSessions.id });
      if (updated.length === 0) return rejectedWrite(db, args.id);
      ctx.invalidateQueries();
      return { ok: true, applied: true, client_revision: args.clientRevision, status: "abandoned", exercise_data: null };
    },
  }),

  restoreSession: defineAction({
    description: "Restores an abandoned session that has confirmed logged work back to a completed workout.",
    request: z.object({
      id: z.number().int().positive(),
    }),
    response: restoreSessionResponse,
    async handler(ctx, args): Promise<z.infer<typeof restoreSessionResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.workoutSessions).where(eq(schema.workoutSessions.id, args.id)).limit(1);
      const row = rows[0];
      if (!row) return { ok: true, restored: false, session_id: null, completed_days: [] };
      if (row.status !== "abandoned") return { ok: true, restored: false, session_id: row.id, completed_days: await weekCompletedDays(db, row.weekStart) };
      // Only a session with real logged work can come back as a completed
      // workout; an empty abandoned shell stays discarded. This path is
      // deliberately not gated on the client's revision counter — restoring
      // is exactly the recovery for a session the client can no longer
      // write to — and the revision bump supersedes any stale local copy.
      if (confirmedSetCounts(row.exerciseData).confirmed === 0) {
        return { ok: true, restored: false, session_id: row.id, completed_days: await weekCompletedDays(db, row.weekStart) };
      }
      // One statement: the week's completed days derive from this row.
      const updated = await db.update(schema.workoutSessions).set({
        status: "completed",
        completedAt: new Date(),
        clientRevision: sql`${schema.workoutSessions.clientRevision} + 1`,
      }).where(and(
        eq(schema.workoutSessions.id, args.id),
        eq(schema.workoutSessions.status, "abandoned"),
      )).returning({ id: schema.workoutSessions.id });
      const completedDays = await weekCompletedDays(db, row.weekStart);
      if (!updated[0]) return { ok: true, restored: false, session_id: row.id, completed_days: completedDays };
      ctx.invalidateQueries();
      return { ok: true, restored: true, session_id: row.id, completed_days: completedDays };
    },
  }),

  getCardio: defineAction({
    description: "Loads the cardio protocol dashboard for a week: banked minutes, streak, sessions needing review, and week history.",
    request: z.object({
      weekKey: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      // The device's local date. "Current week" follows the user's clock,
      // not the server's (which is likely UTC). Older clients omit it.
      today: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    }),
    response: cardioDashboardResponse,
    async handler(ctx, args): Promise<z.infer<typeof cardioDashboardResponse>> {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      const todayKey = args.today ?? `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
      const currentWeekKey = cardioWeekKeyFor(todayKey);
      const selectedWeekKey = args.weekKey;

      const [allSessions, metaRows] = await Promise.all([
        db.select().from(schema.cardioSessions).orderBy(schema.cardioSessions.startedAt),
        db.select().from(schema.cardioWeeksMeta),
      ]);
      const metaByWeek = new Map(metaRows.map((row) => [row.weekKey, row]));

      const bankedByWeek = new Map<string, number>();
      for (const row of allSessions) {
        if (row.classification !== "protocol") continue;
        bankedByWeek.set(row.weekKey, (bankedByWeek.get(row.weekKey) ?? 0) + row.durationMin);
      }

      const history: z.infer<typeof cardioWeekSummarySchema>[] = [];
      for (let offset = 11; offset >= 0; offset--) {
        const weekKey = shiftWeekKey(currentWeekKey, -offset);
        const meta = metaByWeek.get(weekKey);
        history.push({
          week_key: weekKey,
          mode: meta?.mode ?? "standard",
          target_min: meta?.targetMin ?? 120,
          banked_min: bankedByWeek.get(weekKey) ?? 0,
          is_current: weekKey === currentWeekKey,
        });
      }

      // Streak: consecutive Sun–Sat weeks at/over target, walking back from
      // the current week. The baseline week neither increments nor breaks;
      // weeks before tracking began are ignored; the in-progress week only
      // counts once it crosses target and never breaks the streak early.
      const trackedWeeks = new Set<string>([...bankedByWeek.keys(), ...metaByWeek.keys()]);
      const earliestTracked = [...trackedWeeks].sort()[0] ?? currentWeekKey;
      let streak = 0;
      for (let cursor = currentWeekKey; cursor >= earliestTracked; cursor = shiftWeekKey(cursor, -1)) {
        const meta = metaByWeek.get(cursor);
        if (meta?.mode === "baseline") continue;
        const banked = bankedByWeek.get(cursor) ?? 0;
        const target = meta?.targetMin ?? 120;
        if (banked >= target) {
          streak += 1;
          continue;
        }
        if (cursor === currentWeekKey) continue;
        break;
      }

      const selectedMeta = metaByWeek.get(selectedWeekKey);
      const selectedSessions = allSessions.filter((row) => row.weekKey === selectedWeekKey);
      const targetMin = selectedMeta?.targetMin ?? 120;
      return {
        current_week_key: currentWeekKey,
        selected_week_key: selectedWeekKey,
        mode: selectedMeta?.mode ?? "standard",
        target_min: targetMin,
        banked_min: bankedByWeek.get(selectedWeekKey) ?? 0,
        streak,
        current_week_hit: (bankedByWeek.get(currentWeekKey) ?? 0) >= (metaByWeek.get(currentWeekKey)?.targetMin ?? 120),
        protocol_sessions: selectedSessions.filter((row) => row.classification === "protocol").map(formatCardioSession),
        review_sessions: selectedSessions.filter((row) => row.needsReview === 1).map(formatCardioSession),
        break_walk_count: selectedSessions.filter((row) => row.classification === "break_walk").length,
        break_walk_min: selectedSessions.filter((row) => row.classification === "break_walk").reduce((sum, row) => sum + row.durationMin, 0),
        history,
      };
    },
  }),

  syncHealthKitWalks: defineAction({
    description: "Syncs walking workouts from Apple Health, classifying each as protocol, break walk, or ignored while preserving manual overrides.",
    request: z.object({
      sessions: z.array(z.object({
        external_id: z.string().min(1).max(200),
        started_at: z.string().min(10).max(40),
        local_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        duration_min: z.number().int().min(0).max(1440),
        kcal: z.number().int().min(0).max(20000),
        avg_hr: z.number().int().min(30).max(240).nullable().optional(),
      })).max(500),
    }),
    response: syncWalksResponse,
    async handler(ctx, args): Promise<z.infer<typeof syncWalksResponse>> {
      const db = ctx.db<typeof schema>();
      let inserted = 0;
      let updated = 0;
      let skippedManual = 0;
      const now = new Date();
      const externalIds = Array.from(new Set(args.sessions.map((incoming) => incoming.external_id)));
      const existingRows = externalIds.length === 0
        ? []
        : await db.select({ externalId: schema.cardioSessions.externalId, isManualOverride: schema.cardioSessions.isManualOverride })
          .from(schema.cardioSessions)
          .where(inArray(schema.cardioSessions.externalId, externalIds));
      // externalId → is the stored classification a sticky manual override?
      const known = new Map(existingRows.map((row) => [row.externalId, row.isManualOverride === 1]));
      const statements = [];
      for (const incoming of args.sessions) {
        const localDate = incoming.local_date ?? incoming.started_at.slice(0, 10);
        const weekKey = cardioWeekKeyFor(localDate);
        const avgHr = incoming.avg_hr ?? null;
        const result = classifyWalk(incoming.duration_min, incoming.kcal, avgHr);
        const manual = known.get(incoming.external_id);
        if (manual !== undefined) {
          // Metrics refresh, but a manual classification is sticky.
          statements.push(db.update(schema.cardioSessions).set({
            startedAt: incoming.started_at,
            localDate,
            weekKey,
            durationMin: incoming.duration_min,
            kcal: incoming.kcal,
            avgHr,
            updatedAt: now,
            ...(manual ? {} : {
              classification: result.classification,
              classificationReason: result.reason,
              needsReview: result.needsReview ? 1 : 0,
            }),
          }).where(eq(schema.cardioSessions.externalId, incoming.external_id)));
          if (manual) skippedManual += 1;
          updated += 1;
          continue;
        }
        statements.push(db.insert(schema.cardioSessions).values({
          externalId: incoming.external_id,
          startedAt: incoming.started_at,
          localDate,
          weekKey,
          durationMin: incoming.duration_min,
          kcal: incoming.kcal,
          avgHr,
          classification: result.classification,
          classificationReason: result.reason,
          isManualOverride: 0,
          needsReview: result.needsReview ? 1 : 0,
          createdAt: now,
          updatedAt: now,
        }));
        known.set(incoming.external_id, false);
        inserted += 1;
      }
      // All-or-nothing: a failure part-way leaves no half-applied sync.
      const [first, ...rest] = statements;
      if (first) await db.batch([first, ...rest]);
      if (inserted + updated > 0) ctx.invalidateQueries();
      return { inserted, updated, skipped_manual: skippedManual, total: args.sessions.length };
    },
  }),

  setCardioClassificationOverride: defineAction({
    description: "Manually reclassifies one cardio session; the override sticks across future HealthKit syncs.",
    request: z.object({
      sessionId: z.number().int().positive(),
      classification: cardioClassificationSchema,
    }),
    response: z.object({ ok: z.literal(true), session: cardioSessionSchema.nullable() }),
    async handler(ctx, args): Promise<{ ok: true; session: z.infer<typeof cardioSessionSchema> | null }> {
      const db = ctx.db<typeof schema>();
      const updated = await db.update(schema.cardioSessions).set({
        classification: args.classification,
        classificationReason: "Manual override · set in dashboard",
        isManualOverride: 1,
        needsReview: 0,
        updatedAt: new Date(),
      }).where(eq(schema.cardioSessions.id, args.sessionId)).returning();
      const row = updated[0];
      if (row) ctx.invalidateQueries();
      return { ok: true, session: row ? formatCardioSession(row) : null };
    },
  }),
} satisfies ActionsModule;
