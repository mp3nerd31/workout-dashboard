import { api, type ApiResponse } from "./api";
import { reconcileRejectedWrite } from "./sync-merge";

type DashboardData = ApiResponse<typeof api, "getDashboard">;
type Session = DashboardData["sessions"][number];

export type PendingSession = {
  localId: number;
  // Sent as client_uuid on startSession so a retried offline start returns
  // the row it already created instead of a duplicate or a conflict.
  clientUuid: string;
  remoteId: number | null;
  weekStart: string;
  sessionDate: string;
  dayNumber: number;
  startedAt: string;
  elapsedSeconds: number;
  exerciseData: string;
  notes: Record<string, string>;
  touchedNotes: string[];
  // The value of each note the server last accepted from this draft.
  syncedNotes: Record<string, string>;
  status: "active" | "completed" | "abandoned";
  dirty: boolean;
  revision: number;
  updatedAt: number;
  // startSession refused this draft because another day is active on the
  // same date. Kept (never dropped), surfaced in the UI, retried each flush.
  conflict: boolean;
  // Wall-clock end (ms) of the running rest timer; null when none. Local to
  // this device: never sent to the server and never mints a revision.
  restEndsAt: number | null;
};

const DASHBOARD_PREFIX = "workout-dashboard:dashboard:";
// Builds before the queue kept exactly one draft in this slot. It is only
// ever read to migrate that draft into the queue (see migrateLegacyPending).
export const LEGACY_PENDING_KEY = "workout-dashboard:pending-session:v1";
// One entry per session draft: workout-dashboard:pending:<localId>.
export const PENDING_PREFIX = "workout-dashboard:pending:";
const FLUSH_LEASE_KEY = "workout-dashboard:flush-lease";
export const OFFLINE_CHANGE_EVENT = "workout-dashboard-offline-change";

// Some embedded browsers expose localStorage but throw a SecurityError as soon
// as it is read. Keep storage optional so a privacy setting can never prevent
// the server-backed dashboard from opening. The in-memory map preserves the
// current tab's drafts when persistent storage is unavailable or full.
const memoryStorage = new Map<string, string>();
// Keys whose latest write reached memory but not localStorage. Only these
// are served from memory while localStorage works, so a draft another tab
// cleared is not resurrected from this tab's memory.
const memoryOnlyKeys = new Set<string>();

function readStoredValue(key: string): string | null {
  try {
    const stored = localStorage.getItem(key);
    if (stored !== null) return stored;
    return memoryOnlyKeys.has(key) ? memoryStorage.get(key) ?? null : null;
  } catch {
    return memoryStorage.get(key) ?? null;
  }
}

// What localStorage itself holds for a key; undefined when it is unusable.
function durableValue(key: string): string | null | undefined {
  try {
    return localStorage.getItem(key);
  } catch {
    return undefined;
  }
}

function dropDashboardCaches(exceptKey?: string): void {
  try {
    const keys: string[] = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key?.startsWith(DASHBOARD_PREFIX) && key !== exceptKey) keys.push(key);
    }
    for (const key of keys) localStorage.removeItem(key);
  } catch {
    // Nothing to free.
  }
  for (const key of Array.from(memoryStorage.keys())) {
    if (key.startsWith(DASHBOARD_PREFIX) && key !== exceptKey) memoryStorage.delete(key);
  }
}

// Returns whether the value reached localStorage.
function writeStoredValue(key: string, value: string): boolean {
  memoryStorage.set(key, value);
  try {
    localStorage.setItem(key, value);
    memoryOnlyKeys.delete(key);
    return true;
  } catch {
    // A full store must never cost a workout draft: cached dashboards are
    // disposable, so free them and try once more.
    if (!key.startsWith(DASHBOARD_PREFIX)) {
      dropDashboardCaches();
      try {
        localStorage.setItem(key, value);
        memoryOnlyKeys.delete(key);
        return true;
      } catch {
        // Fall through to the in-memory copy.
      }
    }
    memoryOnlyKeys.add(key);
    return false;
  }
}

