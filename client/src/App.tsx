import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";
import {
OFFLINE_CHANGE_EVENT,
flushPendingSession,
hasConflictedPending,
hasDirtyPending,
loadCachedDashboard,
loadPendingFor,
loadPendingQueue,
makePendingSession,
overlayPendingQueue,
overlayPendingSession,
pendingFromLiveSession,
pruneSyncedPending,
saveCachedDashboard,
savePendingSession,
saveRestDeadline,
watchOtherTabs,
} from "./offline";

// Input limits come from the server request schemas, so the form and the
// actions can never disagree about what a field accepts.
const FIELDS = actionFields<typeof Actions>();

type DashboardData = ApiResponse<typeof api, "getDashboard">;
type Session = DashboardData["sessions"][number];
type CalendarCardioSession = DashboardData["calendar_cardio_sessions"][number];
type ExerciseNote = DashboardData["exercise_notes"][number];
type BodyWeightLog = DashboardData["body_weight_logs"][number];
type Tab = "command" | "volume" | "progress" | "history";
type TrainingPhase = "cut" | "maintain" | "build";
type Category = "compound" | "isolation" | "conditioning" | "core";
type LoadUnit = "lb" | "plates" | "percent" | "level";
// confirmed_at is the ISO moment a set transitioned to confirmed. It is
// stamped once at that transition, preserved through load/reps/RPE edits,
// offline storage, and sync merges, and cleared when a set is unconfirmed.
// Sets confirmed before this field existed have no stamp — unknown stays
// unknown, never backfilled with a fabricated time.
type SetLog = { weight: string; reps: string; confirmed: boolean; unit?: LoadUnit; rpe?: number; confirmed_at?: string };
type ExerciseLog = { name: string; target: string; category: Category; sets: SetLog[]; optional?: boolean; rpe?: number };
type SessionData = { exercises: ExerciseLog[] };
type ExercisePlan = { name: string; target: string; load?: string; sets: number; reps?: string; category: Category; optional?: boolean };
type DayPlan = { day: number; tier: "MIN" | "REC" | "MAX" | "BONUS"; name: string; focus: string; exercises: ExercisePlan[] };

const PROGRAM_RATIONALE = [
  "Primary order: build a V-taper first, then rebuild the bench toward 225 lb.",
  "The five prescribed days are a ranked queue, not a fixed calendar. Days 1–2 are the non-negotiable minimum, Days 3–4 are the recommended four-day week, and Day 5 is bonus volume when recovery and time allow. Day 6 (Sat: Bonus Round) sits outside the queue entirely — a free-form Saturday pump session that is never owed and never counted.",
  "Cut from the bottom when the week gets crowded. That protects the highest-leverage push and pull work instead of spreading effort evenly across lower-priority sessions.",
  "Upper Push anchors bench strength and shoulder/triceps size. Upper Pull anchors back width, rowing strength, and rear delts. The two lower-body days rebuild squat and posterior-chain strength while adding a second weekly bench exposure.",
  "Day 5 (Torso Pump) adds targeted delt, back, arm, chest, and core volume without compromising the main work, and stays at RPE 7–8, never to failure. The Bonus Round menu is pure bar-appeal pump work — delts, arms, chest, and abs — taken dealer's choice, in any order, any amount, or skipped entirely.",
  "Sessions are capped at 60 minutes. Optional work and conditioning marked ‘cut first’ are the first things to remove when time runs out.",
] as const;

const PROGRAM: DayPlan[] = [
  {
    day: 1,
    tier: "MIN",
    name: "Upper Push",
    focus: "Bench strength · shoulders · triceps",
    exercises: [
      { name: "Barbell Bench Press", target: "4 × 5 · 145 lb · 3 min rest", load: "145", sets: 4, reps: "5", category: "compound" },
      { name: "Barbell OHP", target: "3 × 6–8", sets: 3, reps: "8", category: "compound" },
      { name: "Incline DB Press", target: "3 × 8 · 50 lb", load: "50", sets: 3, reps: "8", category: "compound" },
      { name: "DB Lateral Raise", target: "4 × 12 · 45 lb", load: "45", sets: 4, reps: "12", category: "isolation" },
      { name: "Overhead Tricep Extension", target: "3 × 10–12 · 145 lb", load: "145", sets: 3, reps: "12", category: "isolation" },
      { name: "EZ Bar Curl", target: "4 × 12 · 50 lb", load: "50", sets: 4, reps: "12", category: "isolation" },
      { name: "Hammer Strength MTS Abdominal Crunch", target: "3 × 12-15", sets: 3, reps: "12-15", category: "core" },
    ],
  },
  {
    day: 2,
    tier: "MIN",
    name: "Upper Pull",
    focus: "Back width · rows · rear delts",
    exercises: [
      { name: "Lat Pulldown", target: "4 × 8 · 2 plates + 35/side", load: "2 plates + 35/side", sets: 4, reps: "8", category: "compound" },
      { name: "Barbell Row", target: "4 × 6 · 150 lb", load: "150", sets: 4, reps: "6", category: "compound" },
      { name: "Face Pull", target: "3 × 12 · 135 lb", load: "135", sets: 3, reps: "12", category: "isolation" },
      { name: "Rear Delt Fly", target: "3 × 12", sets: 3, reps: "12", category: "isolation" },
      { name: "Lateral Raise", target: "4 × 12 · 35 lb", load: "35", sets: 4, reps: "12", category: "isolation" },
      { name: "Hammer Curl", target: "4 × 12 · 50 lb", load: "50", sets: 4, reps: "12", category: "isolation" },
    ],
  },
  {
    day: 3,
    tier: "REC",
    name: "Lower Strength + Bench Touch",
    focus: "Squat · bench exposure · posterior chain",
    exercises: [
      { name: "High Bar Squat", target: "4 × 5 · 225 lb", load: "225", sets: 4, reps: "5", category: "compound" },
      { name: "Paused Flat Bench", target: "3 × 5 · 65–70%", load: "65–70%", sets: 3, reps: "5", category: "compound" },
      { name: "Romanian Deadlift", target: "4 × 6 · 135 lb", load: "135", sets: 4, reps: "6", category: "compound" },
      { name: "Glute Extension Machine", target: "3 × 12 · 105 lb", load: "105", sets: 3, reps: "12", category: "isolation" },
      { name: "Tricep Pushdown", target: "3 × 12", sets: 3, reps: "12", category: "isolation" },
      { name: "Lateral Raise", target: "4 × 12 · 35 lb", load: "35", sets: 4, reps: "12", category: "isolation" },
      { name: "Hammer Strength MTS Abdominal Crunch", target: "3 × 12-15", sets: 3, reps: "12-15", category: "core" },
    ],
  },
  {
    day: 4,
    tier: "REC",
    name: "Quad Focus",
    focus: "Squat pattern · quads",
    exercises: [
      { name: "Leg Press", target: "3 × 10 · 160 lb", load: "160", sets: 3, reps: "10", category: "compound" },
      { name: "Single-Arm Cable Row", target: "3 × 10 · 90/side · HOLD", load: "90/side", sets: 3, reps: "10", category: "compound" },
      { name: "Lat Pulldown / Pull-Up", target: "3 × 6–10", sets: 3, reps: "6–10", category: "compound" },
      { name: "Barbell Lunge", target: "3 × 12 · 95 lb · knee to ground", load: "95", sets: 3, reps: "12", category: "compound" },
      { name: "Seated Hamstring Curl", target: "3 × 10 · 75 lb", load: "75", sets: 3, reps: "10", category: "isolation" },
      { name: "Lateral Raise", target: "4 × 12 · 35 lb", load: "35", sets: 4, reps: "12", category: "isolation" },
      { name: "Leg Extension", target: "3 sets", sets: 3, category: "isolation" },
    ],
  },
  {
    day: 5,
    tier: "MAX",
    name: "Torso Pump",
    focus: "RPE 7–8 · never to failure",
    exercises: [
      { name: "Rear Delt Fly", target: "3 × 12", sets: 3, reps: "12", category: "isolation" },
      { name: "Straight-Arm Pulldown", target: "4 × 12", sets: 4, reps: "12", category: "isolation" },
      { name: "Pec Deck", target: "3 × 12", sets: 3, reps: "12", category: "isolation" },
      { name: "Incline DB Curl", target: "3 × 10", sets: 3, reps: "10", category: "isolation" },
      { name: "Overhead Cable Extension", target: "3 × 12", sets: 3, reps: "12", category: "isolation" },
      { name: "Hammer Strength MTS Abdominal Crunch", target: "3 × 12-15", sets: 3, reps: "12-15", category: "core" },
      { name: "Incline Walk", target: "30–40 min", sets: 1, reps: "30 min", category: "conditioning" },
    ],
  },
  {
    day: 6,
    tier: "BONUS",
    name: "Sat: Bonus Round",
    focus: "Free pump · RPE 6-7 · machines/cables · 15-20 reps · 30-40 min · vary from Day 5",
    exercises: [
      { name: "DB Lateral Raise", target: "As performed", sets: 3, reps: "15-20", category: "isolation", optional: true },
      { name: "EZ Bar Curl", target: "As performed", sets: 3, reps: "15-20", category: "isolation", optional: true },
      { name: "Overhead Cable Extension", target: "As performed", sets: 3, reps: "15-20", category: "isolation", optional: true },
      { name: "Cable Fly", target: "As performed", sets: 3, reps: "15-20", category: "isolation", optional: true },
      { name: "Rear Delt Fly", target: "As performed", sets: 3, reps: "15-20", category: "isolation", optional: true },
      { name: "Hammer Strength MTS Abdominal Crunch", target: "As performed", sets: 3, reps: "12-15", category: "core", optional: true },
      { name: "Incline Walk", target: "As performed", sets: 1, category: "conditioning", optional: true },
    ],
  },
];

type VolumeAuditRow = {
  muscle: string;
  priority: number;
  status: string;
  tone: "low" | "base" | "good" | "high";
  mv?: number;
  mev?: number;
  mav?: readonly [number, number];
  mrv?: number;
  frequencyGuide?: readonly [number, number];
};

const RP_VOLUME_SOURCE = "https://rpstrength.com/blogs/articles/training-volume-landmarks-muscle-growth?_ga=2.10962548.1142399240.1656681098-2071938264.1656681098";

type VolumeDayCount = 1 | 2 | 3 | 4 | 5;

const FRACTIONAL_VOLUME_AUDITS: Record<VolumeDayCount, readonly VolumeAuditRow[]> = {
  1: [
    { muscle: "Side delts", priority: 1, status: "Below MV", tone: "low", mv: 6, mev: 8, mav: [16, 22], mrv: 26, frequencyGuide: [2, 6] },
    { muscle: "Chest", priority: 2, status: "Below MV", tone: "low", mv: 8, mev: 10, mav: [12, 20], mrv: 22, frequencyGuide: [1.5, 3] },
    { muscle: "Back", priority: 3, status: "No work yet", tone: "low", mv: 8, mev: 10, mav: [14, 22], mrv: 25, frequencyGuide: [2, 4] },
    { muscle: "Triceps", priority: 4, status: "At MEV", tone: "base", mv: 4, mev: 6, mav: [10, 14], mrv: 18, frequencyGuide: [2, 4] },
    { muscle: "Biceps", priority: 5, status: "Below MV", tone: "low", mv: 5, mev: 8, mav: [14, 20], mrv: 26, frequencyGuide: [2, 6] },
    { muscle: "Rear delts", priority: 6, status: "No work yet", tone: "low", mv: 0, mev: 8, mav: [10, 16], mrv: 20, frequencyGuide: [2, 6] },
    { muscle: "Quads", priority: 7, status: "No work yet", tone: "low", mv: 6, mev: 8, mav: [12, 18], mrv: 20, frequencyGuide: [1.5, 3] },
    { muscle: "Hamstrings", priority: 8, status: "No work yet", tone: "low", mv: 4, mev: 6, mav: [10, 16], mrv: 20, frequencyGuide: [2, 3] },
    { muscle: "Glutes", priority: 9, status: "No work yet", tone: "low", mv: 0, mev: 0, mav: [4, 12], mrv: 16, frequencyGuide: [2, 3] },
    { muscle: "Core", priority: 10, status: "Base started", tone: "base" },
  ],
  2: [
    { muscle: "Side delts", priority: 1, status: "At MEV", tone: "base", mv: 6, mev: 8, mav: [16, 22], mrv: 26, frequencyGuide: [2, 6] },
    { muscle: "Chest", priority: 2, status: "Below MV", tone: "low", mv: 8, mev: 10, mav: [12, 20], mrv: 22, frequencyGuide: [1.5, 3] },
    { muscle: "Back", priority: 3, status: "At MV", tone: "base", mv: 8, mev: 10, mav: [14, 22], mrv: 25, frequencyGuide: [2, 4] },
    { muscle: "Triceps", priority: 4, status: "At MEV", tone: "base", mv: 4, mev: 6, mav: [10, 14], mrv: 18, frequencyGuide: [2, 4] },
    { muscle: "Biceps", priority: 5, status: "Above MEV", tone: "base", mv: 5, mev: 8, mav: [14, 20], mrv: 26, frequencyGuide: [2, 6] },
    { muscle: "Rear delts", priority: 6, status: "At MEV", tone: "base", mv: 0, mev: 8, mav: [10, 16], mrv: 20, frequencyGuide: [2, 6] },
    { muscle: "Quads", priority: 7, status: "No work yet", tone: "low", mv: 6, mev: 8, mav: [12, 18], mrv: 20, frequencyGuide: [1.5, 3] },
    { muscle: "Hamstrings", priority: 8, status: "No work yet", tone: "low", mv: 4, mev: 6, mav: [10, 16], mrv: 20, frequencyGuide: [2, 3] },
    { muscle: "Glutes", priority: 9, status: "No work yet", tone: "low", mv: 0, mev: 0, mav: [4, 12], mrv: 16, frequencyGuide: [2, 3] },
    { muscle: "Core", priority: 10, status: "Base started", tone: "base" },
  ],
  3: [
    { muscle: "Side delts", priority: 1, status: "Above MEV", tone: "base", mv: 6, mev: 8, mav: [16, 22], mrv: 26, frequencyGuide: [2, 6] },
    { muscle: "Chest", priority: 2, status: "At MEV", tone: "base", mv: 8, mev: 10, mav: [12, 20], mrv: 22, frequencyGuide: [1.5, 3] },
    { muscle: "Back", priority: 3, status: "At MV", tone: "base", mv: 8, mev: 10, mav: [14, 22], mrv: 25, frequencyGuide: [2, 4] },
    { muscle: "Triceps", priority: 4, status: "MAV floor", tone: "good", mv: 4, mev: 6, mav: [10, 14], mrv: 18, frequencyGuide: [2, 4] },
    { muscle: "Biceps", priority: 5, status: "Above MEV", tone: "base", mv: 5, mev: 8, mav: [14, 20], mrv: 26, frequencyGuide: [2, 6] },
    { muscle: "Rear delts", priority: 6, status: "At MEV", tone: "base", mv: 0, mev: 8, mav: [10, 16], mrv: 20, frequencyGuide: [2, 6] },
    { muscle: "Quads", priority: 7, status: "Below MV", tone: "low", mv: 6, mev: 8, mav: [12, 18], mrv: 20, frequencyGuide: [1.5, 3] },
    { muscle: "Hamstrings", priority: 8, status: "At MV", tone: "base", mv: 4, mev: 6, mav: [10, 16], mrv: 20, frequencyGuide: [2, 3] },
    { muscle: "Glutes", priority: 9, status: "In MAV", tone: "good", mv: 0, mev: 0, mav: [4, 12], mrv: 16, frequencyGuide: [2, 3] },
    { muscle: "Core", priority: 10, status: "Guaranteed base", tone: "base" },
  ],
  4: [
    { muscle: "Side delts", priority: 1, status: "Meets MAV", tone: "good", mv: 6, mev: 8, mav: [16, 22], mrv: 26, frequencyGuide: [2, 6] },
    { muscle: "Chest", priority: 2, status: "At MEV", tone: "base", mv: 8, mev: 10, mav: [12, 20], mrv: 22, frequencyGuide: [1.5, 3] },
    { muscle: "Back", priority: 3, status: "MAV floor — vertical pull doubled", tone: "good", mv: 8, mev: 10, mav: [14, 22], mrv: 25, frequencyGuide: [2, 4] },
    { muscle: "Triceps", priority: 4, status: "MAV floor", tone: "good", mv: 4, mev: 6, mav: [10, 14], mrv: 18, frequencyGuide: [2, 4] },
    { muscle: "Biceps", priority: 5, status: "MAV threshold", tone: "good", mv: 5, mev: 8, mav: [14, 20], mrv: 26, frequencyGuide: [2, 6] },
    { muscle: "Rear delts", priority: 6, status: "Moderate / solid", tone: "base", mv: 0, mev: 8, mav: [10, 16], mrv: 20, frequencyGuide: [2, 6] },
    { muscle: "Quads", priority: 7, status: "Solid MAV", tone: "good", mv: 6, mev: 8, mav: [12, 18], mrv: 20, frequencyGuide: [1.5, 3] },
    { muscle: "Hamstrings", priority: 8, status: "Above MEV", tone: "base", mv: 4, mev: 6, mav: [10, 16], mrv: 20, frequencyGuide: [2, 3] },
    { muscle: "Glutes", priority: 9, status: "Solid MAV", tone: "good", mv: 0, mev: 0, mav: [4, 12], mrv: 16, frequencyGuide: [2, 3] },
    { muscle: "Core", priority: 10, status: "Guaranteed base", tone: "base" },
  ],
  5: [
    { muscle: "Side delts", priority: 1, status: "Meets MAV", tone: "good", mv: 6, mev: 8, mav: [16, 22], mrv: 26, frequencyGuide: [2, 6] },
    { muscle: "Chest", priority: 2, status: "MAV floor", tone: "good", mv: 8, mev: 10, mav: [12, 20], mrv: 22, frequencyGuide: [1.5, 3] },
    { muscle: "Back", priority: 3, status: "Mid-MAV", tone: "good", mv: 8, mev: 10, mav: [14, 22], mrv: 25, frequencyGuide: [2, 4] },
    { muscle: "Triceps", priority: 4, status: "MAV ceiling", tone: "good", mv: 4, mev: 6, mav: [10, 14], mrv: 18, frequencyGuide: [2, 4] },
    { muscle: "Biceps", priority: 5, status: "Mid-MAV", tone: "good", mv: 5, mev: 8, mav: [14, 20], mrv: 26, frequencyGuide: [2, 6] },
    { muscle: "Rear delts", priority: 6, status: "Mid-MAV", tone: "good", mv: 0, mev: 8, mav: [10, 16], mrv: 20, frequencyGuide: [2, 6] },
    { muscle: "Quads", priority: 7, status: "Solid MAV", tone: "good", mv: 6, mev: 8, mav: [12, 18], mrv: 20, frequencyGuide: [1.5, 3] },
    { muscle: "Hamstrings", priority: 8, status: "Above MEV", tone: "base", mv: 4, mev: 6, mav: [10, 16], mrv: 20, frequencyGuide: [2, 3] },
    { muscle: "Glutes", priority: 9, status: "Solid MAV", tone: "good", mv: 0, mev: 0, mav: [4, 12], mrv: 16, frequencyGuide: [2, 3] },
    { muscle: "Core", priority: 10, status: "Solid base", tone: "good" },
  ],
};

const VOLUME_MUSCLES = ["Side delts", "Chest", "Back", "Triceps", "Biceps", "Rear delts", "Quads", "Hamstrings", "Glutes", "Core"] as const;
type VolumeMuscle = (typeof VOLUME_MUSCLES)[number];
type VolumeCreditKind = "direct" | "horizontal-press" | "all-pull" | "horizontal-row" | "squat-lunge" | "hinge";
type ExerciseVolumeCredit = { muscle: VolumeMuscle; factor: 0.5 | 1; kind: VolumeCreditKind };
type VolumeTotals = {
  sets: Record<VolumeMuscle, number>;
  frequency: Record<VolumeMuscle, Set<number>>;
  rawByKind: Record<VolumeMuscle, Partial<Record<VolumeCreditKind, number>>>;
};

// This is intentionally exercise-specific rather than category-based. OHP earns
// no triceps credit, lat pulldowns earn no rear-delt credit, and straight-arm
// pulldowns earn no biceps credit.
const EXERCISE_VOLUME_CREDITS: Readonly<Record<string, readonly ExerciseVolumeCredit[]>> = {
  "barbell bench press": [
    { muscle: "Chest", factor: 1, kind: "direct" },
    { muscle: "Triceps", factor: 0.5, kind: "horizontal-press" },
  ],
  "barbell ohp": [],
  "incline db press": [
    { muscle: "Chest", factor: 1, kind: "direct" },
    { muscle: "Triceps", factor: 0.5, kind: "horizontal-press" },
  ],
  "lateral raise": [{ muscle: "Side delts", factor: 1, kind: "direct" }],
  "overhead tricep extension": [{ muscle: "Triceps", factor: 1, kind: "direct" }],
  "tricep pushdown": [{ muscle: "Triceps", factor: 1, kind: "direct" }],
  "ez bar curl": [{ muscle: "Biceps", factor: 1, kind: "direct" }],
  "lat pulldown": [
    { muscle: "Back", factor: 1, kind: "direct" },
    { muscle: "Biceps", factor: 0.5, kind: "all-pull" },
  ],
  "lat pulldown pull up": [
    { muscle: "Back", factor: 1, kind: "direct" },
    { muscle: "Biceps", factor: 0.5, kind: "all-pull" },
  ],
  "barbell row": [
    { muscle: "Back", factor: 1, kind: "direct" },
    { muscle: "Biceps", factor: 0.5, kind: "all-pull" },
    { muscle: "Rear delts", factor: 0.5, kind: "horizontal-row" },
  ],
  "cable row": [
    { muscle: "Back", factor: 1, kind: "direct" },
    { muscle: "Biceps", factor: 0.5, kind: "all-pull" },
    { muscle: "Rear delts", factor: 0.5, kind: "horizontal-row" },
  ],
  "face pull": [{ muscle: "Rear delts", factor: 1, kind: "direct" }],
  "rear delt fly": [{ muscle: "Rear delts", factor: 1, kind: "direct" }],
  "hammer curl": [{ muscle: "Biceps", factor: 1, kind: "direct" }],
  "romanian deadlift": [
    { muscle: "Hamstrings", factor: 1, kind: "direct" },
    { muscle: "Glutes", factor: 0.5, kind: "hinge" },
  ],
  "paused flat bench": [
    { muscle: "Chest", factor: 1, kind: "direct" },
    { muscle: "Triceps", factor: 0.5, kind: "horizontal-press" },
  ],
  "glute extension machine": [{ muscle: "Glutes", factor: 1, kind: "direct" }],
  "lying hamstring curl": [{ muscle: "Hamstrings", factor: 1, kind: "direct" }],
  "high bar squat": [
    { muscle: "Quads", factor: 1, kind: "direct" },
    { muscle: "Glutes", factor: 0.5, kind: "squat-lunge" },
  ],
  "leg press": [{ muscle: "Quads", factor: 1, kind: "direct" }],
  "barbell lunge": [
    { muscle: "Quads", factor: 1, kind: "direct" },
    { muscle: "Glutes", factor: 0.5, kind: "squat-lunge" },
  ],
  "seated hamstring curl": [{ muscle: "Hamstrings", factor: 1, kind: "direct" }],
  "leg extension": [{ muscle: "Quads", factor: 1, kind: "direct" }],
  "straight arm pulldown": [{ muscle: "Back", factor: 1, kind: "direct" }],
  "pec deck": [{ muscle: "Chest", factor: 1, kind: "direct" }],
  "incline db curl": [{ muscle: "Biceps", factor: 1, kind: "direct" }],
  "overhead cable extension": [{ muscle: "Triceps", factor: 1, kind: "direct" }],
  "hanging knee raise": [{ muscle: "Core", factor: 1, kind: "direct" }],
  "hammer strength mts abdominal crunch": [{ muscle: "Core", factor: 1, kind: "direct" }],
  "pallof press": [{ muscle: "Core", factor: 1, kind: "direct" }],
};

