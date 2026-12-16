// Pure conflict-resolution helpers for the offline queue (no storage, no
// network) so they can be tested directly.
//
// Sync semantics — a stated decision, not a CRDT:
//
// - client_revision is a counter the device bumps on every local edit. The
//   server applies a live write only when the incoming revision is strictly
//   greater than the stored one (`<`), and always reports its own revision,
//   status and data back when it refuses one.
// - A refused write whose data already matches the server (a lost response,
//   a retried request) is treated as landed.
// - When both sides moved (server revision >= ours and the data differs),
//   the two copies are merged per set: a set confirmed on either side stays
//   confirmed, and where both sides have a set, the device's values win
//   unless only the server's copy is confirmed. A confirmed set's
//   confirmed_at stamp survives the merge; when both sides confirmed the
//   set, the earlier (original) stamp wins, and a stamp is never invented
//   for a set that has none. The merge is re-sent with a revision above
//   the server's.
// - A server row that is already completed/abandoned never causes the
//   device's data to be dropped: the merged data is applied through
//   finalizeSession. The device's terminal status wins only when the
//   device's revision is ahead of the server's; otherwise the server's
//   status stands.

export type SyncStatus = "active" | "completed" | "abandoned";

export type ServerRowState = {
  client_revision: number | null;
  status: SyncStatus | null;
  exercise_data: string | null;
};

export type LocalDraftState = {
  status: SyncStatus;
  revision: number;
  exerciseData: string;
};

export type ReconcileAction =
  | { kind: "wait" }
  | { kind: "done"; serverRevision: number }
  | { kind: "retry"; revision: number; exerciseData: string }
  | { kind: "finalize"; status: "completed" | "abandoned"; revision: number; exerciseData: string };

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseExercises(raw: string): JsonRecord[] | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !Array.isArray(parsed.exercises)) return null;
    return parsed.exercises.filter(isRecord);
  } catch {
    return null;
  }
}

function setsOf(exercise: JsonRecord): JsonRecord[] {
  return Array.isArray(exercise.sets) ? exercise.sets.filter(isRecord) : [];
}

function isConfirmed(set: JsonRecord | undefined): boolean {
  return set?.confirmed === true;
}

// A set's confirmation stamp, only when the set is confirmed and the stamp
// is a real timestamp. Anything else is "unknown" and stays unknown.
function confirmedStamp(set: JsonRecord): { raw: string; ms: number } | null {
  if (!isConfirmed(set) || typeof set.confirmed_at !== "string") return null;
  const ms = Date.parse(set.confirmed_at);
  return Number.isNaN(ms) ? null : { raw: set.confirmed_at, ms };
}

// Drops a stale/invalid stamp from a set that is not confirmed, so an
// unconfirmed set never carries a done-time through a merge.
function withoutStaleStamp(set: JsonRecord): JsonRecord {
  if (isConfirmed(set) ? confirmedStamp(set) !== null || set.confirmed_at === undefined : set.confirmed_at === undefined) return set;
  const { confirmed_at: _dropped, ...rest } = set;
  return rest;
}

// Merges two copies of the same set. The device's values win unless only
// the server's copy is confirmed (the existing rule); the stamp is the
// earliest valid confirmed_at from either confirmed copy, so the original
// confirmation moment is never overwritten by a later re-confirmation on
// another device, and never fabricated when neither side has one.
function mergeSet(mine: JsonRecord, theirs: JsonRecord): JsonRecord {
  const chosen = !isConfirmed(mine) && isConfirmed(theirs) ? theirs : mine;
  if (!isConfirmed(chosen)) return withoutStaleStamp(chosen);
  const stamps = [confirmedStamp(mine), confirmedStamp(theirs)].filter(
    (stamp): stamp is { raw: string; ms: number } => stamp !== null,
  );
  if (stamps.length === 0) return withoutStaleStamp(chosen);
  const earliest = stamps.reduce((a, b) => (b.ms < a.ms ? b : a));
  return chosen.confirmed_at === earliest.raw ? chosen : { ...chosen, confirmed_at: earliest.raw };
}

export function sameSessionData(a: string, b: string): boolean {
  if (a === b) return true;
  try {
    return JSON.stringify(JSON.parse(a)) === JSON.stringify(JSON.parse(b));
  } catch {
    return false;
  }
}

// Per-set merge of two copies of one session's exercise_data. Exercises are
// matched by name and sets by position. The local copy decides order and
// exercise-level fields; a server-only set or exercise survives only if it
// carries a confirmed set, so local removals of untouched rows stick.
export function mergeSessionData(localRaw: string, serverRaw: string): string {
  const local = parseExercises(localRaw);
  const server = parseExercises(serverRaw);
  if (!local) return server ? serverRaw : localRaw;
  if (!server) return localRaw;

  const serverByName = new Map<string, JsonRecord>();
  for (const exercise of server) {
    if (typeof exercise.name === "string" && !serverByName.has(exercise.name)) serverByName.set(exercise.name, exercise);
  }
  const localNames = new Set(local.map((exercise) => exercise.name));

  const merged = local.map((exercise) => {
    const remote = typeof exercise.name === "string" ? serverByName.get(exercise.name) : undefined;
    if (!remote) return exercise;
    const localSets = setsOf(exercise);
    const remoteSets = setsOf(remote);
    const sets: JsonRecord[] = [];
    for (let index = 0; index < Math.max(localSets.length, remoteSets.length); index += 1) {
      const mine = localSets[index];
      const theirs = remoteSets[index];
      if (mine && theirs) sets.push(mergeSet(mine, theirs));
      else if (mine) sets.push(withoutStaleStamp(mine));
      else if (theirs && isConfirmed(theirs)) sets.push(withoutStaleStamp(theirs));
    }
    return { ...exercise, sets };
  });
  for (const exercise of server) {
    if (localNames.has(exercise.name)) continue;
    if (setsOf(exercise).some(isConfirmed)) {
      merged.push({ ...exercise, sets: setsOf(exercise).map(withoutStaleStamp) });
    }
  }

  let base: JsonRecord = {};
  try {
    const parsed: unknown = JSON.parse(localRaw);
    if (isRecord(parsed)) base = parsed;
  } catch {
    // parseExercises already succeeded, so this is unreachable in practice.
  }
  return JSON.stringify({ ...base, exercises: merged });
}

// Decide what to do after the server refused a live write for this draft.
export function reconcileRejectedWrite(local: LocalDraftState, server: ServerRowState): ReconcileAction {
  if (server.status === null || server.client_revision === null || server.exercise_data === null) return { kind: "wait" };
  const serverRevision = server.client_revision;
  const sameData = sameSessionData(local.exerciseData, server.exercise_data);
  const exerciseData = sameData ? local.exerciseData : mergeSessionData(local.exerciseData, server.exercise_data);
  const revision = Math.max(serverRevision, local.revision) + 1;

  if (server.status === "active") {
    if (sameData && local.status === "active") return { kind: "done", serverRevision };
    return { kind: "retry", revision, exerciseData };
  }

  const status = local.status !== "active" && local.revision > serverRevision ? local.status : server.status;
  if (sameData && status === server.status) return { kind: "done", serverRevision };
  return { kind: "finalize", status, revision, exerciseData };
}