function removeStoredValue(key: string): void {
  memoryStorage.delete(key);
  memoryOnlyKeys.delete(key);
  try {
    localStorage.removeItem(key);
  } catch {
    // The value is already gone from this tab's fallback store.
  }
}

function storedKeys(prefix: string): string[] {
  const keys = new Set<string>();
  let localStorageUsable = true;
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key?.startsWith(prefix)) keys.add(key);
    }
  } catch {
    localStorageUsable = false;
  }
  for (const key of memoryStorage.keys()) {
    if (key.startsWith(prefix) && (!localStorageUsable || memoryOnlyKeys.has(key))) keys.add(key);
  }
  return Array.from(keys);
}

function parseJson(value: string | null): unknown {
  if (!value) return null;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDashboardData(value: unknown): value is DashboardData {
  if (!isRecord(value)) return false;
  return (
    ["cut", "maintain", "build"].includes(String(value.training_phase)) &&
    Array.isArray(value.completed_days) &&
    typeof value.total_workouts === "number" &&
    Number.isInteger(value.total_workouts) &&
    value.total_workouts >= 0 &&
    Array.isArray(value.sessions) &&
    Array.isArray(value.day_notes) &&
    Array.isArray(value.exercise_notes) &&
    Array.isArray(value.body_weight_logs) &&
    (value.active_session === null || isRecord(value.active_session))
  );
}

function normalizeNotes(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
}

// Accepts both the queue entry shape and the legacy single-slot shape (which
// lacks clientUuid, syncedNotes and conflict). A legacy draft gets a
// deterministic clientUuid derived from its localId, so every retry of its
// start carries the same id.
export function normalizePendingSession(value: unknown): PendingSession | null {
  if (!isRecord(value)) return null;
  const localId = typeof value.localId === "number" ? value.localId : null;
  const remoteId = value.remoteId === null || typeof value.remoteId === "number" ? value.remoteId : null;
  const weekStart = typeof value.weekStart === "string" ? value.weekStart : null;
  const sessionDate = typeof value.sessionDate === "string" ? value.sessionDate : null;
  const dayNumber = typeof value.dayNumber === "number" ? value.dayNumber : null;
  const exerciseData = typeof value.exerciseData === "string" ? value.exerciseData : null;
  if (localId === null || weekStart === null || sessionDate === null || dayNumber === null || exerciseData === null) return null;
  const status = value.status === "completed" || value.status === "abandoned" ? value.status : "active";
  const updatedAt = typeof value.updatedAt === "number" && Number.isFinite(value.updatedAt) ? value.updatedAt : Date.now();
  const revision = typeof value.revision === "number" && Number.isInteger(value.revision) && value.revision >= 0 ? value.revision : 1;
  return {
    localId,
    clientUuid: typeof value.clientUuid === "string" && value.clientUuid.length >= 8 ? value.clientUuid : `legacy-draft:${localId}`,
    remoteId,
    weekStart,
    sessionDate,
    dayNumber,
    startedAt: typeof value.startedAt === "string" ? value.startedAt : new Date(updatedAt).toISOString(),
    elapsedSeconds: typeof value.elapsedSeconds === "number" && Number.isFinite(value.elapsedSeconds) ? Math.max(0, value.elapsedSeconds) : 0,
    exerciseData,
    notes: normalizeNotes(value.notes),
    touchedNotes: Array.isArray(value.touchedNotes)
      ? value.touchedNotes.filter((entry): entry is string => typeof entry === "string")
      : [],
    syncedNotes: normalizeNotes(value.syncedNotes),
    status,
    dirty: value.dirty !== false,
    revision,
    updatedAt,
    conflict: value.conflict === true,
    // Drafts stored before the rest timer was persisted have no field.
    restEndsAt: typeof value.restEndsAt === "number" && Number.isFinite(value.restEndsAt) ? value.restEndsAt : null,
  };
}

function notifyChange() {
  window.dispatchEvent(new Event(OFFLINE_CHANGE_EVENT));
}

function nextUpdatedAt(previous: PendingSession | null): number {
  return Math.max(Date.now(), (previous?.updatedAt ?? 0) + 1);
}

function pendingKey(localId: number): string {
  return `${PENDING_PREFIX}${localId}`;
}

function newClientUuid(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  } catch {
    // Insecure contexts can lack randomUUID.
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}-${Math.random().toString(36).slice(2, 12)}`;
}

function uniqueLocalId(): number {
  let localId = -Date.now();
  while (readStoredValue(pendingKey(localId)) !== null) localId -= 1;
  return localId;
}

export function loadCachedDashboard(weekStart: string): DashboardData | null {
  const parsed = parseJson(readStoredValue(`${DASHBOARD_PREFIX}${weekStart}`));
  if (!isDashboardData(parsed)) return null;
  // Caches written before calendar cardio shipped lack the field; keep the
  // cached dashboard (and the workout on it) usable offline instead of
  // discarding it. The next successful fetch replaces it with real marks.
  if (!Array.isArray(parsed.calendar_cardio_sessions)) {
    return { ...parsed, calendar_cardio_sessions: [] };
  }
  return parsed;
}

// Only the current week's dashboard is kept: the payload carries the full
// session history, and stale weeks would otherwise crowd out the drafts.
export function saveCachedDashboard(weekStart: string, data: DashboardData): void {
  const key = `${DASHBOARD_PREFIX}${weekStart}`;
  dropDashboardCaches(key);
  writeStoredValue(key, JSON.stringify(data));
}

// HARD SAFETY PATH. A device updated from the single-slot build may hold an
// unsynced draft in LEGACY_PENDING_KEY. Move it into the queue losslessly:
// the queue copy is written and read back from durable storage before the
// legacy slot is removed, a queue entry for the same draft is only kept over
// it when it is at least as new, and a legacy value that cannot be parsed is
// left untouched. Runs on every queue read, so a draft written by an old
// build still open in another tab is picked up too.
export function migrateLegacyPending(): void {
  const raw = readStoredValue(LEGACY_PENDING_KEY);
  if (raw === null) return;
  const legacy = normalizePendingSession(parseJson(raw));
  if (!legacy) return;
  const key = pendingKey(legacy.localId);
  const existingRaw = readStoredValue(key);
  const existing = normalizePendingSession(parseJson(existingRaw));
  const existingIsNewer = Boolean(existing && (
    existing.revision > legacy.revision
    || (existing.revision === legacy.revision && existing.updatedAt >= legacy.updatedAt)
  ));
  const keptRaw = existingIsNewer && existingRaw !== null ? existingRaw : JSON.stringify(legacy);
  // Also covers a queue copy that so far only reached memory.
  if (durableValue(key) !== keptRaw) writeStoredValue(key, keptRaw);
  const durable = durableValue(key);
  // localStorage unusable: the legacy value itself only lived in memory.
  if (durable === undefined || durable === keptRaw) removeStoredValue(LEGACY_PENDING_KEY);
}

function readPending(localId: number): PendingSession | null {
  return normalizePendingSession(parseJson(readStoredValue(pendingKey(localId))));
}

function writePending(pending: PendingSession): void {
  writeStoredValue(pendingKey(pending.localId), JSON.stringify(pending));
}

function startedAtMs(pending: PendingSession): number {
  const value = Date.parse(pending.startedAt);
  return Number.isFinite(value) ? value : pending.updatedAt;
}

// Drafts that only reached memory (storage was full or throwing) are written
// through again as soon as storage accepts them.
function persistMemoryOnlyDrafts(): void {
  for (const key of Array.from(memoryOnlyKeys)) {
    const value = memoryStorage.get(key);
    if (key.startsWith(PENDING_PREFIX) && value !== undefined) writeStoredValue(key, value);
  }
}

// Every queued draft, oldest session first.
export function loadPendingQueue(): PendingSession[] {
  persistMemoryOnlyDrafts();
  migrateLegacyPending();
  const byLocalId = new Map<number, PendingSession>();
  for (const key of storedKeys(PENDING_PREFIX)) {
    const pending = normalizePendingSession(parseJson(readStoredValue(key)));
    if (!pending || key !== pendingKey(pending.localId)) continue;
    byLocalId.set(pending.localId, pending);
  }
  return Array.from(byLocalId.values()).sort((a, b) =>
    a.sessionDate.localeCompare(b.sessionDate)
    || startedAtMs(a) - startedAtMs(b)
    || a.updatedAt - b.updatedAt,
  );
}

// The draft for a session, matched by server id or local id.
export function loadPendingFor(sessionId: number): PendingSession | null {
  const matches = loadPendingQueue().filter((pending) => pending.remoteId === sessionId || pending.localId === sessionId);
  return matches.sort((a, b) => b.revision - a.revision)[0] ?? null;
}

export function hasDirtyPending(): boolean {
  return loadPendingQueue().some((pending) => pending.dirty);
}

export function hasConflictedPending(): boolean {
  return loadPendingQueue().some((pending) => pending.dirty && pending.conflict);
}

export function savePendingSession(pending: PendingSession): void {
  writePending(pending);
  notifyChange();
}

export function clearPendingSession(localId: number): void {
  removeStoredValue(pendingKey(localId));
  notifyChange();
}

export function makePendingSession(args: {
  weekStart: string;
  sessionDate: string;
  dayNumber: number;
  exerciseData: string;
}): PendingSession {
  const now = Date.now();
  return {
    localId: uniqueLocalId(),
    clientUuid: newClientUuid(),
    remoteId: null,
    weekStart: args.weekStart,
    sessionDate: args.sessionDate,
    dayNumber: args.dayNumber,
    startedAt: new Date(now).toISOString(),
    elapsedSeconds: 0,
    exerciseData: args.exerciseData,
    notes: {},
    touchedNotes: [],
    syncedNotes: {},
    status: "active",
    dirty: true,
    revision: 1,
    updatedAt: now,
    conflict: false,
    restEndsAt: null,
  };
}

export function pendingFromLiveSession(
  session: Session,
  exerciseData: string,
  elapsedSeconds: number,
  notes: Record<string, string>,
  status: PendingSession["status"] = "active",
  touchedNotes: string[] = [],
): PendingSession {
  const previous = loadPendingFor(session.id);
  return {
    localId: previous ? previous.localId : session.id < 0 ? session.id : uniqueLocalId(),
    clientUuid: previous ? previous.clientUuid : newClientUuid(),
    remoteId: session.id > 0 ? session.id : previous ? previous.remoteId : null,
    weekStart: session.week_start,
    sessionDate: session.session_date,
    dayNumber: session.day_number,
    startedAt: session.started_at ?? (previous ? previous.startedAt : new Date().toISOString()),
    elapsedSeconds,
    exerciseData,
    notes,
    touchedNotes: Array.from(new Set([...(previous ? previous.touchedNotes : []), ...touchedNotes])),
    syncedNotes: previous ? previous.syncedNotes : {},
    status,
    dirty: true,
    revision: Math.max(previous ? previous.revision : 0, session.client_revision) + 1,
    updatedAt: nextUpdatedAt(previous),
    conflict: previous ? previous.conflict : false,
    restEndsAt: previous ? previous.restEndsAt : null,
  };
}

// Records the rest timer deadline on the session's draft in place: no new
// revision, no dirty flag, no server write. No draft, nothing to attach to.
export function saveRestDeadline(sessionId: number, restEndsAt: number | null): void {
  const pending = loadPendingFor(sessionId);
  if (!pending || pending.restEndsAt === restEndsAt) return;
  writePending({ ...pending, restEndsAt });
}

function sessionFromPending(pending: PendingSession): Session {
  const now = new Date(pending.updatedAt).toISOString();
  return {
    id: pending.remoteId ?? pending.localId,
    day_number: pending.dayNumber,
    week_start: pending.weekStart,
    session_date: pending.sessionDate,
    status: pending.status,
    started_at: pending.startedAt,
    elapsed_seconds: pending.elapsedSeconds,
    exercise_data: pending.exerciseData,
    client_revision: pending.revision,
    completed_at: pending.status === "completed" ? now : null,
    created_at: pending.startedAt,
  };
}

export function overlayPendingSession(data: DashboardData, pending: PendingSession | null, weekStart?: string): DashboardData {
  if (!pending) return data;
  const remote = pending.remoteId === null
    ? null
    : data.sessions.find((session) => session.id === pending.remoteId) ?? null;
  if (!pending.dirty && remote && remote.client_revision >= pending.revision) return data;
  // A completed row's finish time and duration are the server's to keep: a
  // stale draft overlaying its unsynced sets must not paint its stale clock
  // (or its sync time as the finish) over a corrected timing.
  const local = remote?.status === "completed"
    ? { ...sessionFromPending(pending), completed_at: remote.completed_at, elapsed_seconds: remote.elapsed_seconds }
    : sessionFromPending(pending);
  const ids = new Set([pending.localId, ...(pending.remoteId === null ? [] : [pending.remoteId])]);
  const sessions = [local, ...data.sessions.filter((session) => !ids.has(session.id))];
  if (pending.status === "active") {
    // An older day's draft never displaces a newer active workout.
    const current = data.active_session;
    const keepCurrent = current !== null && !ids.has(current.id) && current.session_date > pending.sessionDate;
    return { ...data, active_session: keepCurrent ? current : local, sessions };
  }
  if (pending.status === "completed") {
    const sameWeek = weekStart === undefined || pending.weekStart === weekStart;
    return {
      ...data,
      active_session: data.active_session && ids.has(data.active_session.id) ? null : data.active_session,
      completed_days: sameWeek
        ? Array.from(new Set([...data.completed_days, pending.dayNumber])).sort((a, b) => a - b)
        : data.completed_days,
      total_workouts: data.total_workouts + (remote?.status === "completed" ? 0 : 1),
      sessions,
    };
  }
  return {
    ...data,
    active_session: data.active_session && ids.has(data.active_session.id) ? null : data.active_session,
    sessions,
  };
}

// Overlay every queued draft, oldest first, so the newest active draft wins.
export function overlayPendingQueue(data: DashboardData, weekStart: string): DashboardData {
  return loadPendingQueue().reduce((current, pending) => overlayPendingSession(current, pending, weekStart), data);
}

// Drop clean drafts the server has fully caught up with. The draft for the
// server's current active session is kept: the logger reads it.
export function pruneSyncedPending(data: DashboardData): void {
  for (const pending of loadPendingQueue()) {
    if (pending.dirty || pending.remoteId === null) continue;
    const remote = data.sessions.find((session) => session.id === pending.remoteId);
    if (!remote || remote.client_revision < pending.revision) continue;
    if (remote.status === "active" && data.active_session?.id === remote.id) continue;
    removeStoredValue(pendingKey(pending.localId));
  }
}

type EntryResult = "synced" | "pending" | "conflict";
export type FlushResult = "none" | "synced" | "pending" | "conflict";

function exerciseNamesInData(exerciseData: string): Set<string> {
  try {
    const parsed = JSON.parse(exerciseData) as { exercises?: unknown };
    if (!Array.isArray(parsed.exercises)) return new Set();
    return new Set(
      parsed.exercises
        .map((item) => (typeof item === "object" && item !== null && "name" in item ? String((item as { name: unknown }).name) : ""))
        .filter((name) => name.length > 0),
    );
  } catch {
    return new Set();
  }
}

// Notes typed/edited in this draft, for exercises present in its data, that
// the server does not have yet. Each value is sent once, then recorded in
// syncedNotes. Clearing a note this draft already saved sends "" (the server
// deletes it); a note cleared before it was ever saved sends nothing, so the
// stored note from an earlier session is never wiped by an empty input.
export function notesToSync(current: PendingSession): Array<[string, string]> {
  const names = exerciseNamesInData(current.exerciseData);
  const touched = new Set(current.touchedNotes);
  return Object.entries(current.notes).filter(([exerciseName, note]) => {
    if (!touched.has(exerciseName) || !names.has(exerciseName)) return false;
    const synced = current.syncedNotes[exerciseName];
    if (note.trim().length === 0) return synced !== undefined && synced.trim().length > 0;
    return note !== synced;
  });
}

async function syncNotes(current: PendingSession): Promise<void> {
  const entries = notesToSync(current);
  if (entries.length === 0) return;
  const results = await Promise.allSettled(entries.map(([exerciseName, note]) => api.saveExerciseNote({
    dayNumber: current.dayNumber,
    exerciseName,
    note,
  })));
  const saved = entries.filter((_, index) => results[index]?.status === "fulfilled");
  if (saved.length === 0) return;
  const latest = readPending(current.localId);
  if (!latest) return;
  writePending({ ...latest, syncedNotes: { ...latest.syncedNotes, ...Object.fromEntries(saved) } });
}

function snapshotIntact(latest: PendingSession | null, snapshot: PendingSession): latest is PendingSession {
  return Boolean(latest && latest.updatedAt === snapshot.updatedAt && latest.revision === snapshot.revision);
}

async function flushEntry(localId: number): Promise<EntryResult> {
  // Keep one writer in flight and always advance to the newest local revision.
  // This prevents an older request from landing after a newer set/RPE edit and
  // replacing it on the server. Re-read the draft after every await.
  for (let attempt = 0; attempt < 12; attempt += 1) {
    let pending = readPending(localId);
    if (!pending || !pending.dirty) return "synced";

    if (pending.remoteId === null) {
      const started = await api.startSession({
        weekStart: pending.weekStart,
        sessionDate: pending.sessionDate,
        dayNumber: pending.dayNumber,
        exerciseData: pending.exerciseData,
        // 0, not the draft's revision: the save below then always applies.
        clientRevision: 0,
        clientUuid: pending.clientUuid,
      });
      const latest = readPending(localId);
      if (!latest) return "synced";
      if (started.conflict) {
        if (!latest.conflict) savePendingSession({ ...latest, conflict: true });
        return "conflict";
      }
      pending = { ...latest, remoteId: started.id, conflict: false };
      writePending(pending);
      notifyChange();
    }

    const current = pending;
    const remoteId = current.remoteId;
    if (remoteId === null) return "pending";

    await syncNotes(current);

    const write = { id: remoteId, exerciseData: current.exerciseData, elapsedSeconds: current.elapsedSeconds, clientRevision: current.revision };
    const result = current.status === "completed"
      ? await api.completeSession({ ...write, weekStart: current.weekStart, dayNumber: current.dayNumber })
      : current.status === "abandoned"
        ? await api.abandonSession(write)
        : await api.saveSession(write);

    if (result.applied) {
      const latest = readPending(localId);
      if (!latest) return "synced";
      if (!snapshotIntact(latest, current)) continue;
      if (current.status === "active") {
        savePendingSession({ ...latest, dirty: false, remoteId });
      } else {
        clearPendingSession(localId);
      }
      return "synced";
    }

    // Refused. This replaces the old "rebase" (copy the server's revision,
    // resend the whole local blob), which was last-writer-wins posing as a
    // merge. Now: data already on the server → done; both sides moved →
    // per-set merge, resent above the server's revision; server row already
    // closed → finalizeSession, never a silent drop. Full semantics:
    // the comment block at the top of sync-merge.ts.
    const action = reconcileRejectedWrite(current, result);
    const latest = readPending(localId);
    if (!latest) return "synced";
    if (!snapshotIntact(latest, current)) continue;
    if (action.kind === "wait") return "pending";
    if (action.kind === "done") {
      if (current.status === "active" && result.status === "active") {
        savePendingSession({ ...latest, dirty: false, revision: Math.max(latest.revision, action.serverRevision) });
      } else {
        clearPendingSession(localId);
      }
      return "synced";
    }
    if (action.kind === "retry") {
      savePendingSession({ ...latest, exerciseData: action.exerciseData, revision: action.revision, updatedAt: nextUpdatedAt(latest) });
      continue;
    }
    // finalize: the server closed this session (e.g. auto-closed from its
    // stale copy) before this device's newer data reached it.
    const finalized = await api.finalizeSession({
      id: remoteId,
      status: action.status,
      exerciseData: action.exerciseData,
      elapsedSeconds: current.elapsedSeconds,
      clientRevision: action.revision,
    });
    const afterFinalize = readPending(localId);
    if (!afterFinalize) return "synced";
    if (!finalized.applied || !snapshotIntact(afterFinalize, current)) continue;
    clearPendingSession(localId);
    return "synced";
  }
  return "pending";
}

async function flushQueue(): Promise<FlushResult> {
  const queue = loadPendingQueue().filter((pending) => pending.dirty);
  if (queue.length === 0) return "none";
  let conflicted = false;
  for (const pending of queue) {
    let result: EntryResult;
    try {
      result = await flushEntry(pending.localId);
    } catch {
      result = "pending";
    }
    // Strict order: a later draft never reaches the server before an earlier
    // one, so a newer start cannot close an older session the server has not
    // seen yet. A date conflict is independent of later dates, so it does
    // not hold the queue.
    if (result === "pending") return "pending";
    if (result === "conflict") conflicted = true;
  }
  return conflicted ? "conflict" : "synced";
}

// The flush runs in one tab at a time: Web Locks where available, otherwise
// a short lease in localStorage. Other tabs follow along via the storage
// event (see watchOtherTabs) and retry once this tab is done.
const TAB_ID = newClientUuid();
const LEASE_MS = 30000;

async function withFlushLock(run: () => Promise<FlushResult>): Promise<FlushResult> {
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (locks && typeof locks.request === "function") {
    return locks.request("workout-dashboard-flush", { ifAvailable: true }, async (lock) => lock ? run() : "pending");
  }
  const lease = parseJson(durableValue(FLUSH_LEASE_KEY) ?? null);
  if (isRecord(lease) && lease.owner !== TAB_ID && typeof lease.expires === "number" && lease.expires > Date.now()) return "pending";
  try {
    localStorage.setItem(FLUSH_LEASE_KEY, JSON.stringify({ owner: TAB_ID, expires: Date.now() + LEASE_MS }));
  } catch {
    // No shared storage means no other tab can see these drafts either.
  }
  try {
    return await run();
  } finally {
    const current = parseJson(durableValue(FLUSH_LEASE_KEY) ?? null);
    if (isRecord(current) && current.owner === TAB_ID) {
      try {
        localStorage.removeItem(FLUSH_LEASE_KEY);
      } catch {
        // Expires on its own.
      }
    }
  }
}

let activeFlush: Promise<FlushResult> | null = null;

export function flushPendingSession(): Promise<FlushResult> {
  if (activeFlush) return activeFlush;
  activeFlush = (async (): Promise<FlushResult> => {
    if (!navigator.onLine) return hasDirtyPending() ? "pending" : "none";
    return withFlushLock(flushQueue);
  })().finally(() => {
    activeFlush = null;
  });
  return activeFlush;
}

// Another tab changed the queue (or released the flush lease): refresh this
// tab's view and let its retry loop run.
export function watchOtherTabs(): () => void {
  const onStorage = (event: StorageEvent) => {
    const key = event.key;
    if (key === null || key.startsWith(PENDING_PREFIX) || key === LEGACY_PENDING_KEY || key === FLUSH_LEASE_KEY) notifyChange();
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}