function emptyVolumeTotals(): VolumeTotals {
  return {
    sets: { "Side delts": 0, Chest: 0, Back: 0, Triceps: 0, Biceps: 0, "Rear delts": 0, Quads: 0, Hamstrings: 0, Glutes: 0, Core: 0 },
    frequency: { "Side delts": new Set(), Chest: new Set(), Back: new Set(), Triceps: new Set(), Biceps: new Set(), "Rear delts": new Set(), Quads: new Set(), Hamstrings: new Set(), Glutes: new Set(), Core: new Set() },
    rawByKind: { "Side delts": {}, Chest: {}, Back: {}, Triceps: {}, Biceps: {}, "Rear delts": {}, Quads: {}, Hamstrings: {}, Glutes: {}, Core: {} },
  };
}

function isSpecifiedVolumeExercise(exercise: ExercisePlan): boolean {
  return !exercise.optional && (exercise.target.includes("×") || /\bsets?\b/i.test(exercise.target) || (exercise.load !== undefined && exercise.load.trim() !== ""));
}

function calculateVolumeTotals(days: VolumeDayCount): VolumeTotals {
  const totals = emptyVolumeTotals();
  for (const day of PROGRAM) {
    if (day.day > days) continue;
    for (const exercise of day.exercises) {
      if (!isSpecifiedVolumeExercise(exercise)) continue;
      const credits = EXERCISE_VOLUME_CREDITS[canonicalMovementName(exercise.name)] ?? [];
      for (const credit of credits) {
        totals.sets[credit.muscle] += exercise.sets * credit.factor;
        totals.frequency[credit.muscle].add(day.day);
        const previous = totals.rawByKind[credit.muscle][credit.kind] ?? 0;
        totals.rawByKind[credit.muscle][credit.kind] = previous + exercise.sets;
      }
    }
  }
  return totals;
}

function volumeBreakdown(muscle: VolumeMuscle, totals: VolumeTotals, days: VolumeDayCount): string {
  const buckets = totals.rawByKind[muscle];
  const direct = buckets.direct ?? 0;
  if (muscle === "Triceps") {
    const pressSets = buckets["horizontal-press"] ?? 0;
    return `${direct} direct + ${pressSets} horizontal/incline press sets × 0.5 = ${formatSetCount(pressSets * 0.5)} · OHP excluded`;
  }
  if (muscle === "Rear delts") {
    const rowSets = buckets["horizontal-row"] ?? 0;
    return `${direct} direct + ${rowSets} horizontal-row sets × 0.5 = ${formatSetCount(rowSets * 0.5)} · pulldowns excluded`;
  }
  if (muscle === "Biceps") {
    const pullSets = buckets["all-pull"] ?? 0;
    return `${direct} direct + ${pullSets} mapped pull sets × 0.5 = ${formatSetCount(pullSets * 0.5)}`;
  }
  if (muscle === "Side delts") return days === 1 ? `${direct} direct · lateral raises on Day 1` : `${direct} direct · lateral raises across Days 1–${days}`;
  if (muscle === "Chest") {
    if (days <= 2) return `${direct} mapped chest sets · flat and incline bench`;
    if (days <= 4) return `${direct} mapped chest sets · flat, incline and paused bench`;
    return `${direct} mapped chest sets · presses plus pec deck`;
  }
  if (muscle === "Back") {
    if (days === 1) return "No mapped back sets yet · back work starts on Day 2";
    if (days <= 4) return `${direct} mapped back sets · pulldown plus horizontal rows`;
    return `${direct} mapped back sets · base work plus straight-arm pulldowns`;
  }
  if (muscle === "Quads") {
    if (days < 3) return "No direct quad sets yet · legs start on Day 3";
    if (days === 3) return `${direct} direct · squat work on Day 3`;
    return `${direct} direct · squat, leg press, lunge and leg extension`;
  }
  if (muscle === "Hamstrings") {
    if (days < 3) return "No direct hamstring sets yet · posterior chain starts on Day 3";
    if (days === 3) return `${direct} direct · RDL on Day 3`;
    return `${direct} direct · RDL plus seated curl on Day 4`;
  }
  if (muscle === "Glutes") {
    const squatLungeSets = buckets["squat-lunge"] ?? 0;
    const hingeSets = buckets.hinge ?? 0;
    return `${direct} direct + (${squatLungeSets} squat/lunge + ${hingeSets} hinge) × 0.5 = ${formatSetCount((squatLungeSets + hingeSets) * 0.5)}`;
  }
  return direct > 0 ? `${direct} direct core sets` : `No required direct core sets in the ${days}-day queue`;
}

type CalculatedVolumeAuditRow = VolumeAuditRow & { sets: number; frequency: number; breakdown: string };

function calculatedVolumeAudit(days: VolumeDayCount): readonly CalculatedVolumeAuditRow[] {
  const totals = calculateVolumeTotals(days);
  return FRACTIONAL_VOLUME_AUDITS[days].map((row) => {
    const muscle = row.muscle as VolumeMuscle;
    return {
      ...row,
      sets: totals.sets[muscle],
      frequency: totals.frequency[muscle].size,
      breakdown: volumeBreakdown(muscle, totals, days),
    };
  });
}

// Whole seconds left until a rest deadline, from the wall clock.
function restSecondsLeft(endsAt: number): number {
  return Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
}

function localDateKey(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function weekStartKey(date = new Date()): string {
  const value = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  value.setDate(value.getDate() - value.getDay());
  return localDateKey(value);
}

// A workout belongs to the day it was started. An active session whose
// session_date is before today was left open overnight (or longer) — it is
// stale: it must never trap the app or block today's workout.
function isStaleSession(session: Session): boolean {
  return session.session_date < localDateKey();
}

function formatSessionDate(key: string): string {
  return new Date(`${key}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

function formatWeek(key: string): string {
  const start = new Date(`${key}T12:00:00`);
  const end = new Date(start);
  end.setDate(start.getDate() + 6);
  const startText = start.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const endText = end.toLocaleDateString(undefined, { month: start.getMonth() === end.getMonth() ? undefined : "short", day: "numeric" });
  return `${startText}–${endText}`;
}

function defaultLoadUnit(exercise: ExercisePlan, _enteredWeight = ""): LoadUnit {
  if (exercise.name === "Leg Press") return "lb";
  // Paused Flat Bench keeps "65–70%" as its program-target badge only; its
  // working load is always seeded in pounds (see seededPausedBenchLoad).
  if (isPausedBench(exercise.name)) return "lb";
  if (exercise.load?.includes("%")) return "percent";
  if (exercise.category === "conditioning") return "level";
  return "lb";
}

const PAUSED_BENCH_FLOOR_LB = 135;
// Midpoint of the Paused Flat Bench program target (65–70%).
const PAUSED_BENCH_TARGET_FRACTION = 0.675;
const BENCH_HISTORY_WINDOW_DAYS = 42;

function isPausedBench(name: string): boolean {
  return canonicalMovementName(name) === "paused flat bench";
}

// Best estimated 1RM (Epley) from confirmed flat-bench sets logged in the
// last ~6 weeks, reps ≤ 10. "Flat bench" history means the main Barbell
// Bench Press plus prior Paused Flat Bench work, in pounds only.
function bestBenchE1RM(sessions: Session[]): number | null {
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - BENCH_HISTORY_WINDOW_DAYS);
  const cutoffKey = localDateKey(cutoff);
  let best: number | null = null;
  for (const session of sessions) {
    if (session.status !== "completed") continue;
    if (session.session_date < cutoffKey) continue;
    const data = parseSessionData(session.exercise_data);
    for (const exercise of data.exercises) {
      const movement = canonicalMovementName(exercise.name);
      if (movement !== "barbell bench press" && movement !== "paused flat bench") continue;
      for (const set of exercise.sets) {
        if (!set.confirmed) continue;
        if ((set.unit ?? "lb") !== "lb") continue;
        const weight = Number(set.weight);
        const reps = Number(set.reps);
        if (!Number.isFinite(weight) || !Number.isFinite(reps) || weight <= 0 || reps < 1 || reps > 10) continue;
        const e1rm = weight * (1 + reps / 30);
        if (best === null || e1rm > best) best = e1rm;
      }
    }
  }
  return best;
}

// Paused Flat Bench seed: 67.5% of the best recent bench e1RM, rounded to
// the nearest 5 lb, never below the 135 lb floor. No bench history → 135.
function seededPausedBenchLoad(sessions: Session[]): string {
  const e1rm = bestBenchE1RM(sessions);
  if (e1rm === null) return String(PAUSED_BENCH_FLOOR_LB);
  const rounded = Math.round((e1rm * PAUSED_BENCH_TARGET_FRACTION) / 5) * 5;
  return formatLoad(Math.max(PAUSED_BENCH_FLOOR_LB, rounded));
}

// Permanent safeguard: a "percent" load above 100 is a pound value typed
// into a percent-seeded row (e.g. 135 lb of paused bench recorded as 135%).
// Flip the unit to lb and keep the value exactly as entered.
function repairImplausiblePercentLoad(set: SetLog): SetLog {
  if (set.unit !== "percent") return set;
  const value = Number(set.weight);
  return Number.isFinite(value) && value > 100 ? { ...set, unit: "lb" } : set;
}

// The one place set edits are applied, so confirmed_at semantics can never
// drift between the live logger and the completed-workout editor:
// unconfirmed → confirmed stamps the current time, unconfirming clears the
// stamp, and any other edit (load, reps, RPE, unit) preserves the original.
function applySetPatch(set: SetLog, patch: Partial<SetLog>): SetLog {
  const next: SetLog = { ...set, ...patch };
  if (patch.confirmed === true && !set.confirmed) {
    next.confirmed_at = patch.confirmed_at ?? new Date().toISOString();
  } else if (patch.confirmed === false) {
    delete next.confirmed_at;
  }
  return patch.weight !== undefined ? repairImplausiblePercentLoad(next) : next;
}

// Stored sets are normalized on the way in: a stamp only survives on a
// confirmed set and only when it is a real timestamp. Legacy sets without
// one pass through untouched.
function normalizeSetLog(set: SetLog): SetLog {
  const repaired = repairImplausiblePercentLoad(set);
  const stamp = repaired.confirmed && typeof repaired.confirmed_at === "string" && !Number.isNaN(Date.parse(repaired.confirmed_at))
    ? repaired.confirmed_at
    : undefined;
  if (stamp === repaired.confirmed_at) return repaired;
  const next: SetLog = { ...repaired };
  if (stamp) next.confirmed_at = stamp;
  else delete next.confirmed_at;
  return next;
}

function confirmedAtLabel(set: SetLog): string | null {
  if (!set.confirmed || !set.confirmed_at) return null;
  const date = new Date(set.confirmed_at);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function startingWeightForExercise(exercise: ExercisePlan, sessions: Session[], phase: TrainingPhase): string {
  const last = lastWeight(sessions, [exercise.name], exercise);
  if (!last) return exercise.load ?? "";
  const suggestion = progressionSuggestion(sessions, -1, exercise, phase);
  const numeric = Number(last.weight);
  if (!Number.isFinite(numeric)) return last.weight || exercise.load || "";
  if (suggestion.tone === "increase") return suggestion.nextDelta === undefined ? last.weight : addLoad(last.weight, suggestion.nextDelta);
  if (suggestion.tone === "deload") {
    const step = exercise.category === "compound" ? 5 : 2.5;
    return formatLoad(Math.floor((numeric * 0.9) / step) * step);
  }
  return last.weight;
}

function makeSessionData(day: DayPlan, sessions: Session[], phase: TrainingPhase): SessionData {
  const pausedBenchLoad = seededPausedBenchLoad(sessions);
  return {
    exercises: day.exercises.map((exercise) => {
      if (isPausedBench(exercise.name)) {
        return {
          name: exercise.name,
          target: exercise.target,
          category: exercise.category,
          optional: exercise.optional,
          sets: Array.from({ length: exercise.sets }, () => ({
            weight: pausedBenchLoad,
            reps: exercise.reps ?? "",
            confirmed: false,
            unit: "lb" as LoadUnit,
          })),
        };
      }
      const workingWeight = startingWeightForExercise(exercise, sessions, phase);
      return {
        name: exercise.name,
        target: exercise.target,
        category: exercise.category,
        optional: exercise.optional,
        sets: Array.from({ length: exercise.sets }, () => ({
          weight: workingWeight,
          reps: exercise.reps ?? "",
          confirmed: false,
          unit: defaultLoadUnit(exercise, workingWeight),
        })),
      };
    }),
  };
}

function parseSessionData(raw: string): SessionData {
  try {
    const parsed = JSON.parse(raw) as SessionData;
    if (Array.isArray(parsed.exercises)) {
      return {
        exercises: parsed.exercises.map((exercise) => ({
          ...exercise,
          sets: Array.isArray(exercise.sets) ? exercise.sets.map(normalizeSetLog) : exercise.sets,
        })),
      };
    }
  } catch {
    // A malformed row falls back to an empty logger instead of blanking the artifact.
  }
  return { exercises: [] };
}

function sameMovementIdentity(session: Session, exercise: ExerciseLog, plan: ExercisePlan): boolean {
  const day = PROGRAM.find((item) => item.day === session.day_number);
  const dayPlanExercise = day?.exercises.find((item) => canonicalMovementName(item.name) === canonicalMovementName(exercise.name));
  if (!dayPlanExercise) return true;
  return dayPlanExercise.target === plan.target;
}

function lastWeight(sessions: Session[], names: readonly string[], plan?: ExercisePlan): { weight: string; complete: boolean; rpe: number | null } | null {
  for (const session of sessions) {
    if (session.status !== "completed") continue;
    const data = parseSessionData(session.exercise_data);
    const exercise = data.exercises.find((item) => names.some((name) => canonicalMovementName(item.name) === canonicalMovementName(name)));
    if (!exercise) continue;
    if (plan && !sameMovementIdentity(session, exercise, plan)) continue;
    const lastSet = [...exercise.sets].reverse().find((set) => set.weight.trim() && set.confirmed);
    if (lastSet) return {
      weight: lastSet.weight,
      complete: exercise.sets.length > 0 && exercise.sets.every((set) => set.confirmed),
      rpe: movementRpe(exercise),
    };
  }
  return null;
}

function addLoad(weight: string, amount: number): string {
  const numeric = Number(weight);
  return Number.isFinite(numeric) ? String(numeric + amount) : weight;
}

function prescribedReps(plan?: ExercisePlan): string {
  const programPrescription = plan?.target.match(/×\s*([^·]+)/)?.[1]?.trim();
  if (programPrescription) return programPrescription;
  const durationPrescription = plan?.target.match(/\b\d+(?:–\d+)?\s*min\b/i)?.[0];
  if (durationPrescription) return durationPrescription;
  return plan?.reps ?? "as performed";
}

function StateBlock({ children }: { children: ReactNode }) {
  return <div className="state-block">{children}</div>;
}

function PhaseToggle({ phase, onChange }: { phase: TrainingPhase; onChange: (phase: TrainingPhase) => void }) {
  return (
    <div className="phase-control" aria-label="Training phase">
      <span>Training phase</span>
      <div role="group" aria-label="Choose training phase">
        {(["cut", "maintain", "build"] as const).map((option) => (
          <button type="button" key={option} className={phase === option ? "active" : ""} aria-pressed={phase === option} onClick={() => onChange(option)}>
            {option[0]?.toUpperCase()}{option.slice(1)}
          </button>
        ))}
      </div>
    </div>
  );
}

type SyncState = "idle" | "queued" | "syncing" | "synced" | "blocked";

function useOnlineStatus(): boolean {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  return online;
}

// The week follows the device clock: recomputed whenever the app comes back
// to the foreground, so a tab left open past Saturday midnight moves on.
function useWeekStart(): string {
  const [weekStart, setWeekStart] = useState(() => weekStartKey());
  useEffect(() => {
    const update = () => {
      if (document.visibilityState === "visible") setWeekStart(weekStartKey());
    };
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  return weekStart;
}

function ConnectionBanner({ online, state }: { online: boolean; state: SyncState }) {
  if (online && state === "idle") return null;
  const label = !online
    ? "Offline · logging on this device"
    : state === "syncing"
      ? "Syncing workout…"
      : state === "synced"
        ? "Workout synced"
        : state === "blocked"
          ? "Workout saved on this device · another day is already active on that date"
          : "Workout queued";
  return <div className={`connection-banner ${!online || state === "queued" || state === "blocked" ? "offline" : state}`} role="status"><span aria-hidden="true" />{label}</div>;
}

export function App() {
  const queryClient = useQueryClient();
  const weekStart = useWeekStart();
  const online = useOnlineStatus();
  const [syncState, setSyncState] = useState<SyncState>(() => hasDirtyPending() ? "queued" : "idle");
  const [offlineRevision, setOfflineRevision] = useState(0);
  const [tab, setTab] = useState<Tab>("command");
  // One shared calendar month: the Command and History calendars are the
  // same calendar, so navigating one navigates both.
  const [calendarMonth, setCalendarMonth] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const [resetArmed, setResetArmed] = useState(false);
  const [reviewSessionId, setReviewSessionId] = useState<number | null>(null);
  const [browsingSessionId, setBrowsingSessionId] = useState<number | null>(null);
  const [staleResumed, setStaleResumed] = useState(false);
  const [startConflict, setStartConflict] = useState<string | null>(null);

  const dashboard = useQuery({
    queryKey: ["dashboard", weekStart],
    queryFn: async () => {
      try {
        const fresh = await api.getDashboard({ weekStart });
        pruneSyncedPending(fresh);
        saveCachedDashboard(weekStart, fresh);
        return overlayPendingQueue(fresh, weekStart);
      } catch (error) {
        const cached = loadCachedDashboard(weekStart);
        if (cached) return overlayPendingQueue(cached, weekStart);
        throw error;
      }
    },
    retry: false,
  });

  useEffect(() => {
    const changed = () => setOfflineRevision((value) => value + 1);
    window.addEventListener(OFFLINE_CHANGE_EVENT, changed);
    const stopWatching = watchOtherTabs();
    return () => {
      window.removeEventListener(OFFLINE_CHANGE_EVENT, changed);
      stopWatching();
    };
  }, []);

  // Recomputed on every queue change (offlineRevision is bumped then).
  const hasDirty = useMemo(() => hasDirtyPending(), [offlineRevision]);

  useEffect(() => {
    if (!hasDirty) {
      setSyncState((current) => current === "synced" ? current : "idle");
      return;
    }
    if (!online) {
      setSyncState("queued");
      return;
    }
    const timeout = window.setTimeout(() => {
      setSyncState("syncing");
      void flushPendingSession().then(async (result) => {
        if (result === "synced") {
          setSyncState("synced");
          await queryClient.invalidateQueries({ queryKey: ["dashboard", weekStart] });
          window.setTimeout(() => setSyncState(hasDirtyPending() ? "queued" : "idle"), 2600);
        } else if (result === "conflict") {
          setSyncState("blocked");
          await queryClient.invalidateQueries({ queryKey: ["dashboard", weekStart] });
        } else if (result === "pending") {
          setSyncState(hasConflictedPending() ? "blocked" : "queued");
        } else {
          // Nothing left to send (another tab finished it).
          setSyncState("idle");
        }
      });
    }, 850);
    return () => window.clearTimeout(timeout);
  }, [offlineRevision, online, queryClient, weekStart, hasDirty]);

  // Retry for as long as any draft is dirty — not only when `online` flips:
  // a flush can fail while "online" (server 5xx, captive gym Wi-Fi).
  useEffect(() => {
    if (!hasDirty) return;
    const interval = window.setInterval(() => setOfflineRevision((value) => value + 1), 15000);
    return () => window.clearInterval(interval);
  }, [hasDirty]);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["dashboard", weekStart] });
  const toggleDay = useMutation({
    mutationFn: (args: { dayNumber: number; completed: boolean }) => api.toggleDay({ weekStart, ...args }),
    onSuccess: refresh,
  });
  const resetWeek = useMutation({
    mutationFn: () => api.resetWeek({ weekStart }),
    onSuccess: () => {
      setResetArmed(false);
      refresh();
    },
  });
  const setTrainingPhase = useMutation({
    mutationFn: (phase: TrainingPhase) => api.setTrainingPhase({ phase }),
    onSuccess: refresh,
  });
  const startSession = useMutation({
    mutationFn: async (day: DayPlan) => {
      setStartConflict(null);
      const today = localDateKey();
      if (hasDirtyPending()) {
        // Unsynced drafts are queued per session, so starting a new workout
        // never overwrites one. Flush first so the server sees them in order.
        await flushPendingSession();
        // An unsynced workout still active today stays the workout: abort the
        // new start and stay routed to it (the overlay surfaces it as the
        // active session, with the queued sync banner). Earlier-day drafts
        // and finished-but-unsynced workouts stay queued and never block.
        const activeToday = loadPendingQueue().find((pending) => pending.dirty && pending.status === "active" && pending.sessionDate >= today);
        if (activeToday) {
          return { id: activeToday.remoteId ?? activeToday.localId, resumed: true, conflict: false, aborted: true as const };
        }
      }
      const exerciseData = JSON.stringify(makeSessionData(day, dashboard.data?.sessions ?? [], dashboard.data?.training_phase ?? "cut"));
      const payload = { weekStart, sessionDate: today, dayNumber: day.day, exerciseData };
      const pending = makePendingSession(payload);
      const enqueueOffline = () => {
        savePendingSession(pending);
        queryClient.setQueryData<DashboardData>(["dashboard", weekStart], (current) => current ? overlayPendingSession(current, pending, weekStart) : current);
        return { id: pending.localId, resumed: false, conflict: false };
      };
      let result: Awaited<ReturnType<typeof api.startSession>>;
      try {
        result = await api.startSession({ ...payload, clientRevision: 1, clientUuid: pending.clientUuid });
      } catch {
        return enqueueOffline();
      }
      if (result.conflict) {
        // The server's active session for today may be one this device has
        // already finished but not yet synced: queue the new start behind it.
        const blocking = loadPendingFor(result.id);
        if (blocking && blocking.dirty && blocking.status !== "active") return enqueueOffline();
        const activeDay = dashboard.data?.sessions.find((item) => item.id === result.id)?.day_number;
        setStartConflict(activeDay
          ? `Day ${activeDay} is already in progress today. Finish or discard it before starting Day ${day.day}.`
          : `Another workout is already in progress today. Finish or discard it before starting Day ${day.day}.`);
        return result;
      }
      if (!result.resumed) {
        savePendingSession({ ...pending, remoteId: result.id, dirty: false, revision: result.client_revision });
      }
      return result;
    },
    onSuccess: refresh,
  });
  const restoreSession = useMutation({
    mutationFn: (sessionId: number) => api.restoreSession({ id: sessionId }),
    onSuccess: refresh,
  });
  const resolveStaleSession = useMutation({
    mutationFn: async (args: { session: Session; outcome: "completed" | "abandoned" }) => {
      const { session, outcome } = args;
      // Only this session's queue entry changes; any other queued draft
      // (including an earlier day's) is left as it is.
      const pending = loadPendingFor(session.id);
      const exerciseData = pending ? pending.exerciseData : session.exercise_data;
      const elapsedSeconds = pending ? pending.elapsedSeconds : session.elapsed_seconds;
      const notes = pending ? pending.notes : {};
      savePendingSession(pendingFromLiveSession(session, exerciseData, elapsedSeconds, notes, outcome));
      await flushPendingSession();
    },
    onSuccess: refresh,
  });

  if (dashboard.isPending) {
    return (
      <>
        <ConnectionBanner online={online} state={syncState} />
        <main className="app-shell loading-shell">
          <SafeAreaTopScrim backgroundColor="var(--bg)" />
          <div className="loading-mark" aria-hidden="true" />
          <p>Preparing your training floor…</p>
        </main>
      </>
    );
  }

  if (dashboard.error || !dashboard.data) {
    return (
      <>
        <ConnectionBanner online={online} state={syncState} />
        <main className="app-shell loading-shell">
          <SafeAreaTopScrim backgroundColor="var(--bg)" />
          <p className="display-small">The floor is unavailable.</p>
          <p>Open the dashboard once with a connection to prepare offline mode.</p>
          <button className="primary-button" onClick={() => dashboard.refetch()}>Try again</button>
        </main>
      </>
    );
  }

  const activeSession = dashboard.data.active_session;
  const staleSession = activeSession && isStaleSession(activeSession) ? activeSession : null;
  // An untouched active shell (zero confirmed sets) for a day that already
  // has a completed session this week must not auto-open the logger and
  // shadow the finished workout: the completed session is the record, and
  // the shell is just the leftover template. An explicit Resume still opens
  // it. Real in-progress work (any confirmed set) always auto-opens.
  const activeConfirmedSets = activeSession
    ? parseSessionData(activeSession.exercise_data).exercises.reduce((sum, item) => sum + item.sets.filter((set) => set.confirmed).length, 0)
    : 0;
  const activeShadowedByCompleted = Boolean(
    activeSession && activeConfirmedSets === 0 && dashboard.data.sessions.some((item) =>
      item.id !== activeSession.id && item.status === "completed" && item.week_start === activeSession.week_start && item.day_number === activeSession.day_number),
  );
  if (activeSession && browsingSessionId !== activeSession.id && (!staleSession || staleResumed) && (!activeShadowedByCompleted || staleResumed)) {
    return (
      <>
        <ConnectionBanner online={online} state={syncState} />
        <LiveLogger
          key={activeSession.id}
          session={activeSession}
          sessions={dashboard.data.sessions}
          exerciseNotes={dashboard.data.exercise_notes.filter((item) => item.day_number === activeSession.day_number)}
          legacyNote={dashboard.data.day_notes.find((item) => item.day_number === activeSession.day_number)?.note ?? ""}
          trainingPhase={dashboard.data.training_phase}
          onPhaseChange={(phase) => setTrainingPhase.mutate(phase)}
          onBackToMenu={() => {
            setTab("command");
            setBrowsingSessionId(activeSession.id);
          }}
          onDone={() => {
            setBrowsingSessionId(null);
            void refresh();
          }}
        />
      </>
    );
  }

  const reviewSession = reviewSessionId === null
    ? null
    : dashboard.data.sessions.find((session) => session.id === reviewSessionId && session.status === "completed") ?? null;

  if (reviewSession) {
    return (
      <>
        <ConnectionBanner online={online} state={syncState} />
        <CompletedSessionReview
          key={reviewSession.id}
          session={reviewSession}
          editable={reviewSession.week_start === weekStart}
          onBack={() => setReviewSessionId(null)}
          onSaved={refresh}
        />
      </>
    );
  }

  const completed = dashboard.data.completed_days;
  const nextDay = PROGRAM.find((day) => day.tier !== "BONUS" && !completed.includes(day.day)) ?? null;

  return (
    <>
      <ConnectionBanner online={online} state={syncState} />
      <div className="app-shell">
        <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="main-content">
        {staleSession ? (
          <section className="active-session-banner stale-session-banner" aria-label={`Day ${staleSession.day_number} workout from ${formatSessionDate(staleSession.session_date)} was left open`}>
            <div>
              <p className="kicker">Workout left open</p>
              <h2>Day {staleSession.day_number} · {PROGRAM.find((day) => day.day === staleSession.day_number)?.name ?? "Live session"} — {formatSessionDate(staleSession.session_date)}</h2>
              <p>This workout was never finished, so it stayed open. Close it out here, or just start today's workout below — starting a new day closes this one automatically: a mostly-logged session counts as completed, and anything else can be restored from History.</p>
            </div>
            <div className="stale-session-actions">
              <button className="resume-workout-button" onClick={() => { setBrowsingSessionId(null); setStaleResumed(true); }}>Resume workout <span aria-hidden="true">→</span></button>
              <button className="stale-session-button" disabled={resolveStaleSession.isPending} onClick={() => resolveStaleSession.mutate({ session: staleSession, outcome: "completed" })}>Mark Day {staleSession.day_number} complete</button>
              <button className="stale-session-button danger" disabled={resolveStaleSession.isPending} onClick={() => resolveStaleSession.mutate({ session: staleSession, outcome: "abandoned" })}>Discard Day {staleSession.day_number} session</button>
            </div>
          </section>
        ) : activeSession && (
          <section className="active-session-banner" aria-label={`Day ${activeSession.day_number} workout is active`}>
            <div>
              <p className="kicker">Workout active</p>
              <h2>Day {activeSession.day_number} · {PROGRAM.find((day) => day.day === activeSession.day_number)?.name ?? "Live session"}</h2>
              <p>Your logged sets are safe. The workout clock keeps running while you browse.</p>
            </div>
            <button className="resume-workout-button" onClick={() => { setBrowsingSessionId(null); setStaleResumed(true); }}>Resume workout <span aria-hidden="true">→</span></button>
          </section>
        )}
        {startConflict && (
          <section className="active-session-banner stale-session-banner" role="alert">
            <div>
              <p className="kicker">Workout not started</p>
              <p>{startConflict}</p>
            </div>
            <div className="stale-session-actions">
              <button className="stale-session-button" onClick={() => setStartConflict(null)}>Dismiss</button>
            </div>
          </section>
        )}
        {tab === "command" && (
          <CommandView
            weekStart={weekStart}
            completed={completed}
            sessions={dashboard.data.sessions}
            cardioSessions={dashboard.data.calendar_cardio_sessions ?? []}
            calendarMonth={calendarMonth}
            onCalendarMonthChange={setCalendarMonth}
            trainingPhase={dashboard.data.training_phase}
            nextDay={nextDay}
            activeSession={activeSession}
            onStart={(day) => startSession.mutate(day)}
            onResume={() => { setBrowsingSessionId(null); setStaleResumed(true); }}
            onOpenSession={(sessionId) => setReviewSessionId(sessionId)}
            onToggle={(dayNumber, isComplete) => toggleDay.mutate({ dayNumber, completed: isComplete })}
            resetArmed={resetArmed}
            setResetArmed={setResetArmed}
            onReset={() => resetWeek.mutate()}
          />
        )}
        {tab === "volume" && <VolumeView />}
        {tab === "progress" && <ProgressView sessions={dashboard.data.sessions} bodyWeightLogs={dashboard.data.body_weight_logs} trainingPhase={dashboard.data.training_phase} onPhaseChange={(phase) => setTrainingPhase.mutate(phase)} onWeightSaved={refresh} />}
        {tab === "history" && <HistoryView sessions={dashboard.data.sessions} cardioSessions={dashboard.data.calendar_cardio_sessions ?? []} calendarMonth={calendarMonth} onCalendarMonthChange={setCalendarMonth} totalWorkouts={dashboard.data.total_workouts} onOpenSession={(sessionId) => setReviewSessionId(sessionId)} onRestoreSession={(sessionId) => restoreSession.mutate(sessionId)} restoringSessionId={restoreSession.isPending ? (restoreSession.variables ?? null) : null} />}
      </main>
      <nav className="bottom-nav" aria-label="Dashboard sections">
        <button className={tab === "command" ? "active" : ""} onClick={() => setTab("command")}><span>01</span>Command</button>
        <button className={tab === "volume" ? "active" : ""} onClick={() => setTab("volume")}><span>02</span>Volume</button>
        <button className={tab === "progress" ? "active" : ""} onClick={() => setTab("progress")}><span>03</span>Progress</button>
        <button className={tab === "history" ? "active" : ""} onClick={() => setTab("history")}><span>04</span>History</button>
      </nav>
      </div>
    </>
  );
}

type CardioData = ApiResponse<typeof api, "getCardio">;
type CardioSession = CardioData["protocol_sessions"][number];

function formatCardioDate(localDate: string): string {
  return new Date(`${localDate}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

function CardioProtocol({ weekStart }: { weekStart: string }) {
  const queryClient = useQueryClient();
  const cardio = useQuery({
    queryKey: ["cardio", weekStart],
    queryFn: () => api.getCardio({ weekKey: weekStart, today: localDateKey() }),
    retry: false,
  });
  const override = useMutation({
    mutationFn: (args: { sessionId: number; classification: "protocol" | "break_walk" | "ignored" }) =>
      api.setCardioClassificationOverride(args),
    // Reclassifying changes the C1/C2… calendar marks too, so refresh the
    // dashboard (which feeds both calendars) alongside the cardio section.
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["cardio"] });
      void queryClient.invalidateQueries({ queryKey: ["dashboard", weekStart] });
    },
  });

  if (cardio.isPending) {
    return (
      <section className="cardio-section" aria-label="Cardio protocol">
        <p className="cardio-loading">Loading cardio…</p>
      </section>
    );
  }
  if (cardio.error || !cardio.data) {
    return (
      <section className="cardio-section" aria-label="Cardio protocol">
        <div className="cardio-head">
          <p className="kicker cardio-kicker">Cardio protocol</p>
          <h2>120 minutes a week.</h2>
        </div>
        <p className="cardio-loading">Cardio data needs a connection to load.</p>
        <button className="cardio-retry" onClick={() => void cardio.refetch()}>Try again</button>
      </section>
    );
  }

  const data = cardio.data;
  const { target_min: target } = data;
  // The Command tab scores cardio across the whole Sun–Sat week, so the
  // total, session list, and day strip all share that window.
  const weekDays = Array.from({ length: 7 }, (_, offset) => {
    const date = new Date(`${data.selected_week_key}T12:00:00`);
    date.setDate(date.getDate() + offset);
    const dateKey = localDateKey(date);
    const minutes = data.protocol_sessions
      .filter((session) => session.local_date === dateKey)
      .reduce((sum, session) => sum + session.duration_min, 0);
    return { date, dateKey, minutes };
  });
  const satKey = weekDays[6]?.dateKey ?? data.selected_week_key;
  const sunSatSessions = data.protocol_sessions.filter((session) => session.local_date <= satKey);
  const reviewSessions = data.review_sessions.filter((session) => session.local_date <= satKey);
  const banked = sunSatSessions.reduce((sum, session) => sum + session.duration_min, 0);
  const remaining = Math.max(0, target - banked);
  const surplus = Math.max(0, banked - target);
  const fillPct = Math.min(100, (banked / target) * 100);
  const isClosed = localDateKey() > satKey;

  let verdict: string;
  if (banked >= target) verdict = surplus > 0 ? `+${surplus}m over target` : "Target met";
  else if (isClosed) verdict = `Closed · ${banked} / ${target}m (-${remaining}m)`;
  else verdict = `${remaining}m short · ${new Date().getDay() === 6 ? "today closes it" : "Saturday closes it"}`;
  const closedShort = banked < target && isClosed;

  const reclassify = (session: CardioSession, classification: "protocol" | "break_walk" | "ignored") =>
    override.mutate({ sessionId: session.id, classification });

  return (
    <section className="cardio-section" aria-label="Cardio protocol">
      <div className="cardio-head">
        <div>
          <p className="kicker cardio-kicker">Cardio protocol · Sun–Sat · 130 bpm</p>
          <h2>Treadmill minutes are the score.</h2>
        </div>
        <div className="cardio-badges">
          {data.mode === "baseline" && <span className="cardio-badge baseline">Baseline week</span>}
          <span className="cardio-badge" aria-label={`Cardio streak: ${data.streak} weeks`}>
            Streak {data.streak} wk
          </span>
        </div>
      </div>

      <div className="cardio-hero">
        <p className="cardio-total">
          <strong>{banked}</strong><span> / {target} min</span>
        </p>
        <div
          className="cardio-bar"
          role="progressbar"
          aria-label={`Cardio minutes this week: ${banked} of ${target}`}
          aria-valuemin={0}
          aria-valuemax={target}
          aria-valuenow={Math.min(banked, target)}
        >
          <div className="cardio-fill" style={{ width: `${fillPct}%` }} />
          {surplus > 0 && <div className="cardio-surplus" aria-hidden="true" />}
          {[30, 60, 90].filter((tick) => tick < target).map((tick) => (
            <span key={tick} className="cardio-tick" style={{ left: `${(tick / target) * 100}%` }} aria-hidden="true" />
          ))}
        </div>
        <div className="cardio-tick-labels" aria-hidden="true">
          {[30, 60, 90].filter((tick) => tick < target).map((tick) => (
            <span key={tick} style={{ left: `${(tick / target) * 100}%` }}>{tick}</span>
          ))}
        </div>
        <div className="cardio-verdict-row">
          <span>{surplus > 0 ? `${surplus} min past target` : remaining > 0 ? `${remaining} min remaining` : "Target cleared"}</span>
          <span className={closedShort ? "cardio-verdict closed" : "cardio-verdict"}>{verdict}</span>
        </div>
      </div>

      <div className="cardio-days" aria-label="Cardio minutes Sunday through Saturday this week">
        {weekDays.map(({ date, dateKey, minutes }) => {
          const isToday = dateKey === localDateKey();
          const heightPct = Math.max(6, Math.min(100, (minutes / 30) * 100));
          return (
            <div
              key={dateKey}
              className={`cardio-day ${isToday ? "today" : ""} ${dateKey > localDateKey() ? "upcoming" : ""}`}
              aria-label={`${date.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}: ${minutes} protocol minutes${isToday ? ", today" : ""}`}
            >
              <span className="cardio-day-bar">
                <span className={`cardio-day-fill ${minutes > 0 ? "hit" : ""}`} style={{ height: `${heightPct}%` }} />
              </span>
              <span className="cardio-day-min">{minutes}</span>
              <span className="cardio-day-tag">{date.toLocaleDateString(undefined, { weekday: "short" })}</span>
              <span className="cardio-day-date">{isToday ? "Today" : date.toLocaleDateString(undefined, { month: "short", day: "numeric" })}</span>
            </div>
          );
        })}
      </div>

      <div className="cardio-sessions">
        <p className="cardio-list-label">Sun–Sat this week · protocol sessions</p>
        {sunSatSessions.length === 0 ? (
          <p className="cardio-empty">No protocol sessions banked Sun–Sat yet.</p>
        ) : (
          <ul>
            {sunSatSessions.map((session, index) => (
              <li key={session.id}>
                <div>
                  <b>C{index + 1} · {formatCardioDate(session.local_date)}</b>
                  <span>{session.duration_min} min · {session.kcal} kcal{session.avg_hr !== null ? ` · ${session.avg_hr} bpm avg` : ""}</span>
                </div>
                <button
                  className="cardio-reclassify"
                  aria-label={`Reclassify ${formatCardioDate(session.local_date)} session as a break walk`}
                  onClick={() => reclassify(session, "break_walk")}
                >
                  Break walk
                </button>
              </li>
            ))}
          </ul>
        )}
        {data.break_walk_count > 0 && (
          <p className="cardio-break-note">
            {data.break_walk_count} break {data.break_walk_count === 1 ? "walk" : "walks"} · {data.break_walk_min} min · tracked, never counted
          </p>
        )}
      </div>

      {reviewSessions.length > 0 && (
        <div className="cardio-review">
          <p>Borderline {reviewSessions.length === 1 ? "walk" : "walks"} — the burn rate sits on the line. Your call:</p>
          {reviewSessions.map((session) => (
            <div key={session.id} className="cardio-review-row">
              <span>{formatCardioDate(session.local_date)} · {session.duration_min} min · {session.kcal} kcal · {session.classification_reason}</span>
              <div>
                <button aria-label={`Count ${formatCardioDate(session.local_date)} walk toward the protocol`} onClick={() => reclassify(session, "protocol")}>Count</button>
                <button aria-label={`Ignore ${formatCardioDate(session.local_date)} walk`} onClick={() => reclassify(session, "ignored")}>Ignore</button>
              </div>
            </div>
          ))}
        </div>
      )}

      <p className="cardio-foot">Sessions sync in from Apple Health automatically — Muse classifies them, you only settle the borderline ones.</p>
    </section>
  );
}

function CommandView({
  weekStart,
  completed,
  sessions,
  cardioSessions,
  calendarMonth,
  onCalendarMonthChange,
  trainingPhase,
  nextDay,
  activeSession,
  onStart,
  onResume,
  onOpenSession,
  onToggle,
  resetArmed,
  setResetArmed,
  onReset,
}: {
  weekStart: string;
  completed: number[];
  sessions: Session[];
  cardioSessions: CalendarCardioSession[];
  calendarMonth: Date;
  onCalendarMonthChange: (month: Date) => void;
  trainingPhase: TrainingPhase;
  nextDay: DayPlan | null;
  activeSession: Session | null;
  onStart: (day: DayPlan) => void;
  onResume: () => void;
  onOpenSession: (sessionId: number) => void;
  onToggle: (day: number, completed: boolean) => void;
  resetArmed: boolean;
  setResetArmed: (value: boolean) => void;
  onReset: () => void;
}) {
  const minSecured = completed.includes(1) && completed.includes(2);
  const recommendedSecured = [1, 2, 3, 4].every((day) => completed.includes(day));
  const activeConfirmedSets = activeSession
    ? parseSessionData(activeSession.exercise_data).exercises.reduce((sum, item) => sum + item.sets.filter((set) => set.confirmed).length, 0)
    : -1;
  const queueCompleted = completed.filter((day) => PROGRAM.find((plan) => plan.day === day)?.tier !== "BONUS");
  // A stale (previous-day) session never blocks starting today's workout:
  // the start supersedes it server-side and its logged sets stay on record.
  const activeBlocksStart = activeSession !== null && !isStaleSession(activeSession);

  return (
    <>
      <section className="week-intro">
        <div>
          <p className="kicker">Week · {formatWeek(weekStart)}</p>
          <p className="week-status">{queueCompleted.length}<span>/5</span></p>
        </div>
        <div className="tier-status" aria-label="Weekly tier status">
          <span className={minSecured ? "secured" : ""}>MIN {minSecured ? "secured" : `${completed.filter((d) => d <= 2).length}/2`}</span>
          <span className={recommendedSecured ? "secured" : ""}>REC {recommendedSecured ? "secured" : `${completed.filter((d) => d <= 4).length}/4`}</span>
        </div>
      </section>

      <CardioProtocol key={weekStart} weekStart={weekStart} />

      <section className="queue-section">
        <div className="section-heading">
          <div><p className="kicker">Ranked queue</p><h2>Cut from the bottom.</h2></div>
          {!resetArmed ? (
            <button className="text-button" onClick={() => setResetArmed(true)}>Reset week</button>
          ) : (
            <div className="reset-confirm"><button onClick={onReset}>Reset now</button><button onClick={() => setResetArmed(false)}>Cancel</button></div>
          )}
        </div>
        <div className="queue-list">
          {PROGRAM.map((day) => {
            const isBonus = day.tier === "BONUS";
            const done = !isBonus && completed.includes(day.day);
            const isNext = !isBonus && nextDay?.day === day.day;
            const isActive = activeSession?.day_number === day.day;
            const completedSession = sessions.find((session) =>
              session.week_start === weekStart && session.day_number === day.day && session.status === "completed",
            );
            // The active session for this day is an untouched shell while a
            // completed session holds the real work: offer the record (Open),
            // not the empty template (Resume).
            const shadowedActive = isActive && activeConfirmedSets === 0 && Boolean(completedSession);
            return (
              <article key={day.day} className={`queue-row ${done ? "done" : ""} ${isNext ? "is-next" : ""} ${isActive ? "is-active" : ""} ${isBonus ? "is-bonus" : ""}`}>
                {isBonus ? (
                  <div className="completion-toggle bonus-static" aria-hidden="true"><span>Sat</span></div>
                ) : (
                <button
                  className="completion-toggle"
                  aria-label={`${done ? "Mark incomplete" : "Mark complete"}: Day ${day.day} ${day.name}`}
                  aria-pressed={done}
                  onClick={() => onToggle(day.day, !done)}
                >
                  <span>{done ? "✓" : `0${day.day}`}</span>
                </button>
                )}
                <div className="queue-copy">
                  <div><span className={`tier tier-${day.tier.toLowerCase()}`}>{day.tier}</span>{isNext && <span className="next-inline">next</span>}</div>
                  <h3>{day.name}</h3>
                  <p>{isBonus ? `${day.exercises.length} suggestions · ${day.focus}` : `${day.exercises.length} movements · ${day.focus}`}</p>
                  <p className="queue-coaching">{workoutCoachingSummary(day, sessions, activeSession?.id ?? -1, trainingPhase)}</p>
                </div>
                {shadowedActive && completedSession ? (
                  <button className="row-open" aria-label={`Open completed Day ${day.day} ${day.name}`} onClick={() => onOpenSession(completedSession.id)}>Open</button>
                ) : isActive ? (
                  <button className="row-start" aria-label={`Resume active Day ${day.day} ${day.name} workout`} onClick={onResume}>Resume</button>
                ) : isBonus ? (
                  activeBlocksStart ? (
                    <span className="row-done-label">Workout active</span>
                  ) : (
                    <button className="row-start" aria-label={`Start Day ${day.day} ${day.name}`} onClick={() => onStart(day)}>Start</button>
                  )
                ) : completedSession ? (
                  <button className="row-open" aria-label={`Open completed Day ${day.day} ${day.name}`} onClick={() => onOpenSession(completedSession.id)}>Open</button>
                ) : !done && !activeBlocksStart ? (
                  <button className="row-start" aria-label={`Start Day ${day.day} ${day.name}`} onClick={() => onStart(day)}>Start</button>
                ) : !done ? (
                  <span className="row-done-label">Workout active</span>
                ) : (
                  <span className="row-done-label">Done</span>
                )}
              </article>
            );
          })}
        </div>
      </section>

      <WorkoutCalendar idSuffix="command" sessions={sessions} cardioSessions={cardioSessions} month={calendarMonth} onMonthChange={onCalendarMonthChange} onOpenSession={onOpenSession} />

      <ProgramReference />
    </>
  );
}

function programClipboardText(): string {
  const rationale = PROGRAM_RATIONALE.map((item, index) => `${index + 1}. ${item}`).join("\n");
  const days = PROGRAM.map((day) => {
    const exercises = day.exercises.map((exercise) => `   - ${exercise.name}: ${exercise.target}`).join("\n");
    return `DAY ${day.day} · ${day.tier} · ${day.name}\nFocus: ${day.focus}\n${exercises}`;
  }).join("\n\n");
  const cardio = [
    "120 minutes per week at ~130 bpm on the treadmill.",
    "Treadmill minutes are the score — break walks are tracked but never count toward the protocol.",
  ].join("\n");
  const dailyTargets = [
    "Calories: 2,000 kcal",
    "Protein: 200 g",
    "Carbs: 140 g",
    "Fat: 68 g",
  ].join("\n");
  return `WORKOUT PLAN — TIERED (v1 FINAL)\n\nRATIONALE\n${rationale}\n\nFULL PROGRAM\n${days}\n\nCARDIO PROTOCOL\n${cardio}\n\nDAILY TARGETS\n${dailyTargets}`;
}

function ProgramReference() {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");

  const copyProgram = async () => {
    const text = programClipboardText();
    try {
      await navigator.clipboard.writeText(text);
      setCopyState("copied");
    } catch {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.setAttribute("readonly", "");
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      const copied = document.execCommand("copy");
      textarea.remove();
      setCopyState(copied ? "copied" : "failed");
    }
    window.setTimeout(() => setCopyState("idle"), 2200);
  };

  return (
    <section className="program-reference" aria-labelledby="program-reference-title">
      <header className="program-reference-heading">
        <div>
          <p className="kicker">Program reference</p>
          <h2 id="program-reference-title">The full plan.</h2>
          <p>Every session, prescription, and the logic behind the ranked queue.</p>
        </div>
        <button className="copy-program" onClick={() => void copyProgram()} aria-live="polite">
          {copyState === "copied" ? "Copied" : copyState === "failed" ? "Copy failed" : "Copy full program"}
        </button>
      </header>

      <div className="rationale-block">
        <h3>Why it is built this way</h3>
        <ol>
          {PROGRAM_RATIONALE.map((item) => <li key={item}>{item}</li>)}
        </ol>
      </div>

      <div className="program-days">
        {PROGRAM.map((day) => (
          <article className="program-day" key={day.day}>
            <div className="program-day-heading">
              <span className="program-day-number">0{day.day}</span>
              <div>
                <span className={`tier tier-${day.tier.toLowerCase()}`}>{day.tier}</span>
                <h3>{day.name}</h3>
                <p>{day.focus}</p>
              </div>
            </div>
            <ol className="program-exercises">
              {day.exercises.map((exercise) => (
                <li key={exercise.name}>
                  <span>{exercise.name}{exercise.optional ? " · optional" : ""}</span>
                  <b>{exercise.target}</b>
                </li>
              ))}
            </ol>
          </article>
        ))}
      </div>
    </section>
  );
}

type Suggestion = {
  tone: "increase" | "stay" | "deload" | "baseline";
  text: string;
  rationale: string;
  rule: string;
  nextDelta?: number;
  flag?: string;
};

function canonicalMovementName(name: string): string {
  const normalized = name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (normalized === "db lateral raise" || normalized === "lateral raise") return "lateral raise";
  if (normalized === "single arm cable row" || normalized === "cable row") return "cable row";
  return normalized;
}

function matchingExercise(session: Session, exerciseName: string): ExerciseLog | undefined {
  const needle = canonicalMovementName(exerciseName);
  return parseSessionData(session.exercise_data).exercises.find((item) => canonicalMovementName(item.name) === needle);
}

function planForHistoricalExercise(session: Session, exercise: ExerciseLog, fallback: ExercisePlan): ExercisePlan {
  const day = PROGRAM.find((item) => item.day === session.day_number);
  return day?.exercises.find((item) => canonicalMovementName(item.name) === canonicalMovementName(exercise.name)) ?? fallback;
}

function repRange(plan: ExercisePlan): { min: number; max: number } | null {
  if (plan.category === "conditioning") return null;
  const prescription = plan.target.match(/×\s*(\d+(?:\.\d+)?)(?:\s*[–-]\s*(\d+(?:\.\d+)?))?/);
  if (prescription) {
    const min = Number(prescription[1]);
    const max = Number(prescription[2] ?? prescription[1]);
    if (Number.isFinite(min) && Number.isFinite(max)) return { min, max };
  }
  if (!plan.reps) return null;
  const fallback = Number(plan.reps);
  return Number.isFinite(fallback) ? { min: fallback, max: fallback } : null;
}

function exerciseAssessment(exercise: ExerciseLog, plan: ExercisePlan) {
  const range = repRange(plan);
  const expectedSets = Math.max(1, plan.sets || exercise.sets.length);
  const prescribed = exercise.sets.slice(0, expectedSets);
  if (!range) {
    const successfulSets = prescribed.filter((set) => set.confirmed).length;
    return {
      allHit: prescribed.length >= expectedSets && successfulSets === expectedSets,
      ratio: successfulSets / expectedSets,
      missedSets: Math.max(0, expectedSets - successfulSets),
      missedReps: 0,
    };
  }
  const completedReps = prescribed.reduce((sum, set) => {
    const reps = Number(set.reps);
    return sum + (set.confirmed && Number.isFinite(reps) ? Math.min(reps, range.min) : 0);
  }, 0);
  const confirmedSets = prescribed.filter((set) => set.confirmed);
  const successfulSets = confirmedSets.filter((set) => Number(set.reps) >= range.min).length;
  const missedReps = confirmedSets.reduce((sum, set) => {
    const reps = Number(set.reps);
    return sum + (Number.isFinite(reps) ? Math.max(0, range.min - reps) : range.min);
  }, 0);
  return {
    allHit: prescribed.length >= expectedSets && successfulSets === expectedSets,
    ratio: completedReps / Math.max(1, expectedSets * range.min),
    missedSets: Math.max(0, expectedSets - confirmedSets.length),
    missedReps,
  };
}

function loggedLoad(exercise: ExerciseLog, plan: ExercisePlan): { value: number; unit: LoadUnit } | null {
  const set = [...exercise.sets].reverse().find((item) => item.weight.trim() && item.confirmed);
  if (!set) return null;
  const rawWeight = set.weight.trim();
  const percentRange = rawWeight.match(/^(\d+(?:\.\d+)?)\s*[–-]\s*(\d+(?:\.\d+)?)\s*%$/);
  if (percentRange) {
    const low = Number(percentRange[1]);
    const high = Number(percentRange[2]);
    if (Number.isFinite(low) && Number.isFinite(high)) return { value: (low + high) / 2, unit: "percent" };
  }
  if (set.unit === "percent") {
    const bareRange = rawWeight.match(/^(\d+(?:\.\d+)?)\s*[–-]\s*(\d+(?:\.\d+)?)$/);
    if (bareRange) {
      const low = Number(bareRange[1]);
      const high = Number(bareRange[2]);
      if (Number.isFinite(low) && Number.isFinite(high)) return { value: (low + high) / 2, unit: "percent" };
    }
  }
  const composite = rawWeight.match(/^(\d+(?:\.\d+)?)\s*plates?\s*\+\s*(\d+(?:\.\d+)?)(?:\s*\/\s*side)?/i);
  if (composite) {
    const plates = Number(composite[1]);
    const sideLb = Number(composite[2]);
    if (Number.isFinite(plates) && Number.isFinite(sideLb)) return { value: plates + sideLb / 100, unit: "plates" };
  }
  const match = rawWeight.match(/^\s*(\d+(?:\.\d+)?)\s*(lb|lbs?|plates?|%|level)?/i);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return null;
  const textUnit = match[2]?.toLowerCase();
  const unit: LoadUnit = set.unit ?? (textUnit?.startsWith("plate") ? "plates" : textUnit === "%" ? "percent" : textUnit === "level" ? "level" : defaultLoadUnit(plan, set.weight));
  return { value, unit };
}

function formatLoad(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1).replace(/\.0$/, "");
}

function displayLoggedLoad(load: { value: number; unit: LoadUnit }, plan: ExercisePlan): string {
  if (load.unit === "plates") {
    const wholePlates = Math.floor(load.value);
    const sideLb = Math.round((load.value - wholePlates) * 100);
    if (sideLb > 0) return `${wholePlates} plates + ${sideLb}/side`;
    return `${formatLoad(load.value)} plates${plan.load?.includes("/side") ? "/side" : plan.load?.includes("total") ? " total" : ""}`;
  }
  if (load.unit === "percent") return `${formatLoad(load.value)}%`;
  if (load.unit === "level") return `level ${formatLoad(load.value)}`;
  return `${formatLoad(load.value)} lb${plan.load?.includes("/side") ? "/side" : ""}`;
}

function averageRpe(values: number[]): number | null {
  if (values.length === 0) return null;
  return Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 10) / 10;
}

function movementRpe(exercise: ExerciseLog): number | null {
  const setRpes = exercise.sets
    .map((set) => set.rpe)
    .filter((value): value is number => value !== undefined);
  return averageRpe(setRpes) ?? exercise.rpe ?? null;
}

function lastSessionEvidence(exercise: ExerciseLog, plan: ExercisePlan): string {
  const expectedSets = Math.max(1, plan.sets || exercise.sets.length);
  const prescribed = exercise.sets.slice(0, expectedSets);
  const confirmedSets = prescribed.filter((set) => set.confirmed);
  const repValues = confirmedSets.map((set) => Number(set.reps)).filter(Number.isFinite);
  const totalReps = repValues.reduce((sum, reps) => sum + reps, 0);
  const range = repRange(plan);
  const load = loggedLoad(exercise, plan);
  const loadText = load ? displayLoggedLoad(load, plan) : "load not logged";
  const repText = range
    ? `${totalReps}/${expectedSets * range.min} minimum target reps across ${confirmedSets.length}/${expectedSets} sets`
    : confirmedSets.length > 0
      ? `${confirmedSets.length}/${expectedSets} work sets logged`
      : "no work sets confirmed";
  return `Last session: ${loadText} · ${repText} · RPE ${movementRpe(exercise) ?? "not logged"}.`;
}

function holdSuggestion(text: string, phase: TrainingPhase, rationale: string, rule: string, flag?: string): Suggestion {
  return {
    tone: "stay",
    text: phase === "cut" ? `${text} · Hold = win on a cut, strength preserved` : text,
    rationale,
    rule,
    ...(flag ? { flag } : {}),
  };
}

function progressionSuggestion(sessions: Session[], activeId: number, plan: ExercisePlan, phase: TrainingPhase): Suggestion {
  const history = sessions
    .filter((item) => item.id !== activeId && item.status === "completed")
    .sort((a, b) => b.session_date.localeCompare(a.session_date) || b.id - a.id)
    .map((item) => ({ session: item, exercise: matchingExercise(item, plan.name) }))
    .filter((item): item is { session: Session; exercise: ExerciseLog } => Boolean(item.exercise))
    .map((item) => ({ ...item, historicalPlan: planForHistoricalExercise(item.session, item.exercise, plan) }))
    .filter((item) => sameMovementIdentity(item.session, item.exercise, plan));
  const latest = history[0];
  if (!latest) {
    return {
      tone: "baseline",
      text: "— First session sets your baseline",
      rationale: "No completed session matches this movement yet. Log the load, completed reps, and RPE for each set today so the next prescription has evidence.",
      rule: "Baseline",
    };
  }

  const latestAssessment = exerciseAssessment(latest.exercise, latest.historicalPlan);
  const prior = history[1];
  const load = loggedLoad(latest.exercise, latest.historicalPlan);
  const loadText = load === null ? "the last load" : displayLoggedLoad(load, plan);
  const latestRpe = movementRpe(latest.exercise);
  const evidence = lastSessionEvidence(latest.exercise, latest.historicalPlan);
  const explain = (rule: string, why: string) => `${evidence} Rule fired: ${rule}. ${why}`;
  const stallWindow = phase === "cut" ? 4 : 3;
  const recentWindow = history.slice(0, stallWindow).reverse();
  const recentLoads = recentWindow.map((item) => loggedLoad(item.exercise, item.historicalPlan));
  const recentRpes = recentWindow.map((item) => movementRpe(item.exercise));
  const sameLoad = recentLoads.length === stallWindow && recentLoads.every((item) => item !== null && item.value === recentLoads[0]?.value && item.unit === recentLoads[0]?.unit);
  const risingRpe = recentRpes.length === stallWindow && recentRpes.every((rpe) => rpe !== null) && recentRpes.every((rpe, index) => index === 0 || Number(recentRpes[index - 1]) < Number(rpe));
  const sustainedHighRpe = recentRpes.length === stallWindow && recentRpes.every((rpe) => rpe !== null && rpe >= 9.5);
  const stallRisk = sameLoad && (risingRpe || sustainedHighRpe);
  const stallFlag = stallRisk
    ? risingRpe
      ? `Stall risk · RPE ${recentRpes.join(" → ")} at ${loadText}`
      : `Stall risk · RPE held at 9.5+ (${recentRpes.join(" → ")}) at ${loadText}`
    : undefined;

  if (stallRisk && latestAssessment.allHit) {
    const rule = risingRpe ? `${stallWindow} same-load sessions with rising RPE` : `${stallWindow} same-load sessions with RPE held at 9.5+`;
    return holdSuggestion(
      risingRpe
        ? `● Hold ${loadText} — effort climbed ${stallWindow} sessions in a row`
        : `● Hold ${loadText} — RPE held at 9.5+ for ${stallWindow} sessions in a row`,
      phase,
      explain(rule, risingRpe
        ? "The reps cleared, but rising effort says recovery or readiness has not earned more load."
        : "The reps cleared, but effort has been pinned at 9.5+ at the same load, so more load has not been earned."),
      rule,
      stallFlag,
    );
  }

  if (latestRpe !== null && !latestAssessment.allHit) {
    const priorAssessment = prior ? exerciseAssessment(prior.exercise, prior.historicalPlan) : null;
    const priorRpe = prior ? movementRpe(prior.exercise) : null;
    const repeatedHighMiss = latestRpe >= 9 && priorAssessment !== null && !priorAssessment.allHit && (priorRpe ?? 0) >= 9;
    const missReason = latestAssessment.missedSets > 0
      ? `${latestAssessment.missedSets} ${latestAssessment.missedSets === 1 ? "set" : "sets"} missed`
      : `${latestAssessment.missedReps || "some"} ${latestAssessment.missedReps === 1 ? "rep" : "reps"} missed`;
    if (latestRpe <= 8) {
      const rule = "incomplete target at RPE 8 or below";
      return holdSuggestion(
        `● Hold ${loadText} — ${missReason} at RPE ${latestRpe}; likely an off day`,
        phase,
        explain(rule, "The load stays put for one clean retry because effort was not high enough to prove the weight itself is the limiter."),
        rule,
      );
    }
    if (repeatedHighMiss) {
      const rule = "two consecutive misses at RPE 9+";
      const rationale = explain(rule, "Two straight sessions missed the target at RPE 9 or above, so the load itself is the limiter and comes down about 10% to restore clean volume.");
      if (load?.unit === "lb") {
        const increment = plan.category === "compound" ? 5 : 2.5;
        const deload = Math.floor((load.value * 0.9) / increment) * increment;
        if (deload > 0 && deload < load.value) return { tone: "deload", text: `▼ Deload to ${formatLoad(deload)} lb — two straight misses at RPE 9+`, rationale, rule };
      }
      return { tone: "deload", text: "▼ Reduce the last load by about 10% — two straight misses at RPE 9+", rationale, rule };
    }
    const rule = "incomplete target at RPE 9+";
    return holdSuggestion(
      `● Hold ${loadText} — ${missReason} at RPE ${latestRpe}`,
      phase,
      explain(rule, "The target was not completed, so adding load would outrun performance."),
      rule,
    );
  }

  if (latestRpe === null && (latestAssessment.ratio < 0.7 || (!latestAssessment.allHit && prior && !exerciseAssessment(prior.exercise, prior.historicalPlan).allHit))) {
    const rule = "severe or repeated misses without RPE";
    const rationale = explain(rule, "Without an effort rating, repeated performance failure is the strongest available signal, so the engine reduces load to restore clean volume.");
    if (load?.unit === "lb") {
      const increment = plan.category === "compound" ? 5 : 2.5;
      const deload = Math.floor((load.value * 0.9) / increment) * increment;
      if (deload > 0 && deload < load.value) return { tone: "deload", text: `▼ Deload to ${formatLoad(deload)} lb — repeated misses; no RPE logged`, rationale, rule };
    }
    return { tone: "deload", text: "▼ Reduce the last load by about 10% — repeated misses; no RPE logged", rationale, rule };
  }

  if (!latestAssessment.allHit) {
    const missed = latestAssessment.missedSets;
    const reason = missed > 0
      ? `${missed} ${missed === 1 ? "set" : "sets"} missed last time`
      : `${latestAssessment.missedReps || "Some"} ${latestAssessment.missedReps === 1 ? "rep" : "reps"} missed last time`;
    const rule = "incomplete target without RPE";
    return holdSuggestion(
      `● Stay at ${loadText} — ${reason}; no RPE logged`,
      phase,
      explain(rule, "The engine needs a complete target before progressing and will not infer readiness without an effort rating."),
      rule,
    );
  }

  const range = repRange(plan);
  const loggedReps = latest.exercise.sets.slice(0, plan.sets).map((set) => Number(set.reps)).filter(Number.isFinite);
  const lowestLogged = loggedReps.length > 0 ? Math.min(...loggedReps) : range?.min ?? 0;

  if (latestRpe !== null && latestRpe >= 9.5) {
    const rule = "completed target at RPE 9.5 or above";
    return holdSuggestion(
      `● Hold ${loadText} — average RPE ${latestRpe} at ${loadText}`,
      phase,
      explain(rule, "You completed the work, but average set RPE is at or above 9.5 — essentially no repetitions left in reserve — so the same load is the productive choice."),
      rule,
    );
  }

  if (plan.category === "compound" && range && range.max > range.min && lowestLogged < range.max) {
    const rule = "compound double progression: add reps before load";
    const repReason = latestRpe === null ? "all reps hit; no RPE logged" : `all prescribed reps completed; average set RPE ${latestRpe}`;
    return {
      tone: "increase",
      text: `▲ Try ${Math.min(range.max, lowestLogged + 1)} reps at ${loadText} — ${repReason}`,
      rationale: explain(rule, "The bottom of the rep range cleared, but not every set reached the top, so reps progress before weight."),
      rule,
    };
  }

  if (latestRpe !== null && latestRpe <= 7 && load?.unit === "lb" && plan.category === "compound") {
    const rule = "all target reps completed at RPE 7 or below";
    return {
      tone: "increase",
      text: `▲ Try ${formatLoad(load.value + 10)} lb — all prescribed reps completed; average set RPE ${latestRpe}; undertraining signal`,
      rationale: explain(rule, "The target was clean with at least three reps in reserve, so a 10 lb jump is warranted."),
      rule,
      nextDelta: 10,
    };
  }

  if (plan.category === "compound") {
    const reason = latestRpe === null ? "all reps hit; no RPE logged" : `all prescribed reps completed; average set RPE ${latestRpe}`;
    const rule = "compound target completed below maximal effort";
    const rationale = explain(rule, "The standard compound progression is one small load step because the full prescription cleared without an RPE 10 cap.");
    if (load?.unit === "plates") return { tone: "increase", text: `▲ Add one small plate increment — ${reason}`, rationale, rule };
    if (load?.unit === "percent") return { tone: "increase", text: `▲ Increase the percentage slightly — ${reason}`, rationale, rule };
    if (load?.unit === "level") return { tone: "increase", text: `▲ Increase one level — ${reason}`, rationale, rule };
    return load === null
      ? { tone: "increase", text: `▲ Add 5 lb — ${reason}`, rationale, rule, nextDelta: 5 }
      : { tone: "increase", text: `▲ Try ${formatLoad(load.value + 5)} lb — ${reason}`, rationale, rule, nextDelta: 5 };
  }

  if (plan.category === "conditioning") {
    const lastMinutes = Number(latest.exercise.sets[0]?.reps);
    const rule = "conditioning interval completed";
    const rationale = explain(rule, "A small time increase progresses work without forcing a large intensity jump.");
    return Number.isFinite(lastMinutes)
      ? { tone: "increase", text: `▲ Try ${lastMinutes + 5} min — last interval completed`, rationale, rule }
      : { tone: "increase", text: "▲ Add a small interval — last work completed", rationale, rule };
  }

  const rpeReason = latestRpe === null ? "all reps hit; no RPE logged" : `all prescribed reps completed; average set RPE ${latestRpe}`;
  if (range && range.max > range.min && lowestLogged < range.max) {
    const rule = "isolation double progression: add reps before load";
    return {
      tone: "increase",
      text: `▲ Try ${Math.min(range.max, lowestLogged + 1)} reps at ${loadText} — ${rpeReason}`,
      rationale: explain(rule, "The bottom of the rep range cleared, but not every set reached the top, so reps progress before weight."),
      rule,
    };
  }
  const rule = "isolation target completed: add the smallest load step";
  const rationale = explain(rule, "All prescribed reps cleared, so the engine advances load conservatively to protect execution quality.");
  if (load?.unit === "lb") return { tone: "increase", text: `▲ Try ${formatLoad(load.value + 2.5)} lb — ${rpeReason}`, rationale, rule, nextDelta: 2.5 };
  if (load?.unit === "plates") return { tone: "increase", text: `▲ Add one small plate increment — ${rpeReason}`, rationale, rule };
  if (load?.unit === "percent") return { tone: "increase", text: `▲ Increase the percentage slightly — ${rpeReason}`, rationale, rule };
  if (load?.unit === "level") return { tone: "increase", text: `▲ Increase one level — ${rpeReason}`, rationale, rule };
  const lastReps = Number(latest.exercise.sets[0]?.reps);
  return Number.isFinite(lastReps)
    ? { tone: "increase", text: `▲ Try ${lastReps + 1} reps — ${rpeReason}`, rationale, rule }
    : { tone: "increase", text: `▲ Add a little work — ${rpeReason}`, rationale, rule };
}

function compactMovementNames(names: string[]): string {
  if (names.length === 0) return "";
  if (names.length <= 2) return names.join(" and ");
  return `${names[0]}, ${names[1]} +${names.length - 2}`;
}

function workoutCoachingSummary(day: DayPlan, sessions: Session[], activeId: number, phase: TrainingPhase): string {
  if (day.tier === "BONUS") {
    return "Bonus round: free pump, dealer's choice — machines and cables, RPE 6-7, 15-20 reps, 30-40 minutes, and vary it from Day 5. Log what you did; nothing here is owed, counted, or chased later.";
  }
  const required = day.exercises.filter((exercise) => !exercise.optional);
  const evaluated = required.map((exercise) => ({ exercise, suggestion: progressionSuggestion(sessions, activeId, exercise, phase) }));
  const stalled = evaluated.filter(({ suggestion }) => Boolean(suggestion.flag)).map(({ exercise }) => exercise.name);
  const deloading = evaluated.filter(({ suggestion }) => suggestion.tone === "deload").map(({ exercise }) => exercise.name);
  const progressing = evaluated.filter(({ suggestion }) => suggestion.tone === "increase").map(({ exercise }) => exercise.name);
  const holding = evaluated.filter(({ suggestion }) => suggestion.tone === "stay" && !suggestion.flag).map(({ exercise }) => exercise.name);
  const baselines = evaluated.filter(({ suggestion }) => suggestion.tone === "baseline").map(({ exercise }) => exercise.name);
  const clauses: string[] = [];
  if (progressing.length > 0) clauses.push(`Progress ${compactMovementNames(progressing)} because the last targets cleared`);
  if (holding.length > 0) clauses.push(`hold ${compactMovementNames(holding)} because reps or effort have not earned more load`);
  if (stalled.length > 0) clauses.push(`watch ${compactMovementNames(stalled)} for rising RPE at the same load`);
  if (deloading.length > 0) clauses.push(`deload ${compactMovementNames(deloading)} after severe or repeated misses`);
  if (baselines.length > 0) clauses.push(`establish ${compactMovementNames(baselines)} with load, reps, and RPE`);
  if (clauses.length === 0) return "Coach plan: execute today's prescription and grade every set's RPE for the next decision.";
  return `Coach plan: ${clauses.join("; ")}.`;
}

const RPE_OPTIONS = [1, 2, 3, 4, 5, 6, 6.5, 7, 7.5, 8, 8.5, 9, 9.5, 10] as const;

function loadUnitLabel(unit: LoadUnit): string {
  return unit === "percent" ? "%" : unit;
}

function LiveLogger({
  session,
  sessions,
  exerciseNotes,
  legacyNote,
  trainingPhase,
  onPhaseChange,
  onBackToMenu,
  onDone,
}: {
  session: Session;
  sessions: Session[];
  exerciseNotes: ExerciseNote[];
  legacyNote: string;
  trainingPhase: TrainingPhase;
  onPhaseChange: (phase: TrainingPhase) => void;
  onBackToMenu: () => void;
  onDone: () => void;
}) {
  const queryClient = useQueryClient();
  const storedPending = loadPendingFor(session.id);
  const pendingMatches = Boolean(
    storedPending &&
    (storedPending.dirty || storedPending.revision > session.client_revision),
  );
  const ownDayExerciseNotes = exerciseNotes.filter((item) => item.day_number === session.day_number);
  const storedNoteByExercise = new Map(
    ownDayExerciseNotes.filter((item) => item.note.trim()).map((item) => [item.exercise_name, item.note]),
  );
  const [data, setData] = useState<SessionData>(() => parseSessionData(pendingMatches && storedPending ? storedPending.exerciseData : session.exercise_data));
  const [notes, setNotes] = useState<Record<string, string>>(() => pendingMatches && storedPending ? storedPending.notes : {});
  const dataRef = useRef(data);
  const notesRef = useRef(notes);
  const touchedNotesRef = useRef<string[]>(pendingMatches && storedPending ? [...storedPending.touchedNotes] : []);
  // The data/notes this logger last wrote to its draft (or loaded from it).
  const lastPersistedRef = useRef(JSON.stringify({ data, notes }));
  const repFocusRef = useRef(new Map<string, { beganConfirmed: boolean; changed: boolean; unconfirmedByTap: boolean; entered: boolean }>());
  // Wall-clock accrual only counts for a session started today. A session
  // left open from an earlier day resumes from its last saved elapsed time
  // instead of absorbing days of idle time into the workout clock.
  const startedToday = session.session_date >= localDateKey();
  const initialElapsed = Math.max(
    session.elapsed_seconds,
    startedToday && session.started_at ? Math.max(0, Math.floor((Date.now() - new Date(session.started_at).getTime()) / 1000)) : 0,
  );
  const [elapsedSeconds, setElapsedSeconds] = useState(initialElapsed);
  const timerOriginRef = useRef(Date.now() - initialElapsed * 1000);
  const [saved, setSaved] = useState(() => !storedPending?.dirty);
  const [finishing, setFinishing] = useState(false);
  const [exitArmed, setExitArmed] = useState(false);
  const [restDuration, setRestDuration] = useState(90);
  // The rest timer runs off a wall-clock deadline, not a tick counter: iOS
  // stops timers in a backgrounded tab, so the remaining time is always
  // derived from restEndsAt and recomputed the moment the page returns. The
  // deadline lives on the draft, so a reload or page discard resumes it.
  const [restEndsAt, setRestEndsAt] = useState<number | null>(() => storedPending?.restEndsAt ?? null);
  const [restRemaining, setRestRemaining] = useState<number | null>(() => restEndsAt === null ? null : restSecondsLeft(restEndsAt));
  // The deadline whose completion signal already fired. A deadline that had
  // passed before this logger mounted only shows "Rest complete".
  const restSignaledRef = useRef<number | null>(restEndsAt !== null && restEndsAt <= Date.now() ? restEndsAt : null);
  const audioContextRef = useRef<AudioContext | null>(null);

  useEffect(() => {
    const tick = () => {
      setElapsedSeconds(Math.max(0, Math.floor((Date.now() - timerOriginRef.current) / 1000)));
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") tick();
    };
    const interval = window.setInterval(tick, 1000);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", tick);
    window.addEventListener("pageshow", tick);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", tick);
      window.removeEventListener("pageshow", tick);
    };
  }, []);

  const persistDraft = (
    nextData: SessionData,
    nextNotes: Record<string, string>,
    status: "active" | "completed" | "abandoned" = "active",
  ) => {
    dataRef.current = nextData;
    notesRef.current = nextNotes;
    lastPersistedRef.current = JSON.stringify({ data: nextData, notes: nextNotes });
    setSaved(false);
    const currentElapsed = Math.max(elapsedSeconds, Math.floor((Date.now() - timerOriginRef.current) / 1000));
    const pending = pendingFromLiveSession(session, JSON.stringify(nextData), currentElapsed, nextNotes, status, touchedNotesRef.current);
    savePendingSession(pending);
    return pending;
  };

  useEffect(() => {
    const updateSavedState = () => {
      const pending = loadPendingFor(session.id);
      setSaved(!pending?.dirty);
      // The sync merged server-side sets into this draft (or another tab
      // edited it): adopt that data so the next edit builds on it instead of
      // overwriting the merge with this logger's older copy.
      if (pending && pending.status === "active" && (pending.dirty || pending.revision > session.client_revision)
        && pending.exerciseData !== JSON.stringify(dataRef.current)) {
        const adopted = parseSessionData(pending.exerciseData);
        if (adopted.exercises.length > 0) {
          dataRef.current = adopted;
          lastPersistedRef.current = JSON.stringify({ data: adopted, notes: notesRef.current });
          setData(adopted);
        }
      }
    };
    window.addEventListener(OFFLINE_CHANGE_EVENT, updateSavedState);
    return () => window.removeEventListener(OFFLINE_CHANGE_EVENT, updateSavedState);
  }, [session]);

  useEffect(() => {
    const checkpoint = () => {
      if (document.visibilityState !== "hidden") return;
      // Backgrounding with nothing new to save must not mint a revision or a
      // server write.
      if (JSON.stringify({ data: dataRef.current, notes: notesRef.current }) === lastPersistedRef.current) return;
      lastPersistedRef.current = JSON.stringify({ data: dataRef.current, notes: notesRef.current });
      const currentElapsed = Math.max(elapsedSeconds, Math.floor((Date.now() - timerOriginRef.current) / 1000));
      savePendingSession(pendingFromLiveSession(
        session,
        JSON.stringify(dataRef.current),
        currentElapsed,
        notesRef.current,
        "active",
        touchedNotesRef.current,
      ));
    };
    document.addEventListener("visibilitychange", checkpoint);
    return () => document.removeEventListener("visibilitychange", checkpoint);
    // Elapsed time is recovered from the session start; only the latest value is needed when hidden.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session]);

  useEffect(() => {
    if (restEndsAt === null) return;
    let interval: number | undefined;
    const sync = () => {
      const remaining = restSecondsLeft(restEndsAt);
      setRestRemaining(remaining);
      if (remaining === 0 && interval !== undefined) {
        window.clearInterval(interval);
        interval = undefined;
      }
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") sync();
    };
    interval = window.setInterval(sync, 250);
    sync();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", sync);
    window.addEventListener("pageshow", sync);
    return () => {
      if (interval !== undefined) window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", sync);
      window.removeEventListener("pageshow", sync);
    };
  }, [restEndsAt]);

  useEffect(() => {
    if (restRemaining !== 0 || restEndsAt === null || restSignaledRef.current === restEndsAt) return;
    restSignaledRef.current = restEndsAt;
    const audio = audioContextRef.current;
    if (audio) {
      // iOS suspends the context while the page is in the background.
      void audio.resume();
      const oscillator = audio.createOscillator();
      const gain = audio.createGain();
      oscillator.frequency.value = 880;
      gain.gain.setValueAtTime(0.14, audio.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.45);
      oscillator.connect(gain);
      gain.connect(audio.destination);
      oscillator.start();
      oscillator.stop(audio.currentTime + 0.45);
    }
    navigator.vibrate?.([180, 100, 180]);
  }, [restRemaining, restEndsAt]);

  // Starts (or, with null, cancels) a rest period. remaining is set in the
  // same render as the deadline so a new period never inherits the previous
  // period's 0 and signals early.
  const setRestDeadline = (endsAt: number | null) => {
    setRestEndsAt(endsAt);
    setRestRemaining(endsAt === null ? null : restSecondsLeft(endsAt));
    saveRestDeadline(session.id, endsAt);
  };

  const startRestTimer = () => {
    if (!audioContextRef.current) audioContextRef.current = new AudioContext();
    void audioContextRef.current.resume();
    setRestDeadline(Date.now() + restDuration * 1000);
  };

  const plan = PROGRAM.find((day) => day.day === session.day_number);
  const requiredExercises = data.exercises.filter((item) => !item.optional);
  const completionCount = requiredExercises.filter((item) => item.sets.length > 0 && item.sets.every((set) => set.confirmed)).length;
  const isBonusSession = plan?.tier === "BONUS";
  const loggedMenuCount = data.exercises.filter((item) => item.sets.some((set) => set.confirmed)).length;
  const displayCount = isBonusSession ? loggedMenuCount : completionCount;
  const displayTotal = isBonusSession ? data.exercises.length : requiredExercises.length;
  const ratedSetRpes = data.exercises.flatMap((exercise) => exercise.sets)
    .map((set) => set.rpe)
    .filter((value): value is number => value !== undefined);
  const sessionRpeAverage = averageRpe(ratedSetRpes);

  const updateSet = (exerciseIndex: number, setIndex: number, patch: Partial<SetLog>) => {
    const next: SessionData = {
      exercises: dataRef.current.exercises.map((item, itemIndex) => itemIndex !== exerciseIndex ? item : {
        ...item,
        sets: item.sets.map((set, index) => {
          if (index === setIndex) return applySetPatch(set, patch);
          if (setIndex === 0 && index > 0 && patch.weight !== undefined) {
            return repairImplausiblePercentLoad({ ...set, weight: patch.weight, ...(patch.unit === undefined ? {} : { unit: patch.unit }) });
          }
          return set;
        }),
      }),
    };
    setData(next);
    persistDraft(next, notesRef.current);
  };

  const logSet = (exerciseIndex: number, setIndex: number, reps: string) => {
    if (!reps.trim()) return;
    updateSet(exerciseIndex, setIndex, { reps, confirmed: true });
    startRestTimer();
  };

  const updateExerciseUnit = (targetExerciseIndex: number, unit: LoadUnit) => {
    const next: SessionData = {
      exercises: dataRef.current.exercises.map((item, itemIndex) => itemIndex !== targetExerciseIndex ? item : {
        ...item,
        sets: item.sets.map((set) => ({ ...set, unit })),
      }),
    };
    setData(next);
    persistDraft(next, notesRef.current);
  };

  const addSet = (exerciseIndex: number) => {
    const next: SessionData = {
      exercises: dataRef.current.exercises.map((item, itemIndex) => itemIndex !== exerciseIndex ? item : {
        ...item,
        sets: [...item.sets, { weight: "", reps: "", confirmed: false, unit: item.sets[0]?.unit ?? "lb" }],
      }),
    };
    setData(next);
    persistDraft(next, notesRef.current);
  };

  const removeExtraSet = (exerciseIndex: number, prescribedSetCount: number) => {
    const next: SessionData = {
      exercises: dataRef.current.exercises.map((item, itemIndex) => itemIndex !== exerciseIndex || item.sets.length <= prescribedSetCount ? item : {
        ...item,
        sets: item.sets.slice(0, -1),
      }),
    };
    setData(next);
    persistDraft(next, notesRef.current);
  };

  const backToMenu = () => {
    const pending = persistDraft(dataRef.current, notesRef.current);
    queryClient.setQueryData<DashboardData>(["dashboard", session.week_start], (current) => current ? overlayPendingSession(current, pending, session.week_start) : current);
    onBackToMenu();
  };

  const finishSession = (status: "completed" | "abandoned") => {
    setFinishing(true);
    const latestData = dataRef.current;
    const finalData = status === "completed"
      ? { exercises: latestData.exercises.filter((exercise) => !exercise.optional || exercise.sets.some((set) => set.confirmed)) }
      : latestData;
    const pending = persistDraft(finalData, notesRef.current, status);
    queryClient.setQueryData<DashboardData>(["dashboard", session.week_start], (current) => current ? overlayPendingSession(current, pending, session.week_start) : current);
    onDone();
  };

  if (data.exercises.length === 0) {
    return <StateBlock><p>Session data could not be opened.</p></StateBlock>;
  }

  return (
    <div className="logger-shell">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <header className="logger-header">
        <div>
          <p className="kicker">Day {session.day_number} · live workout</p>
          <h1>{plan?.name ?? "Active session"}</h1>
        </div>
        <div className="logger-header-actions">
          <div className="logger-count" aria-label={isBonusSession ? `${loggedMenuCount} of ${data.exercises.length} bonus suggestions logged` : `${completionCount} of ${requiredExercises.length} required movements complete`}>
            <strong>{displayCount}</strong><span>/{displayTotal}</span>
          </div>
          <button className="back-to-menu-button" onClick={backToMenu} aria-label="Save workout and return to main menu">Menu</button>
        </div>
      </header>

      <div className="session-progress" aria-hidden="true">
        <div style={{ width: `${(displayCount / Math.max(displayTotal, 1)) * 100}%` }} />
      </div>

      <div className="logger-phase"><PhaseToggle phase={trainingPhase} onChange={onPhaseChange} /></div>

      <main className="logger-main">
        <div className="workout-overview">
          {isBonusSession ? (
            <p><b>{loggedMenuCount}</b> of {data.exercises.length} suggestions logged · free session, nothing required</p>
          ) : (
            <p><b>{completionCount}</b> of {requiredExercises.length} required movements complete</p>
          )}
          <div className="session-rpe-average" aria-label={sessionRpeAverage === null ? "No set RPE ratings yet" : `Total RPE average ${sessionRpeAverage} across ${ratedSetRpes.length} sets`}>
            <span>Total RPE avg</span>
            <strong>{sessionRpeAverage ?? "—"}</strong>
          </div>
          <div className={`session-clock ${elapsedSeconds >= 3600 ? "over" : ""}`} aria-label={`${Math.floor(elapsedSeconds / 60)} minutes elapsed of 60 minute session cap`}>
            <span>60-min clock</span>
            <strong>{Math.floor(elapsedSeconds / 60)}:{String(elapsedSeconds % 60).padStart(2, "0")}</strong>
          </div>
        </div>
        {plan && (
          <section className="session-coach-brief" aria-labelledby="session-coach-title">
            <span id="session-coach-title">Session coaching</span>
            <p>{workoutCoachingSummary(plan, sessions, session.id, trainingPhase)}</p>
          </section>
        )}
        <section className={`rest-timer ${restRemaining !== null ? "active" : ""}`} aria-label="Set rest timer">
          <div>
            <span>{restRemaining === 0 ? "Rest complete" : restRemaining === null ? "Rest timer" : "Rest now"}</span>
            <strong>{restRemaining === null ? `${Math.floor(restDuration / 60)}:${String(restDuration % 60).padStart(2, "0")}` : `${Math.floor(restRemaining / 60)}:${String(restRemaining % 60).padStart(2, "0")}`}</strong>
          </div>
          <div className="rest-presets" aria-label="Rest duration">
            {[60, 90, 180].map((seconds) => (
              <button
                className={restDuration === seconds ? "selected" : ""}
                aria-pressed={restDuration === seconds}
                key={seconds}
                onClick={() => {
                  setRestDuration(seconds);
                  if (restRemaining !== null) setRestDeadline(Date.now() + seconds * 1000);
                }}
              >{seconds === 60 ? "1:00" : seconds === 90 ? "1:30" : "3:00"}</button>
            ))}
            {restRemaining !== null && <button className="rest-skip" onClick={() => setRestDeadline(null)}>Skip</button>}
          </div>
        </section>
        {legacyNote && <p className="legacy-note"><span>Previous workout note</span><b>{legacyNote}</b></p>}

        <div className="exercise-list">
          {data.exercises.map((exercise, exerciseIndex) => {
            const planned = plan?.exercises.find((item) => item.name === exercise.name);
            const allHit = exercise.sets.length > 0 && exercise.sets.every((set) => set.confirmed);
            const repTarget = prescribedReps(planned);
            const isConditioning = exercise.category === "conditioning";
            const plannedSetCount = planned?.sets ?? 1;
            const suggestion = planned
              ? progressionSuggestion(sessions, session.id, planned, trainingPhase)
              : {
                  tone: "baseline" as const,
                  text: "— First session sets your baseline",
                  rationale: "No program match exists for this movement, so the coach cannot apply a progression rule yet.",
                  rule: "Baseline",
                };
            const previousExercise = sessions
              .filter((item) => item.id !== session.id && item.status === "completed")
              .map((item) => matchingExercise(item, exercise.name))
              .find((item): item is ExerciseLog => Boolean(item));
            const previousMovementRpe = previousExercise ? movementRpe(previousExercise) : null;
            const ratedMovementSets = exercise.sets.filter((set) => set.rpe !== undefined);
            const movementRpeAverage = averageRpe(ratedMovementSets.map((set) => set.rpe ?? 0));
            const prescription = isConditioning
              ? `${repTarget} interval`
              : `${plannedSetCount} ${plannedSetCount === 1 ? "set" : "sets"} · ${repTarget} ${repTarget === "as performed" ? "" : "reps each"}`.trim();
            return (
              <section className={`exercise-stage ${exercise.optional ? "optional-exercise" : ""}`} key={`${exercise.name}-${exerciseIndex}`} aria-labelledby={`exercise-${exerciseIndex}`}>
                <div className="exercise-title">
                  <div>
                    <p>{exercise.optional ? "Optional" : `${String(exerciseIndex + 1).padStart(2, "0")} · ${exercise.category}`}</p>
                    <h2 id={`exercise-${exerciseIndex}`}>{exercise.name}</h2>
                  </div>
                  <span className={allHit ? "set-status hit" : "set-status"}>{exercise.optional ? (allHit ? "Bonus done" : exercise.sets.some((set) => set.confirmed) ? `${exercise.sets.filter((set) => set.confirmed).length}/${exercise.sets.length} bonus` : "Bonus") : allHit ? "Done" : `${exercise.sets.filter((set) => set.confirmed).length}/${exercise.sets.length}`}</span>
                </div>

                <div className="prescription-strip">
                  <div><span>Prescription</span><b>{prescription}</b></div>
                  <div><span>Program target</span><b>{isConditioning ? planned?.target ?? "As performed" : planned?.load ?? "Choose today"}</b></div>
                </div>

                <div className={`set-labels ${isConditioning ? "conditioning" : ""}`} aria-hidden="true"><span>Set</span>{!isConditioning && <span>Load</span>}<span>{isConditioning ? "Minutes" : "Reps"}</span><span>RPE</span></div>
                <div className="set-list">
                  {exercise.sets.map((set, setIndex) => (
                    <div className={`set-row ${set.confirmed ? "confirmed" : ""} ${isConditioning ? "conditioning" : ""}`} key={setIndex}>
                      <span className="set-number">{String(setIndex + 1).padStart(2, "0")}</span>
                      {!isConditioning && (
                      <div className="load-entry">
                        <input aria-label={`${exercise.name} set ${setIndex + 1} load`} placeholder="—" value={set.weight} onChange={(event) => updateSet(exerciseIndex, setIndex, { weight: event.target.value, unit: set.unit ?? (planned ? defaultLoadUnit(planned, event.target.value) : "lb") })} inputMode="decimal" />
                        {setIndex === 0 ? (
                          <select aria-label={`${exercise.name} load unit`} value={set.unit ?? (planned ? defaultLoadUnit(planned) : "lb")} onChange={(event) => updateExerciseUnit(exerciseIndex, event.target.value as LoadUnit)}>
                            <option value="lb">lb</option>
                            <option value="plates">plates</option>
                            <option value="percent">%</option>
                            <option value="level">level</option>
                          </select>
                        ) : (
                          <span className="load-unit-static" aria-hidden="true">{loadUnitLabel(set.unit ?? (planned ? defaultLoadUnit(planned) : "lb"))}</span>
                        )}
                      </div>
                      )}
                      <input
                        className="rep-circle"
                        aria-label={`${exercise.name} set ${setIndex + 1} ${isConditioning ? "minutes" : "reps"}${set.confirmed ? ", logged, tap to unconfirm" : ", tap to edit"}`}
                        title={confirmedAtLabel(set) ? `Logged ${confirmedAtLabel(set)}` : undefined}
                        value={set.reps}
                        onFocus={(event) => {
                          repFocusRef.current.set(`${exerciseIndex}:${setIndex}`, { beganConfirmed: set.confirmed, changed: false, unconfirmedByTap: false, entered: false });
                          event.currentTarget.select();
                        }}
                        onClick={() => {
                          if (!set.confirmed) return;
                          const key = `${exerciseIndex}:${setIndex}`;
                          const focus = repFocusRef.current.get(key) ?? { beganConfirmed: true, changed: false, unconfirmedByTap: false, entered: false };
                          focus.unconfirmedByTap = true;
                          repFocusRef.current.set(key, focus);
                          updateSet(exerciseIndex, setIndex, { confirmed: false });
                        }}
                        onChange={(event) => {
                          const focus = repFocusRef.current.get(`${exerciseIndex}:${setIndex}`);
                          if (focus) focus.changed = true;
                          updateSet(exerciseIndex, setIndex, { reps: event.target.value, confirmed: false });
                        }}
                        onBlur={(event) => {
                          const key = `${exerciseIndex}:${setIndex}`;
                          const focus = repFocusRef.current.get(key);
                          repFocusRef.current.delete(key);
                          if (focus?.entered) return;
                          if (focus?.unconfirmedByTap && !focus.changed) return;
                          if (!set.confirmed && event.currentTarget.value.trim()) logSet(exerciseIndex, setIndex, event.currentTarget.value);
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            const key = `${exerciseIndex}:${setIndex}`;
                            const focus = repFocusRef.current.get(key) ?? { beganConfirmed: set.confirmed, changed: false, unconfirmedByTap: false, entered: false };
                            focus.entered = true;
                            repFocusRef.current.set(key, focus);
                            if (event.currentTarget.value.trim()) logSet(exerciseIndex, setIndex, event.currentTarget.value);
                            event.currentTarget.blur();
                          }
                        }}
                        inputMode="decimal"
                      />
                      <select
                        className="set-rpe"
                        aria-label={`${exercise.name} set ${setIndex + 1} RPE`}
                        value={set.rpe ?? ""}
                        onChange={(event) => updateSet(exerciseIndex, setIndex, { rpe: event.target.value ? Number(event.target.value) : undefined })}
                      >
                        <option value="">—</option>
                        {RPE_OPTIONS.map((rpe) => <option key={rpe} value={rpe}>{rpe}</option>)}
                      </select>
                    </div>
                  ))}
                </div>
                <div className="set-actions">
                  <button className="add-set" onClick={() => addSet(exerciseIndex)}>+ Add set</button>
                  {exercise.sets.length > plannedSetCount && (
                    <button
                      className="remove-set"
                      onClick={() => removeExtraSet(exerciseIndex, plannedSetCount)}
                      aria-label={`Remove last extra set from ${exercise.name}`}
                    >Remove extra set</button>
                  )}
                </div>
                <div className="movement-rpe-entry">
                  <div className="movement-rpe-heading">
                    <span>Movement RPE average</span>
                    <b>{movementRpeAverage === null ? "Rate each set above" : `${movementRpeAverage} / 10 · ${ratedMovementSets.length}/${exercise.sets.length} sets rated`}</b>
                  </div>
                  <details className="movement-rpe-guide">
                    <summary>RPE scale · grade every set from 1 to 10</summary>
                    <dl>
                      <div><dt>10</dt><dd>Max effort, no reps left, all-out</dd></div>
                      <div><dt>9</dt><dd>1 rep left in the tank, hard but controlled</dd></div>
                      <div><dt>8</dt><dd>2 reps left, solid working set</dd></div>
                      <div><dt>7</dt><dd>3 reps left, moderate, had more in you</dd></div>
                      <div><dt>6</dt><dd>4+ reps left, easy, warm-up weight</dd></div>
                      <div><dt>≤5</dt><dd>Very light, technique or warm-up only</dd></div>
                    </dl>
                    <p>Consistent 10s suggest holding weight. Consistent 6 or below suggests adding weight.</p>
                  </details>
                </div>
                <div className="movement-meta">
                  {storedNoteByExercise.get(exercise.name) && (
                    <p className="legacy-note exercise-last-note"><span>Last time</span><b>{storedNoteByExercise.get(exercise.name)}</b></p>
                  )}
                  <label className="movement-note">
                    <span>Notes to self</span>
                    <input
                      {...FIELDS.saveExerciseNote.note}
                      aria-label={`${exercise.name} notes to self`}
                      value={notes[exercise.name] ?? ""}
                      onChange={(event) => {
                        if (!touchedNotesRef.current.includes(exercise.name)) touchedNotesRef.current = [...touchedNotesRef.current, exercise.name];
                        const nextNotes = { ...notesRef.current, [exercise.name]: event.target.value };
                        setNotes(nextNotes);
                        persistDraft(dataRef.current, nextNotes);
                      }}
                      placeholder="Add today's note…"
                    />
                  </label>
                  <p className="movement-rpe"><span>Last avg RPE</span><b>{previousMovementRpe ?? "Not rated"}</b></p>
                  <p className={`movement-suggestion ${suggestion.tone}`}><span>Next move</span><b>{suggestion.text}</b></p>
                  <div className={`coach-rationale ${suggestion.tone}`}>
                    <div><span>Coach rationale</span><b>{suggestion.rule}</b></div>
                    <p>{suggestion.rationale}</p>
                  </div>
                </div>
              </section>
            );
          })}
        </div>

        <div className="complete-panel">
          <div>
            <p className="kicker">Finish workout</p>
            <h2>{isBonusSession ? `${loggedMenuCount}/${data.exercises.length} suggestions logged — nothing required` : `${completionCount}/${requiredExercises.length} required movements complete`}</h2>
            <p className="complete-rpe">Total RPE average: <b>{sessionRpeAverage ?? "Not rated"}</b>{ratedSetRpes.length > 0 ? ` across ${ratedSetRpes.length} sets` : ""}</p>
          </div>
          <button className="primary-button" disabled={finishing} onClick={() => finishSession("completed")}>{finishing ? "Finishing…" : isBonusSession ? "Finish bonus round" : "Complete workout"}</button>
        </div>

        <div className="session-footer">
          <span>{saved ? "Workout synced" : navigator.onLine ? "Saving workout…" : "Saved on device"}</span>
          {!exitArmed ? <button className="text-button danger" onClick={() => setExitArmed(true)}>Abandon workout</button> : (
            <div className="reset-confirm"><button onClick={() => finishSession("abandoned")}>Abandon session</button><button onClick={() => setExitArmed(false)}>Keep workout active</button></div>
          )}
        </div>
      </main>
    </div>
  );
}

const PROGRESS_LIFTS = [
  { name: "Bench Press", aliases: ["Barbell Bench Press"], baseline: "145", target: "225", priorPeak: "180", step: 5 },
  { name: "High Bar Squat", aliases: ["High Bar Squat"], baseline: "—", target: "225", priorPeak: "—", step: 5 },
  { name: "Romanian Deadlift", aliases: ["Romanian Deadlift"], baseline: "—", target: "135", priorPeak: "—", step: 5 },
  { name: "Barbell OHP", aliases: ["Barbell OHP"], baseline: "45", target: "—", priorPeak: "—", step: 5 },
  { name: "Barbell Row", aliases: ["Barbell Row"], baseline: "95", target: "150", priorPeak: "—", step: 5 },
] as const;

function formatSetCount(sets: number): string {
  return Number.isInteger(sets) ? String(sets) : sets.toFixed(1);
}

function formatFrequencyRange(range: readonly [number, number]): string {
  return `${range[0]}–${range[1]}×`;
}

const VOLUME_SCENARIOS: readonly { days: VolumeDayCount; label: string }[] = [
  { days: 1, label: "PUSH ONLY" },
  { days: 2, label: "MINIMUM" },
  { days: 3, label: "BUILDING" },
  { days: 4, label: "RECOMMENDED" },
  { days: 5, label: "FULL QUEUE" },
];

function VolumeView() {
  const [days, setDays] = useState<VolumeDayCount>(4);
  const audit = calculatedVolumeAudit(days);

  return (
    <section className="secondary-view volume-view">
      <header className="view-heading">
        <p className="kicker">Volume intelligence</p>
        <h1>Credit every hard set.</h1>
        <p>Direct work plus fractional compound contribution, mapped against your hypertrophy landmarks.</p>
      </header>

      <section className="volume-guide" aria-labelledby="volume-guide-title">
        <div className="volume-section-heading">
          <div><p className="kicker">RP framework</p><h2 id="volume-guide-title">Four landmarks. One feedback loop.</h2></div>
          <a href={RP_VOLUME_SOURCE} target="_blank" rel="noreferrer">RP source ↗</a>
        </div>
        <div className="landmark-grid">
          <article><b>MV</b><span>Maintain</span><p>Lowest weekly volume that preserves muscle.</p></article>
          <article><b>MEV</b><span>Start growth</span><p>Lowest weekly volume that reliably moves size upward.</p></article>
          <article><b>MAV</b><span>Best-gain range</span><p>The adaptive zone to progress through across a mesocycle.</p></article>
          <article><b>MRV</b><span>Recovery ceiling</span><p>The most recoverable work before performance breaks down.</p></article>
        </div>
        <div className="volume-rules">
          <p><b>Direct work:</b> extensions, curls, flyes and face pulls count 1.0 for their target muscle.</p>
          <p><b>Triceps:</b> flat, incline and paused bench count 0.5. Barbell OHP counts 0.0.</p>
          <p><b>Rear delts:</b> barbell and single-arm cable rows count 0.5. Lat pulldowns count 0.0.</p>
          <p><b>Biceps:</b> pulldowns and rows with elbow flexion count 0.5; direct curls count 1.0.</p>
          <p><b>Adjust:</b> the math is a starting model. Performance, soreness and recovery decide your personal landmarks.</p>
        </div>
      </section>

      <section className="program-volume" aria-labelledby="program-volume-title">
        <div className="volume-section-heading">
          <div><p className="kicker">Your program</p><h2 id="program-volume-title">Effective-set audit.</h2></div>
        </div>
        <div className="scenario-switch five-options" role="group" aria-label="Choose weekly training tier">
          {VOLUME_SCENARIOS.map((option) => (
            <button key={option.days} type="button" className={days === option.days ? "active" : ""} aria-pressed={days === option.days} onClick={() => setDays(option.days)}>
              <b>{option.days} {option.days === 1 ? "day" : "days"}</b><span>{option.label}</span>
            </button>
          ))}
        </div>
        <p className="volume-method">{days === 1 ? "Day 1 only" : `Days 1–${days}`} · direct sets count 1.0 · credited secondary work counts 0.5. Optional work and unspecified “as performed” sets are excluded. Sat: Bonus Round is free-form — it is never prescribed, so it never counts here.</p>
        <div className="volume-list">
          {audit.map((row) => {
            const hasLandmarks = row.mav !== undefined && row.mrv !== undefined && row.mev !== undefined && row.mv !== undefined;
            const mrv = row.mrv ?? 0;
            const width = hasLandmarks && mrv > 0 ? Math.min(100, (row.sets / mrv) * 100) : 0;
            const frequencyLow = row.frequencyGuide ? row.frequency < row.frequencyGuide[0] : false;
            const frequencyHigh = row.frequencyGuide ? row.frequency > row.frequencyGuide[1] : false;
            return (
              <article className="volume-row" key={row.muscle}>
                <div className="volume-rank">{String(row.priority).padStart(2, "0")}</div>
                <div className="volume-copy">
                  <div className="volume-title-line"><h3>{row.muscle}</h3><span className={`volume-status ${row.tone}`}>{row.status}</span></div>
                  <div className="volume-numbers"><strong>{formatSetCount(row.sets)} effective sets</strong><span>{row.frequency}×/wk</span>{row.frequencyGuide && <small>guide {formatFrequencyRange(row.frequencyGuide)}</small>}</div>
                  <p className="volume-breakdown">{row.breakdown}</p>
                  {hasLandmarks && row.mav && row.mrv !== undefined && row.mev !== undefined && row.mv !== undefined && (
                    <>
                      <div className="volume-rail" aria-hidden="true"><span style={{ width: `${width}%` }} /><i style={{ left: `${(row.mev / row.mrv) * 100}%` }} /><i style={{ left: `${(row.mav[0] / row.mrv) * 100}%` }} /><i style={{ left: `${(row.mav[1] / row.mrv) * 100}%` }} /></div>
                      <div className="volume-scale"><span>MV {row.mv}</span><span>MEV {row.mev}</span><span>MAV {row.mav[0]}–{row.mav[1]}</span><span>MRV {row.mrv}+</span></div>
                    </>
                  )}
                  {(frequencyLow || frequencyHigh) && row.frequencyGuide && <p className="frequency-flag">Frequency {frequencyLow ? "below" : "above"} the {formatFrequencyRange(row.frequencyGuide)} starting range.</p>}
                </div>
              </article>
            );
          })}
        </div>
        <p className="volume-footnote">Fractional volume prevents compound work from disappearing while avoiding full-set double counting. Treat effective sets as a decision aid, then let load progression and recovery validate the dose.</p>
      </section>
    </section>
  );
}

type ProgressLift = (typeof PROGRESS_LIFTS)[number];
type ChartPoint = { date: number; dateLabel: string; load: number };
type E1rmPoint = { date: number; dateLabel: string; value: number; rpe: number; weight: number; reps: number };

function chartPointsForLift(sessions: Session[], lift: ProgressLift): ChartPoint[] {
  return sessions
    .filter((session) => session.status === "completed")
    .flatMap((session) => {
      const exercise = parseSessionData(session.exercise_data).exercises.find((item) =>
        lift.aliases.some((alias) => item.name.toLowerCase().includes(alias.toLowerCase())),
      );
      if (!exercise) return [];
      const loads = exercise.sets
        .filter((set) => set.confirmed)
        .map((set) => Number(set.weight))
        .filter((value) => Number.isFinite(value));
      if (loads.length === 0) return [];
      const date = new Date(`${session.session_date}T12:00:00`);
      return [{
        date: date.getTime(),
        dateLabel: date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }),
        load: Math.max(...loads),
      }];
    })
    .sort((a, b) => a.date - b.date);
}

function e1rmPointsForLift(sessions: Session[], lift: ProgressLift): E1rmPoint[] {
  return sessions
    .filter((session) => session.status === "completed")
    .flatMap((session) => {
      const exercise = parseSessionData(session.exercise_data).exercises.find((item) =>
        lift.aliases.some((alias) => canonicalMovementName(item.name) === canonicalMovementName(alias)),
      );
      if (!exercise) return [];
      const fallbackRpe = movementRpe(exercise);
      if (fallbackRpe === null) return [];
      const fallbackPlan = PROGRAM.flatMap((day) => day.exercises).find((plan) =>
        lift.aliases.some((alias) => canonicalMovementName(plan.name) === canonicalMovementName(alias)),
      );
      if (!fallbackPlan) return [];
      const plan = planForHistoricalExercise(session, exercise, fallbackPlan);
      const estimates = exercise.sets.flatMap((set) => {
        if (!set.confirmed) return [];
        const weight = Number(set.weight);
        const reps = Number(set.reps);
        const unit = set.unit ?? defaultLoadUnit(plan, set.weight);
        const rpe = set.rpe ?? fallbackRpe;
        if (unit !== "lb" || !Number.isFinite(weight) || !Number.isFinite(reps) || weight <= 0 || reps <= 0) return [];
        return [{ value: weight * (1 + (reps + (10 - rpe)) / 30), weight, reps, rpe }];
      });
      if (estimates.length === 0) return [];
      const top = estimates.reduce((best, item) => item.value > best.value ? item : best);
      const date = new Date(`${session.session_date}T12:00:00`);
      return [{
        date: date.getTime(),
        dateLabel: date.toLocaleDateString(undefined, { month: "short", day: "numeric" }),
        value: Math.round(top.value),
        rpe: top.rpe,
        weight: top.weight,
        reps: top.reps,
      }];
    })
    .sort((a, b) => a.date - b.date);
}

function ProgressView({ sessions, bodyWeightLogs, trainingPhase, onPhaseChange, onWeightSaved }: { sessions: Session[]; bodyWeightLogs: BodyWeightLog[]; trainingPhase: TrainingPhase; onPhaseChange: (phase: TrainingPhase) => void; onWeightSaved: () => void }) {
  const [selectedLiftName, setSelectedLiftName] = useState<string>(PROGRESS_LIFTS[0].name);
  const selectedLift = PROGRESS_LIFTS.find((lift) => lift.name === selectedLiftName) ?? PROGRESS_LIFTS[0];
  const chartData = useMemo(() => chartPointsForLift(sessions, selectedLift), [sessions, selectedLift]);
  const numericTarget = Number(selectedLift.target);
  const targetValue = Number.isFinite(numericTarget) ? numericTarget : null;
  const baselineValue = Number(selectedLift.baseline);
  const chartValues = [
    ...chartData.map((point) => point.load),
    ...(targetValue === null ? [] : [targetValue]),
    ...(Number.isFinite(baselineValue) ? [baselineValue] : []),
  ];
  const minValue = chartValues.length > 0 ? Math.min(...chartValues) : 0;
  const maxValue = chartValues.length > 0 ? Math.max(...chartValues) : 100;
  const padding = Math.max(5, Math.ceil((maxValue - minValue) * 0.12));
  const yDomain: [number, number] = [Math.max(0, minValue - padding), maxValue + padding];
  const firstDate = chartData[0]?.date ?? Date.now();
  const lastDate = chartData.at(-1)?.date ?? firstDate;
  const dayMs = 86_400_000;
  const xDomain: [number, number] = [firstDate - dayMs, lastDate + dayMs];

  return (
    <section className="secondary-view">
      <header className="view-heading">
        <p className="kicker">Progression room</p>
        <h1>Earn the next load.</h1>
        <p>Program numbers stay visible as rebuild targets. Confirmed work decides the next move.</p>
      </header>

      <PhaseToggle phase={trainingPhase} onChange={onPhaseChange} />
      {trainingPhase === "cut" && <p className="phase-note">Cut mode: holding strength counts as progress. Stall risk waits for four same-load sessions with rising RPE.</p>}

      <BodyWeightPanel logs={bodyWeightLogs} onSaved={onWeightSaved} />

      <section className="chart-panel" aria-labelledby="progress-chart-title">
        <div className="chart-heading">
          <div><p className="kicker">Confirmed load history</p><h2 id="progress-chart-title">{selectedLift.name}</h2></div>
          <span>{chartData.length} {chartData.length === 1 ? "session" : "sessions"}</span>
        </div>
        <div className="lift-selector" aria-label="Choose lift for graph">
          {PROGRESS_LIFTS.map((lift) => (
            <button key={lift.name} className={lift.name === selectedLift.name ? "active" : ""} aria-pressed={lift.name === selectedLift.name} onClick={() => setSelectedLiftName(lift.name)}>{lift.name}</button>
          ))}
        </div>
        {chartData.length > 0 ? (
          <div className="progress-chart" role="img" aria-label={`${selectedLift.name} confirmed load chart with ${chartData.length} logged sessions${targetValue === null ? "" : ` and a ${selectedLift.target} pound rebuild target`}`}>
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={chartData} margin={{ top: 16, right: 18, bottom: 8, left: -10 }}>
                <CartesianGrid stroke="var(--border)" vertical={false} />
                <XAxis
                  dataKey="date"
                  type="number"
                  scale="time"
                  domain={xDomain}
                  tickFormatter={(value: number) => new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
                  stroke="var(--dim)"
                  tickLine={false}
                  axisLine={false}
                  fontSize={10}
                />
                <YAxis domain={yDomain} unit=" lb" stroke="var(--dim)" tickLine={false} axisLine={false} fontSize={10} width={58} />
                <Tooltip
                  labelFormatter={(value) => new Date(Number(value)).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}
                  formatter={(value) => [`${String(value)} lb`, "Confirmed load"]}
                  contentStyle={{ background: "var(--surface-strong)", border: "1px solid var(--border)", borderRadius: 0, color: "var(--text)", fontSize: 12 }}
                />
                {targetValue !== null && <ReferenceLine y={targetValue} stroke="var(--accent)" strokeDasharray="4 4" label={{ value: `Target ${selectedLift.target}`, fill: "var(--accent)", fontSize: 10, position: "insideTopRight" }} />}
                <Line type="monotone" dataKey="load" name="Confirmed load" stroke="var(--text)" strokeWidth={2} dot={{ r: 4, fill: "var(--accent)", stroke: "var(--surface-strong)", strokeWidth: 2 }} activeDot={{ r: 6 }} connectNulls={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <StateBlock><p>No confirmed {selectedLift.name.toLowerCase()} load yet. Your first completed session will start the line.</p></StateBlock>
        )}
        <p className="chart-caption">Best confirmed load from each completed session{targetValue === null ? " · working target not set" : ` · target line: ${selectedLift.target} lb`}</p>
      </section>

      <div className="lift-stack">
        {PROGRESS_LIFTS.map((lift) => {
          const liftPlan = PROGRAM.flatMap((day) => day.exercises).find((exercise) => lift.aliases.some((alias) => canonicalMovementName(exercise.name) === canonicalMovementName(alias)));
          const last = lastWeight(sessions, lift.aliases, liftPlan);
          const suggestion = liftPlan
            ? progressionSuggestion(sessions, -1, liftPlan, trainingPhase)
            : {
                tone: "baseline" as const,
                text: "— First session sets your baseline",
                rationale: "No completed matching session exists yet, so the coach is waiting for load, reps, and RPE evidence.",
                rule: "Baseline",
              };
          const status = suggestion.tone === "increase" ? "PROGRESS" : suggestion.tone === "deload" ? "DELOAD" : "HOLD";
          const numericLast = Number(last?.weight);
          const next = last
            ? suggestion.tone === "increase"
              ? addLoad(last.weight, suggestion.nextDelta ?? lift.step)
              : suggestion.tone === "deload" && Number.isFinite(numericLast)
                ? formatLoad(Math.floor((numericLast * 0.9) / lift.step) * lift.step)
                : last.weight
            : lift.target;
          const target = Number(lift.target);
          const hasTarget = Number.isFinite(target);
          const e1rmTrend = e1rmPointsForLift(sessions, lift).slice(-4);
          const currentE1rm = e1rmTrend.at(-1);
          const previousE1rm = e1rmTrend.at(-2);
          const e1rmPreserved = trainingPhase === "cut" && currentE1rm !== undefined && previousE1rm !== undefined && currentE1rm.value >= previousE1rm.value - 2;
          const benchDistance = lift.name === "Bench Press" && currentE1rm ? 225 - currentE1rm.value : null;
          return (
            <article className="lift-card" key={lift.name}>
              <div className="lift-card-head"><h2>{lift.name}</h2><span className={status === "PROGRESS" ? "progress" : status === "DELOAD" ? "deload" : "hold"}>{status}</span></div>
              {suggestion.flag && <p className="stall-flag">{suggestion.flag}</p>}
              <div className="lift-metrics">
                <div><span>Current baseline</span><b>{lift.baseline === "—" ? "Unconfirmed" : `${lift.baseline} lb`}</b></div>
                <div><span>Last logged</span><b>{last ? `${last.weight} lb` : "—"}</b></div>
                {lift.priorPeak !== "—" && <div><span>Last-streak peak</span><b>{lift.priorPeak} lb</b></div>}
                <div><span>Last movement RPE</span><b>{last?.rpe ?? "Not rated"}</b></div>
                <div><span>Next session</span><b>{next === "—" ? "Choose today" : `${next} lb`}</b></div>
                <div><span>Current e1RM</span><b>{currentE1rm ? `${currentE1rm.value} lb` : "Needs RPE"}</b>{e1rmPreserved && <small>Strength preserved</small>}</div>
                <div><span>Rebuild target</span><b>{hasTarget ? `${lift.target} lb` : "Not set"}</b></div>
              </div>
              {benchDistance !== null && (
                <p className="bench-distance">{benchDistance > 0 ? `${benchDistance} lb to the 225 lb bench goal` : benchDistance === 0 ? "225 lb bench goal reached" : `${Math.abs(benchDistance)} lb above the 225 lb bench goal`}</p>
              )}
              <div className="e1rm-trend" aria-label={`${lift.name} estimated one-rep max trend over the last ${e1rmTrend.length} rated sessions`}>
                <span>e1RM trend · last 4</span>
                {e1rmTrend.length > 0 ? (
                  <ol>{e1rmTrend.map((point) => <li key={`${point.date}-${point.value}`}><small>{point.dateLabel}</small><b>{point.value}</b></li>)}</ol>
                ) : <p>Log movement RPE to start the trend.</p>}
              </div>
              <p className={`lift-suggestion ${suggestion.tone}`}>{suggestion.text}</p>
              <div className={`progress-rationale ${suggestion.tone}`}>
                <span>Why · {suggestion.rule}</span>
                <p>{suggestion.rationale}</p>
              </div>
              <div className="target-rail"><span style={{ width: hasTarget && last && Number.isFinite(Number(last.weight)) ? `${Math.min(100, (Number(last.weight) / target) * 100)}%` : "0%" }} /></div>
            </article>
          );
        })}
      </div>

    </section>
  );
}

type WeightChartPoint = {
  date: number;
  dateLabel: string;
  weight: number | null;
  avg7: number | null;
  avg14: number | null;
  avg30: number | null;
};

function bodyWeightChartData(logs: BodyWeightLog[]): WeightChartPoint[] {
  if (logs.length === 0) return [];
  const byDate = new Map(logs.map((log) => [log.log_date, log.weight_lb]));
  const first = new Date(`${logs[0]?.log_date ?? localDateKey()}T12:00:00`);
  const last = new Date(`${logs.at(-1)?.log_date ?? localDateKey()}T12:00:00`);
  const daily: Array<{ date: Date; key: string; carried: number; raw: number | null }> = [];
  let carried = logs[0]?.weight_lb ?? 0;
  for (const cursor = new Date(first); cursor <= last; cursor.setDate(cursor.getDate() + 1)) {
    const date = new Date(cursor);
    const key = localDateKey(date);
    const raw = byDate.get(key) ?? null;
    if (raw !== null) carried = raw;
    daily.push({ date, key, carried, raw });
  }
  const movingAverage = (index: number, days: number) => {
    const start = Math.max(0, index - days + 1);
    const values = daily.slice(start, index + 1).map((item) => item.carried);
    return values.length > 0 ? Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(2)) : null;
  };
  return daily.map((item, index) => ({
    date: item.date.getTime(),
    dateLabel: item.date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }),
    weight: item.raw,
    avg7: movingAverage(index, 7),
    avg14: movingAverage(index, 14),
    avg30: movingAverage(index, 30),
  }));
}

function BodyWeightPanel({ logs, onSaved }: { logs: BodyWeightLog[]; onSaved: () => void }) {
  const [date, setDate] = useState(localDateKey());
  const [weight, setWeight] = useState("");
  const [message, setMessage] = useState("");
  const [averages, setAverages] = useState({ avg7: true, avg14: false, avg30: false });
  const points = useMemo(() => bodyWeightChartData(logs), [logs]);
  const latest = logs.at(-1);
  const values = points.flatMap((point) => [point.weight, point.avg7, point.avg14, point.avg30]).filter((value): value is number => value !== null);
  const min = values.length > 0 ? Math.min(...values) : 0;
  const max = values.length > 0 ? Math.max(...values) : 1;
  const pad = Math.max(2, Math.ceil((max - min) * 0.2));
  const domain: [number, number] = [Math.max(0, Math.floor(min - pad)), Math.ceil(max + pad)];

  const saveWeight = useMutation({
    mutationFn: (args: { logDate: string; weightLb: number }) => api.logBodyWeight(args),
    onSuccess: () => {
      setWeight("");
      setMessage("Saved");
      onSaved();
    },
    onError: () => setMessage("Could not save that weight"),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const numeric = Number(weight);
    if (!date || date > localDateKey()) {
      setMessage("Choose today or an earlier date");
      return;
    }
    if (!Number.isFinite(numeric) || numeric < 50 || numeric > 700) {
      setMessage("Enter a weight from 50 to 700 lb");
      return;
    }
    setMessage("");
    saveWeight.mutate({ logDate: date, weightLb: numeric });
  };

  return (
    <section className="weight-panel" aria-labelledby="body-weight-title">
      <div className="weight-heading">
        <div><p className="kicker">Body weight</p><h2 id="body-weight-title">See the trend, not the noise.</h2></div>
        {latest && <div className="latest-weight"><b>{latest.weight_lb}</b><span>lb · latest</span></div>}
      </div>

      {/* noValidate: the submit handler shows its own correction beside the
          form for an empty or out-of-range weight, so the browser's native
          bubble (triggered by the schema-derived required/min/max) must not
          pre-empt it. */}
      <form className="weight-entry" onSubmit={submit} noValidate>
        <label><span>Date</span><input aria-label="Weight date" type="date" max={localDateKey()} value={date} onChange={(event) => setDate(event.target.value)} /></label>
        <label><span>Weight</span><div className="weight-input"><input {...FIELDS.logBodyWeight.weightLb} aria-label="Body weight in pounds" inputMode="decimal" placeholder="—" value={weight} onChange={(event) => setWeight(event.target.value)} /><span>lb</span></div></label>
        <button type="submit" disabled={saveWeight.isPending}>{saveWeight.isPending ? "Saving…" : "Log weight"}</button>
      </form>
      {message && <p className="weight-message" role="status">{message}</p>}

      <div className="average-toggles" aria-label="Moving average lines">
        {([7, 14, 30] as const).map((days) => {
          const key = `avg${days}` as const;
          return <button key={days} type="button" className={averages[key] ? `active ${key}` : key} aria-pressed={averages[key]} onClick={() => setAverages((current) => ({ ...current, [key]: !current[key] }))}>{days === 30 ? "30-day" : `${days}-day`} average</button>;
        })}
      </div>

      {points.length > 0 ? (
        <div className="weight-chart" role="img" aria-label={`Body weight chart with ${logs.length} logged ${logs.length === 1 ? "entry" : "entries"}`}>
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={points} margin={{ top: 16, right: 18, bottom: 8, left: -10 }}>
              <CartesianGrid stroke="var(--border)" vertical={false} />
              <XAxis dataKey="date" type="number" scale="time" domain={["dataMin", "dataMax"]} tickFormatter={(value: number) => new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric" })} stroke="var(--dim)" tickLine={false} axisLine={false} fontSize={10} />
              <YAxis domain={domain} unit=" lb" stroke="var(--dim)" tickLine={false} axisLine={false} fontSize={10} width={58} />
              <Tooltip labelFormatter={(value) => new Date(Number(value)).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })} formatter={(value, name) => [`${String(value)} lb`, name]} contentStyle={{ background: "var(--surface-strong)", border: "1px solid var(--border)", borderRadius: 0, color: "var(--text)", fontSize: 12 }} />
              <Line type="monotone" dataKey="weight" name="Scale weight" stroke="var(--text)" strokeWidth={2} dot={{ r: 4, fill: "var(--text)" }} connectNulls />
              {averages.avg7 && <Line type="monotone" dataKey="avg7" name="7-day average" stroke="var(--accent)" strokeWidth={2.5} dot={false} />}
              {averages.avg14 && <Line type="monotone" dataKey="avg14" name="14-day average" stroke="var(--avg-14)" strokeWidth={2} dot={false} />}
              {averages.avg30 && <Line type="monotone" dataKey="avg30" name="30-day average" stroke="var(--avg-30)" strokeWidth={2} dot={false} />}
            </LineChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <StateBlock><p>No weigh-ins yet. Log your first scale weight to start the trend.</p></StateBlock>
      )}
      <p className="chart-caption">Scale entries are shown as points. Averages carry the latest reading forward between weigh-ins.</p>
    </section>
  );
}

function historySetLabel(set: SetLog, isConditioning = false): string {
  const weight = set.weight.trim();
  const reps = set.reps.trim();
  // Conditioning carries no load — the set is just its minutes.
  if (isConditioning) {
    if (!reps) return "Not logged";
    return /^\d+(?:\.\d+)?$/.test(reps) ? `${reps} min` : reps;
  }
  if (!weight && !reps) return "Not logged";

  let load = weight || "—";
  if (weight && !/[a-z%]/i.test(weight)) {
    if (set.unit === "plates") load = `${weight} plates`;
    else if (set.unit === "percent") load = `${weight}%`;
    else if (set.unit === "level") load = `level ${weight}`;
    else load = `${weight} lb`;
  }
  return `${load} × ${reps || "—"}`;
}

function SessionExerciseDetails({ sessionData, className = "" }: { sessionData: SessionData; className?: string }) {
  return (
    <div className={`history-details ${className}`.trim()}>
      {sessionData.exercises.map((exercise, index) => (
        <div className="history-exercise" key={`${exercise.name}-${index}`}>
          <div className="history-exercise-copy">
            <b>{exercise.name}</b>
            <span>{exercise.target}{movementRpe(exercise) === null ? "" : ` · Avg RPE ${movementRpe(exercise)}`}</span>
            <div className="history-sets" aria-label={`${exercise.name} logged sets`}>
              {exercise.sets.map((set, setIndex) => {
                const loggedAt = confirmedAtLabel(set);
                return (
                  <span className={set.confirmed ? "" : "unconfirmed"} key={setIndex}>
                    <i>{setIndex + 1}</i>{historySetLabel(set, exercise.category === "conditioning")}{set.rpe === undefined ? "" : ` · RPE ${set.rpe}`}{loggedAt && <time dateTime={set.confirmed_at}>{loggedAt}</time>}{!set.confirmed && <em>unconfirmed</em>}
                  </span>
                );
              })}
            </div>
          </div>
          <span className="history-set-count">{exercise.sets.filter((set) => set.confirmed).length}/{exercise.sets.length}</span>
        </div>
      ))}
    </div>
  );
}

// The value a datetime-local input shows for an ISO moment, in the viewer's
// own timezone: finishing at 6:15 PM reads 18:15 wherever the phone is.
function localDateTimeInputValue(iso: string): string {
  const date = new Date(iso);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function CompletedSessionReview({
  session,
  editable,
  onBack,
  onSaved,
}: {
  session: Session;
  editable: boolean;
  onBack: () => void;
  onSaved: () => Promise<unknown>;
}) {
  const day = PROGRAM.find((item) => item.day === session.day_number);
  const [draft, setDraft] = useState<SessionData>(() => parseSessionData(session.exercise_data));
  const [saveMessage, setSaveMessage] = useState("");
  // Finish time and duration, correctable here for when the workout was
  // closed in the app well after it actually ended. The fields start at the
  // recorded values (minute precision) and are only sent when the user
  // actually changes one, so saving set edits never silently rounds the
  // recorded seconds away.
  const [finishLocal, setFinishLocal] = useState(() => session.completed_at
    ? localDateTimeInputValue(session.completed_at)
    : `${session.session_date}T12:00`);
  const [durationHours, setDurationHours] = useState(() => String(Math.floor(session.elapsed_seconds / 3600)));
  const [durationMinutes, setDurationMinutes] = useState(() => String(Math.floor((session.elapsed_seconds % 3600) / 60)));
  const [timingChanged, setTimingChanged] = useState(false);
  const repFocusRef = useRef(new Map<string, { beganConfirmed: boolean; changed: boolean; unconfirmedByTap: boolean; entered: boolean }>());
  const saveEdit = useMutation({
    mutationFn: async () => {
      if (timingChanged) {
        const finish = new Date(finishLocal);
        const hours = Number(durationHours);
        const minutes = Number(durationMinutes);
        if (!finishLocal || Number.isNaN(finish.getTime())) throw new Error("Enter the date and time you finished.");
        if (finish.getTime() > Date.now() + 5 * 60 * 1000) throw new Error("Finish time can't be in the future.");
        if (!durationHours.trim() || !durationMinutes.trim() || !Number.isInteger(hours) || hours < 0 || !Number.isInteger(minutes) || minutes < 0 || minutes > 59 || hours * 3600 + minutes * 60 > 604800) {
          throw new Error("Enter the duration as hours and minutes (minutes 0–59).");
        }
        const timing = await api.updateSessionTiming({
          id: session.id,
          weekStart: session.week_start,
          completedAt: finish.toISOString(),
          elapsedSeconds: hours * 3600 + minutes * 60,
        });
        if (!timing.updated) throw new Error("This workout's timing could not be updated.");
      }
      if (editable) {
        const result = await api.updateCompletedSession({
          id: session.id,
          weekStart: session.week_start,
          exerciseData: JSON.stringify(draft),
        });
        if (!result.updated) throw new Error("This workout could not be updated.");
      }
    },
    onSuccess: async () => {
      await onSaved();
      onBack();
    },
    onError: (error) => setSaveMessage(error instanceof Error && error.message ? error.message : "Could not save changes. Try again."),
  });
  const date = new Date(`${session.session_date}T12:00:00`);

  // Opening a completed workout shows the active logger's screen, so its
  // counts mirror the logger's and the header, progress bar, and overview
  // read the same way in both places.
  const requiredExercises = draft.exercises.filter((item) => !item.optional);
  const completionCount = requiredExercises.filter((item) => item.sets.length > 0 && item.sets.every((set) => set.confirmed)).length;
  const isBonusSession = day?.tier === "BONUS";
  const loggedMenuCount = draft.exercises.filter((item) => item.sets.some((set) => set.confirmed)).length;
  const displayCount = isBonusSession ? loggedMenuCount : completionCount;
  const displayTotal = isBonusSession ? draft.exercises.length : requiredExercises.length;
  const ratedSetRpes = draft.exercises.flatMap((exercise) => exercise.sets)
    .map((set) => set.rpe)
    .filter((value): value is number => value !== undefined);
  const sessionRpeAverage = averageRpe(ratedSetRpes);
  const recordedDuration = session.elapsed_seconds > 0
    ? session.elapsed_seconds >= 3600
      ? `${Math.floor(session.elapsed_seconds / 3600)}:${String(Math.floor((session.elapsed_seconds % 3600) / 60)).padStart(2, "0")}:${String(session.elapsed_seconds % 60).padStart(2, "0")}`
      : `${Math.floor(session.elapsed_seconds / 60)}:${String(session.elapsed_seconds % 60).padStart(2, "0")}`
    : "—";

  const updateSet = (exerciseIndex: number, setIndex: number, patch: Partial<SetLog>) => {
    setDraft((current) => ({
      exercises: current.exercises.map((exercise, currentExerciseIndex) => currentExerciseIndex !== exerciseIndex ? exercise : {
        ...exercise,
        sets: exercise.sets.map((set, currentSetIndex) => currentSetIndex !== setIndex ? set : applySetPatch(set, patch)),
      }),
    }));
    setSaveMessage("");
  };

  // Same confirmed-state gesture as the active logger: entering reps and
  // leaving the circle confirms the set; tapping a confirmed circle
  // unconfirms it. No rest timer here — this workout already happened.
  const confirmSet = (exerciseIndex: number, setIndex: number, reps: string) => {
    if (!reps.trim()) return;
    updateSet(exerciseIndex, setIndex, { reps, confirmed: true });
  };

  const updateExerciseUnit = (targetExerciseIndex: number, unit: LoadUnit) => {
    setDraft((current) => ({
      exercises: current.exercises.map((exercise, currentExerciseIndex) => currentExerciseIndex !== targetExerciseIndex ? exercise : {
        ...exercise,
        sets: exercise.sets.map((set) => ({ ...set, unit })),
      }),
    }));
    setSaveMessage("");
  };

  const addSet = (exerciseIndex: number) => {
    setDraft((current) => ({
      exercises: current.exercises.map((exercise, currentExerciseIndex) => currentExerciseIndex !== exerciseIndex ? exercise : {
        ...exercise,
        sets: [...exercise.sets, {
          weight: exercise.sets.at(-1)?.weight ?? "",
          reps: "",
          confirmed: false,
          unit: exercise.sets.at(-1)?.unit ?? "lb",
        }],
      }),
    }));
    setSaveMessage("");
  };

  const removeLastSet = (exerciseIndex: number) => {
    setDraft((current) => ({
      exercises: current.exercises.map((exercise, currentExerciseIndex) => currentExerciseIndex !== exerciseIndex || exercise.sets.length <= 1 ? exercise : {
        ...exercise,
        sets: exercise.sets.slice(0, -1),
      }),
    }));
    setSaveMessage("");
  };

  const inputsDisabled = !editable || saveEdit.isPending;

  // Opening from a scrolled week list must land at the top, like resuming.
  // The shell scrolls an ancestor container, not the window, so reset both.
  const shellRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    window.scrollTo(0, 0);
    let ancestor = shellRef.current?.parentElement;
    while (ancestor) {
      ancestor.scrollTop = 0;
      ancestor = ancestor.parentElement;
    }
  }, []);

  return (
    <div className="logger-shell review-shell" ref={shellRef}>
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <header className="logger-header">
        <div>
          <p className="kicker">Day {session.day_number} · completed · {date.toLocaleDateString(undefined, { month: "short", day: "numeric" })}</p>
          <h1>{day?.name ?? `Day ${session.day_number}`}</h1>
        </div>
        <div className="logger-header-actions">
          <div className="logger-count" aria-label={isBonusSession ? `${loggedMenuCount} of ${draft.exercises.length} bonus suggestions logged` : `${completionCount} of ${requiredExercises.length} required movements complete`}>
            <strong>{displayCount}</strong><span>/{displayTotal}</span>
          </div>
          <button className="back-to-menu-button" disabled={saveEdit.isPending} onClick={onBack} aria-label="Back to week"><span aria-hidden="true">←</span> Week</button>
        </div>
      </header>

      <div className="session-progress" aria-hidden="true">
        <div style={{ width: `${(displayCount / Math.max(displayTotal, 1)) * 100}%` }} />
      </div>

      <main className="logger-main">
        <div className="workout-overview">
          {isBonusSession ? (
            <p><b>{loggedMenuCount}</b> of {draft.exercises.length} suggestions logged · free session, nothing required</p>
          ) : (
            <p><b>{completionCount}</b> of {requiredExercises.length} required movements complete</p>
          )}
          <div className="session-rpe-average" aria-label={sessionRpeAverage === null ? "No set RPE ratings yet" : `Total RPE average ${sessionRpeAverage} across ${ratedSetRpes.length} sets`}>
            <span>Total RPE avg</span>
            <strong>{sessionRpeAverage ?? "—"}</strong>
          </div>
          <div className="session-clock" aria-label={session.elapsed_seconds > 0 ? `Recorded duration ${recordedDuration}` : "No recorded duration"}>
            <span>Duration</span>
            <strong>{recordedDuration}</strong>
          </div>
        </div>
        <div className="session-timing-editor" aria-label="Workout timing">
          <label>
            <span>Finished</span>
            <input
              aria-label="Finish date and time"
              type="datetime-local"
              value={finishLocal}
              disabled={saveEdit.isPending}
              onChange={(event) => { setFinishLocal(event.target.value); setTimingChanged(true); setSaveMessage(""); }}
            />
          </label>
          <label>
            <span>Duration</span>
            <div className="duration-entry">
              <input
                aria-label="Duration hours"
                inputMode="numeric"
                value={durationHours}
                disabled={saveEdit.isPending}
                onChange={(event) => { setDurationHours(event.target.value); setTimingChanged(true); setSaveMessage(""); }}
              />
              <i aria-hidden="true">h</i>
              <input
                aria-label="Duration minutes"
                inputMode="numeric"
                value={durationMinutes}
                disabled={saveEdit.isPending}
                onChange={(event) => { setDurationMinutes(event.target.value); setTimingChanged(true); setSaveMessage(""); }}
              />
              <i aria-hidden="true">m</i>
            </div>
          </label>
          <p>Closed the workout late? Correct the finish time and length here — Save changes at the bottom applies them.</p>
        </div>
        {!editable && <p className="review-locked">Sets are locked for workouts from earlier weeks. Finish time and duration above can still be corrected.</p>}

        <div className="exercise-list">
          {draft.exercises.map((exercise, exerciseIndex) => {
            const planned = day?.exercises.find((item) => item.name === exercise.name);
            const allHit = exercise.sets.length > 0 && exercise.sets.every((set) => set.confirmed);
            const repTarget = prescribedReps(planned);
            const isConditioning = exercise.category === "conditioning";
            const plannedSetCount = planned?.sets ?? 1;
            const ratedMovementSets = exercise.sets.filter((set) => set.rpe !== undefined);
            const movementRpeAverage = averageRpe(ratedMovementSets.map((set) => set.rpe ?? 0));
            const prescription = isConditioning
              ? `${repTarget} interval`
              : `${plannedSetCount} ${plannedSetCount === 1 ? "set" : "sets"} · ${repTarget} ${repTarget === "as performed" ? "" : "reps each"}`.trim();
            return (
              <section className={`exercise-stage ${exercise.optional ? "optional-exercise" : ""}`} key={`${exercise.name}-${exerciseIndex}`} aria-labelledby={`completed-exercise-${exerciseIndex}`}>
                <div className="exercise-title">
                  <div>
                    <p>{exercise.optional ? "Optional" : `${String(exerciseIndex + 1).padStart(2, "0")} · ${exercise.category}`}</p>
                    <h2 id={`completed-exercise-${exerciseIndex}`}>{exercise.name}</h2>
                  </div>
                  <span className={allHit ? "set-status hit" : "set-status"}>{exercise.optional ? (allHit ? "Bonus done" : exercise.sets.some((set) => set.confirmed) ? `${exercise.sets.filter((set) => set.confirmed).length}/${exercise.sets.length} bonus` : "Bonus") : allHit ? "Done" : `${exercise.sets.filter((set) => set.confirmed).length}/${exercise.sets.length}`}</span>
                </div>

                <div className="prescription-strip">
                  <div><span>Prescription</span><b>{prescription}</b></div>
                  <div><span>Program target</span><b>{isConditioning ? planned?.target ?? "As performed" : planned?.load ?? "Choose today"}</b></div>
                </div>

                <div className={`set-labels ${isConditioning ? "conditioning" : ""}`} aria-hidden="true"><span>Set</span>{!isConditioning && <span>Load</span>}<span>{isConditioning ? "Minutes" : "Reps"}</span><span>RPE</span></div>
                <div className="set-list">
                  {exercise.sets.map((set, setIndex) => (
                    <div className={`set-row ${set.confirmed ? "confirmed" : ""} ${isConditioning ? "conditioning" : ""}`} key={setIndex}>
                      <span className="set-number">{String(setIndex + 1).padStart(2, "0")}</span>
                      {!isConditioning && (
                      <div className="load-entry">
                        <input aria-label={`${exercise.name} set ${setIndex + 1} load`} placeholder="—" value={set.weight} disabled={inputsDisabled} onChange={(event) => updateSet(exerciseIndex, setIndex, { weight: event.target.value, unit: set.unit ?? (planned ? defaultLoadUnit(planned, event.target.value) : "lb") })} inputMode="decimal" />
                        {setIndex === 0 ? (
                          <select aria-label={`${exercise.name} load unit`} disabled={inputsDisabled} value={set.unit ?? (planned ? defaultLoadUnit(planned) : "lb")} onChange={(event) => updateExerciseUnit(exerciseIndex, event.target.value as LoadUnit)}>
                            <option value="lb">lb</option>
                            <option value="plates">plates</option>
                            <option value="percent">%</option>
                            <option value="level">level</option>
                          </select>
                        ) : (
                          <span className="load-unit-static" aria-hidden="true">{loadUnitLabel(set.unit ?? (planned ? defaultLoadUnit(planned) : "lb"))}</span>
                        )}
                      </div>
                      )}
                      <input
                        className="rep-circle"
                        aria-label={`${exercise.name} set ${setIndex + 1} ${isConditioning ? "minutes" : "reps"}${!editable ? "" : set.confirmed ? ", logged, tap to unconfirm" : ", tap to edit"}`}
                        title={confirmedAtLabel(set) ? `Logged ${confirmedAtLabel(set)}` : undefined}
                        value={set.reps}
                        disabled={inputsDisabled}
                        onFocus={(event) => {
                          repFocusRef.current.set(`${exerciseIndex}:${setIndex}`, { beganConfirmed: set.confirmed, changed: false, unconfirmedByTap: false, entered: false });
                          event.currentTarget.select();
                        }}
                        onClick={() => {
                          if (!set.confirmed) return;
                          const key = `${exerciseIndex}:${setIndex}`;
                          const focus = repFocusRef.current.get(key) ?? { beganConfirmed: true, changed: false, unconfirmedByTap: false, entered: false };
                          focus.unconfirmedByTap = true;
                          repFocusRef.current.set(key, focus);
                          updateSet(exerciseIndex, setIndex, { confirmed: false });
                        }}
                        onChange={(event) => {
                          const focus = repFocusRef.current.get(`${exerciseIndex}:${setIndex}`);
                          if (focus) focus.changed = true;
                          updateSet(exerciseIndex, setIndex, { reps: event.target.value, confirmed: false });
                        }}
                        onBlur={(event) => {
                          const key = `${exerciseIndex}:${setIndex}`;
                          const focus = repFocusRef.current.get(key);
                          repFocusRef.current.delete(key);
                          if (focus?.entered) return;
                          if (focus?.unconfirmedByTap && !focus.changed) return;
                          if (!set.confirmed && event.currentTarget.value.trim()) confirmSet(exerciseIndex, setIndex, event.currentTarget.value);
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            const key = `${exerciseIndex}:${setIndex}`;
                            const focus = repFocusRef.current.get(key) ?? { beganConfirmed: set.confirmed, changed: false, unconfirmedByTap: false, entered: false };
                            focus.entered = true;
                            repFocusRef.current.set(key, focus);
                            if (event.currentTarget.value.trim()) confirmSet(exerciseIndex, setIndex, event.currentTarget.value);
                            event.currentTarget.blur();
                          }
                        }}
                        inputMode="decimal"
                      />
                      <select
                        className="set-rpe"
                        aria-label={`${exercise.name} set ${setIndex + 1} RPE`}
                        disabled={inputsDisabled}
                        value={set.rpe ?? ""}
                        onChange={(event) => updateSet(exerciseIndex, setIndex, { rpe: event.target.value ? Number(event.target.value) : undefined })}
                      >
                        <option value="">—</option>
                        {RPE_OPTIONS.map((rpe) => <option key={rpe} value={rpe}>{rpe}</option>)}
                      </select>
                    </div>
                  ))}
                </div>
                {editable && (
                  <div className="set-actions">
                    <button className="add-set" type="button" disabled={saveEdit.isPending} onClick={() => addSet(exerciseIndex)}>+ Add set</button>
                    {exercise.sets.length > 1 && (
                      <button
                        className="remove-set"
                        type="button"
                        disabled={saveEdit.isPending}
                        onClick={() => removeLastSet(exerciseIndex)}
                        aria-label={`Remove last set from ${exercise.name}`}
                      >Remove last set</button>
                    )}
                  </div>
                )}
                <div className="movement-rpe-entry">
                  <div className="movement-rpe-heading">
                    <span>Movement RPE average</span>
                    <b>{movementRpeAverage === null ? "Rate each set above" : `${movementRpeAverage} / 10 · ${ratedMovementSets.length}/${exercise.sets.length} sets rated`}</b>
                  </div>
                  <details className="movement-rpe-guide">
                    <summary>RPE scale · grade every set from 1 to 10</summary>
                    <dl>
                      <div><dt>10</dt><dd>Max effort, no reps left, all-out</dd></div>
                      <div><dt>9</dt><dd>1 rep left in the tank, hard but controlled</dd></div>
                      <div><dt>8</dt><dd>2 reps left, solid working set</dd></div>
                      <div><dt>7</dt><dd>3 reps left, moderate, had more in you</dd></div>
                      <div><dt>6</dt><dd>4+ reps left, easy, warm-up weight</dd></div>
                      <div><dt>≤5</dt><dd>Very light, technique or warm-up only</dd></div>
                    </dl>
                    <p>Consistent 10s suggest holding weight. Consistent 6 or below suggests adding weight.</p>
                  </details>
                </div>
              </section>
            );
          })}
        </div>

        <div className="review-save-panel">
          <p role="status">{saveMessage}</p>
          <div>
            <button className="secondary-button" type="button" disabled={saveEdit.isPending} onClick={onBack}>Cancel</button>
            <button className="primary-button" type="button" disabled={saveEdit.isPending || (!editable && !timingChanged)} onClick={() => saveEdit.mutate()}>{saveEdit.isPending ? "Saving…" : "Save changes"}</button>
          </div>
        </div>
      </main>
    </div>
  );
}

function previousWeekKey(key: string): string {
  const date = new Date(`${key}T12:00:00`);
  date.setDate(date.getDate() - 7);
  return localDateKey(date);
}

function weeklyTrainingStreaks(sessions: Session[]): { current: number; best: number } {
  const datesByWeek = new Map<string, Set<string>>();
  for (const session of sessions) {
    if (session.status !== "completed") continue;
    const sessionDate = new Date(`${session.session_date}T12:00:00`);
    const key = weekStartKey(sessionDate);
    const dates = datesByWeek.get(key) ?? new Set<string>();
    dates.add(session.session_date);
    datesByWeek.set(key, dates);
  }

  const securedWeeks = new Set(
    [...datesByWeek.entries()].filter(([, dates]) => dates.size >= 2).map(([key]) => key),
  );
  const thisWeek = weekStartKey();
  const currentWeekSecured = (datesByWeek.get(thisWeek)?.size ?? 0) >= 2;
  let cursor = currentWeekSecured ? thisWeek : previousWeekKey(thisWeek);
  let current = 0;
  while (securedWeeks.has(cursor)) {
    current += 1;
    cursor = previousWeekKey(cursor);
  }

  let best = 0;
  for (const key of securedWeeks) {
    let run = 0;
    let runKey = key;
    while (securedWeeks.has(runKey)) {
      run += 1;
      runKey = previousWeekKey(runKey);
    }
    best = Math.max(best, run);
  }
  return { current, best };
}

// The one training calendar, rendered in both Command and History from the
// same sessions, the same protocol-cardio list, and the same shared month
// state — so a mark made anywhere shows in both, identically. Lifts mark as
// D1–D6; protocol cardio marks as C1, C2, … numbered in the order the
// sessions happened within each Sun–Sat week.
function WorkoutCalendar({ idSuffix, sessions, cardioSessions, month, onMonthChange, onOpenSession }: {
  idSuffix: string;
  sessions: Session[];
  cardioSessions: CalendarCardioSession[];
  month: Date;
  onMonthChange: (month: Date) => void;
  onOpenSession: (sessionId: number) => void;
}) {
  const today = new Date();
  const sessionsByDate = useMemo(() => {
    const grouped = new Map<string, Session[]>();
    for (const session of sessions) {
      if (session.status !== "completed") continue;
      const existing = grouped.get(session.session_date) ?? [];
      existing.push(session);
      grouped.set(session.session_date, existing);
    }
    return grouped;
  }, [sessions]);
  const cardioByDate = useMemo(() => {
    const byWeek = new Map<string, CalendarCardioSession[]>();
    for (const session of cardioSessions) {
      const existing = byWeek.get(session.week_key) ?? [];
      existing.push(session);
      byWeek.set(session.week_key, existing);
    }
    const grouped = new Map<string, { label: string; durationMin: number }[]>();
    for (const weekSessions of byWeek.values()) {
      const ordered = [...weekSessions].sort((a, b) =>
        a.started_at === b.started_at ? a.id - b.id : a.started_at < b.started_at ? -1 : 1);
      ordered.forEach((session, index) => {
        const existing = grouped.get(session.local_date) ?? [];
        existing.push({ label: `C${index + 1}`, durationMin: session.duration_min });
        grouped.set(session.local_date, existing);
      });
    }
    return grouped;
  }, [cardioSessions]);
  const monthStart = new Date(month.getFullYear(), month.getMonth(), 1);
  const calendarStart = new Date(monthStart);
  calendarStart.setDate(1 - monthStart.getDay());
  const calendarDays = Array.from({ length: 42 }, (_, index) => {
    const date = new Date(calendarStart);
    date.setDate(calendarStart.getDate() + index);
    return date;
  });
  const inShownMonth = (dateKey: string) => {
    const date = new Date(`${dateKey}T12:00:00`);
    return date.getFullYear() === month.getFullYear() && date.getMonth() === month.getMonth();
  };
  const monthSessionCount = sessions.filter((session) =>
    session.status === "completed" && inShownMonth(session.session_date)).length;
  const monthCardioCount = cardioSessions.filter((session) => inShownMonth(session.local_date)).length;
  const streaks = weeklyTrainingStreaks(sessions);
  const monthLabel = month.toLocaleDateString(undefined, { month: "long", year: "numeric" });
  const titleId = `calendar-title-${idSuffix}`;

  const shiftMonth = (amount: number) => onMonthChange(new Date(month.getFullYear(), month.getMonth() + amount, 1));
  const returnToToday = () => onMonthChange(new Date(today.getFullYear(), today.getMonth(), 1));

  return (
    <section className="workout-calendar" aria-labelledby={titleId}>
      <div className="calendar-stats">
        <div className="streak-hero">
          <span>Current streak</span>
          <strong>{streaks.current}<small> wk</small></strong>
          <p>2+ training days per week</p>
        </div>
        <div className="calendar-stat">
          <span>This month</span>
          <strong>{monthSessionCount}</strong>
          <small>lifts · {monthCardioCount} cardio</small>
        </div>
        <div className="calendar-stat">
          <span>Best streak</span>
          <strong>{streaks.best}</strong>
          <small>weeks</small>
        </div>
      </div>

      <div className="calendar-toolbar">
        <div>
          <p className="kicker">Training calendar</p>
          <h2 id={titleId}>{monthLabel}</h2>
        </div>
        <div className="calendar-controls">
          <button type="button" onClick={returnToToday}>Today</button>
          <button type="button" aria-label="Previous month" onClick={() => shiftMonth(-1)}>←</button>
          <button type="button" aria-label="Next month" onClick={() => shiftMonth(1)}>→</button>
        </div>
      </div>

      <div className="calendar-grid" role="grid" aria-label={`${monthLabel} workout calendar`}>
        {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((day) => <span className="calendar-weekday" role="columnheader" key={day}>{day}</span>)}
        {calendarDays.map((date) => {
          const dateKey = localDateKey(date);
          const daySessions = sessionsByDate.get(dateKey) ?? [];
          const dayCardio = cardioByDate.get(dateKey) ?? [];
          const primarySession = daySessions[0];
          const inMonth = date.getMonth() === month.getMonth();
          const isToday = dateKey === localDateKey(today);
          const parts: string[] = [];
          if (daySessions.length) {
            parts.push(`${daySessions.length} workout${daySessions.length === 1 ? "" : "s"}: ${daySessions.map((session) => `Day ${session.day_number}`).join(", ")}`);
          }
          if (dayCardio.length) {
            parts.push(`cardio ${dayCardio.map((mark) => `${mark.label} (${mark.durationMin} min)`).join(", ")}`);
          }
          const label = `${date.toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" })}${parts.length ? `, ${parts.join("; ")}` : ", no workout or cardio"}`;
          const content = (
            <>
              <span className="calendar-day-number">{date.getDate()}</span>
              {(daySessions.length > 0 || dayCardio.length > 0) && (
                <span className="calendar-marks" aria-hidden="true">
                  {daySessions.slice(0, 2).map((session) => (
                    <b key={`lift-${session.id}`} className="calendar-mark lift">D{session.day_number}</b>
                  ))}
                  {daySessions.length > 2 && <i className="calendar-mark-more">+{daySessions.length - 2}</i>}
                  {dayCardio.map((mark) => (
                    <b key={`cardio-${mark.label}`} className="calendar-mark cardio">{mark.label}</b>
                  ))}
                </span>
              )}
            </>
          );
          const dayClass = `calendar-day ${daySessions.length ? "trained" : ""} ${dayCardio.length ? "cardio-trained" : ""} ${inMonth ? "" : "outside"} ${isToday ? "today" : ""}`;
          return primarySession ? (
            <button type="button" role="gridcell" key={dateKey} aria-label={`${label}. Open session.`} className={dayClass} onClick={() => onOpenSession(primarySession.id)}>{content}</button>
          ) : (
            <div role="gridcell" key={dateKey} aria-label={label} className={dayClass}>{content}</div>
          );
        })}
      </div>
      <p className="calendar-key">
        <span className="calendar-key-lift" aria-hidden="true" /> D = completed lift
        <span className="calendar-key-cardio" aria-hidden="true" /> C1, C2… = protocol cardio in week order · tap a lift day to review it
      </p>
    </section>
  );
}

function HistoryView({ sessions, cardioSessions, calendarMonth, onCalendarMonthChange, totalWorkouts, onOpenSession, onRestoreSession, restoringSessionId }: { sessions: Session[]; cardioSessions: CalendarCardioSession[]; calendarMonth: Date; onCalendarMonthChange: (month: Date) => void; totalWorkouts: number; onOpenSession: (sessionId: number) => void; onRestoreSession: (sessionId: number) => void; restoringSessionId: number | null }) {
  const visible = sessions.filter((session) => session.status === "completed");
  // Sessions closed without finishing still hold real logged work. Surface
  // the ones with at least a few confirmed sets so the work can be counted
  // again instead of disappearing; empty shells stay out of the way.
  const restorable = sessions
    .filter((session) => session.status === "abandoned")
    .map((session) => {
      const sessionData = parseSessionData(session.exercise_data);
      const confirmedSets = sessionData.exercises.reduce((sum, item) => sum + item.sets.filter((set) => set.confirmed).length, 0);
      const totalSets = sessionData.exercises.reduce((sum, item) => sum + item.sets.length, 0);
      return { session, confirmedSets, totalSets };
    })
    .filter((entry) => entry.confirmedSets >= 4);
  return (
    <section className="secondary-view">
      <div className="all-time-workouts" aria-label={`${totalWorkouts} total workouts recorded all time`}>
        <b>{totalWorkouts}</b>
        <span>Total workouts recorded all time</span>
      </div>
      {restorable.length > 0 && (
        <div className="history-restorable" aria-label="Sessions with logged work that are not counted">
          <p className="kicker">Not counted yet</p>
          <h2>Logged work that never got counted.</h2>
          <p>These sessions were closed without finishing, so they dropped out of your totals. Restore one and it counts as a completed workout, exactly as logged.</p>
          {restorable.map(({ session, confirmedSets, totalSets }) => {
            const day = PROGRAM.find((item) => item.day === session.day_number);
            const date = new Date(`${session.session_date}T12:00:00`);
            return (
              <div className="history-restorable-row" key={session.id}>
                <div>
                  <h3>Day {session.day_number} · {day?.name ?? "Workout"} — {date.toLocaleDateString(undefined, { month: "short", day: "numeric" })}</h3>
                  <p>{confirmedSets}/{totalSets} sets confirmed</p>
                </div>
                <button
                  className="stale-session-button"
                  disabled={restoringSessionId !== null}
                  onClick={() => onRestoreSession(session.id)}
                  aria-label={`Restore Day ${session.day_number} session from ${date.toLocaleDateString(undefined, { month: "short", day: "numeric" })} as completed`}
                >
                  {restoringSessionId === session.id ? "Restoring…" : "Restore as completed"}
                </button>
              </div>
            );
          })}
        </div>
      )}
      <header className="view-heading history-heading">
        <p className="kicker">Session ledger</p>
        <h1>Only the work that happened.</h1>
        <p>Unconfirmed sets remain visibly unconfirmed; the record does not round up.</p>
      </header>
      <WorkoutCalendar idSuffix="history" sessions={sessions} cardioSessions={cardioSessions} month={calendarMonth} onMonthChange={onCalendarMonthChange} onOpenSession={onOpenSession} />
      <div className="history-list">
        {visible.length === 0 && <StateBlock><p>No completed sessions yet.</p></StateBlock>}
        {visible.map((session) => {
          const day = PROGRAM.find((item) => item.day === session.day_number);
          const sessionData = parseSessionData(session.exercise_data);
          const confirmedSets = sessionData.exercises.reduce((sum, item) => sum + item.sets.filter((set) => set.confirmed).length, 0);
          const totalSets = sessionData.exercises.reduce((sum, item) => sum + item.sets.length, 0);
          const date = new Date(`${session.session_date}T12:00:00`);
          return (
            <details className="history-entry" key={session.id}>
              <summary>
                <div className="history-date"><span>{date.toLocaleDateString(undefined, { month: "short" })}</span><b>{date.getDate()}</b></div>
                <div><span className={`tier tier-${day?.tier.toLowerCase() ?? "min"}`}>{day?.tier ?? `DAY ${session.day_number}`}</span><h2>{day?.name ?? `Day ${session.day_number}`}</h2><p>{confirmedSets}/{totalSets} sets confirmed</p></div>
                <span className="details-mark">+</span>
              </summary>
              <SessionExerciseDetails sessionData={sessionData} />
            </details>
          );
        })}
      </div>
    </section>
  );
}
