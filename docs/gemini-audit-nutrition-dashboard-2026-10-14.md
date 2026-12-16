# Gemini Argon Audit — Nutrition Widget + Workout Dashboard
**Date:** 2026-10-14 · **Consult:** Gemini 4 Argon, HIGH thinking, one consult per system, real source in both packets · **Status:** AUDIT ONLY — nothing implemented; the fix list at the end is Anwar's decision list.

**Method note:** Argon's factual claims about the code were cross-checked line-by-line against the source before being repeated here. Verified volume math was recomputed by hand from the PROGRAM data. Where Argon was wrong or overstated, it's called out in §3 — read those before acting on the raw responses (saved in `hidden_files/argon-audit-*-raw-2026-10-14.md`). Infra note: full-size packets died at ~271s (upstream connection drop) three times; trimmed packets (~57K / ~67K chars) completed in ~2–3 min each.

---

## 1. GRADES

### A. Nutrition widget system
| Axis | Score | One-line verdict |
|---|---|---|
| Design / UX | **8.6** | Apple-style hierarchy and honest measured/preliminary labeling are genuinely excellent; the static calorie ring and punitive intraday framing cost it. |
| Code correctness | **6.4** | The DB-only data layer + verifier concept is 10/10; three real defects (noon cliff, verifier self-failure, partial-day overwrite) drag it down. |
| Goal alignment | **7.2** | Burn math serves the cut; the encoded targets and meter zones contradict his protocol in four places. |
| MFP-replacement (coach + widget) | **8.8** | Chat logging against locked templates + real-time feedback beats MFP's dead journal decisively; the missing piece is intraday "remaining" framing. |
| Feedback layer | **8.5** | Immediate math on every report; reaches 10 when remaining macros are translated into a concrete next template meal. |

### B. Workout Dashboard + program
| Axis | Score | One-line verdict |
|---|---|---|
| Program | **5.8** | The ranked MIN/REC/MAX queue is 10/10 for a shift worker and side delts are perfectly dosed; session lengths breach the 60-min cap and several choices fight the cut. |
| Code correctness | **4.9** | Clean types and a thoughtful fractional-volume model, undermined by a progression engine with unreachable/misfiring rules and sync-layer data-integrity bugs. |
| Design / UX | **6.2** | Coach rationale inline with the logger is strong; the set-confirm interaction is actively dangerous mid-workout. |

---

## 2. FINDINGS

### A. Nutrition

**CRITICAL**

1. **The intraday protection switches off at noon — partial burns get graded as final during his 15:00–23:30 shift.** `healthsync_burn()` sets `intraday = True` only when `now.hour < 12`. After 12:00, today's still-accumulating DB row (basal missing ~8 hours of his shift at a 15:00 glance) has `estimated/projected/intraday` all false, so `burn_prelim` is false and the deficit is graded off the partial burn — a fake low day grade at exactly the moment he checks his phone at work. Basal also cliff-drops at noon from the pro-rated full-day value back to the raw partial value. *(Verified in source.)*
2. **The verifier hard-FAILS every pre-noon render.** Before noon the fill script pro-rates basal (`basal / elapsed × 24`) and stamps that TDEE into the provenance comment; `verify-nutrition-widget.py` asserts the comment's TDEE equals raw DB basal+active. They can never agree before noon, so the safety gate is broken for the entire morning. (Also: 00:00–00:15 the note claims "basal pro-rated" when the `elapsed > 0.25` guard skipped the pro-rate.) *(Verified.)*
3. **Partial-sync PAST days are treated as complete and overwrite the log's stored burn/flags.** For any past day with a DB row, all flags are false and `entry["burn"] = burn` replaces the stored burn wholesale (only `steps_reported` is carried over); recomputed ratings then persist to `nutrition-log.json`. A day whose final sync was a partial snapshot loses its "provisional / deficit pending" protection and gets a false final grade written into history. *(Verified mechanism.)*

**WORTH FIXING**

4. **Fat target (50 g) is incompatible with his locked templates.** Chipotle bowl (44.5 g fat) + T2 breakfast (24 g) = 68.5 g before any bridge food; even with the current T2 v3 (Fairlife 0%), a pure-template day lands ~59 g — over target before Oikos/Core Power. On 2026-10-13 actual fat was 84.5 g → fat rubric scored 0, costing the full weighted point. Fix direction (Argon's, arithmetic checks out): fat target ~65–70 g with carbs cut to ~135–145 g (keeps 2,000 kcal), or widen fat's per-point penalty.
5. **Symmetric `abs()` macro penalties contradict the protocol.** 230 g protein is penalized exactly like 170 g, though 200 g is a floor, not a ceiling. Eating 20 g fat (a disciplined Fairlife-0% day) scores the same 0 on fat as eating 80 g. And there is no explicit flag when intake falls below the 1,900 kcal floor — the day-score cap (`min(deficit_score, blend)`) can even let a crash day (1,300 kcal / 110 g P, Argon's worked example) outscore a compliant low-burn day.
6. **The pace meter puts his hard cap in the "sweet spot."** At ~203 lb, 2.0 lb/wk = 0.985% BW — inside the blue 0.5–1.0% "sweet spot" band. The red "muscle-burning" zone starts at 1.25% ≈ 2.54 lb/wk. The meter literally shows green/blue at and past his hard cap.
7. **The calorie ring is hardcoded to 100% full.** `stroke-dashoffset="0"` is static in the template; the fill script never computes an offset. 0 kcal and 2,000 kcal render the identical full ring — the widget's hero visual carries no information. *(Found independently in my own pass; Argon confirmed.)*
8. **No "remaining" numbers — the MFP core loop is missing.** Mid-day, the widget shows vs-target deltas (`Cal −1,040`) framed as an end-of-day grade instead of "X kcal left in budget · Y g protein left to 200." Argon's top feedback upgrade: when rendering today, show Remaining + a one-line next-meal solver from the locked templates (e.g., "68 g P / 910 kcal left → 1× Chipotle bowl, or 2× Oikos + 1× Core Power"), and shift pacing checks into his 15:00–23:30 work window.
9. **Rest days are graded as failures.** Expenditure on a planned rest day (10k steps, 0 exercise min, 2,500 burn) caps at ~6.8 = D. Recovery days get punished by the score model.
10. **Single-day projection noise.** `weeks = (cur_w − 178) / lb_wk` uses today's deficit alone (gated on a verified burn); the projected finish date swings by months between rest and training days. A 7-day rolling deficit is the honest input.
11. **Smaller code defects (all verified):** the "biggest drag" driver uses % -of-target instead of the rubric's actual point loss and misidentifies the drag macro; NEAT can render negative (unclamped `active − workout`); the log write-back is conditional on rating changes and non-atomic (no temp-file + rename — a crash mid-write can truncate the log of record); the verifier's docstring claims it checks the protein total and never does; `_time_key` mis-sorts 12-hour PM time strings if any are logged that way; the expenditure score uses summed session minutes while the display uses the MAX(session, Apple exercise minutes) rule (minor inconsistency).

**What Argon praised (keep):** the DB-only data layer with fail-loud malformed rows, the provenance comment in every render, per-food protein-density grades, workout/NEAT disambiguation ("part of active above, not extra"), and the never-grade-a-preliminary-burn rule — the architecture's honesty contract is the strongest part of the system.

### B. Workout Dashboard + program

**CRITICAL**

1. **The deload rule is unreachable for anyone who logs RPE.** The branch `latestRpe !== null && !allHit` returns a hold on every path; the deload branch below it requires `latestRpe === null`. A lifter failing sets at RPE 9–10 for weeks gets "● Hold" forever (with a "Deload risk" flag the engine itself never acts on). *(Verified — this is the engine's central logic hole.)*
2. **The RPE ≤ 7 rule prescribes +10 lb on isolation lifts — and pre-fills it.** `latestRpe <= 7 && unit === "lb"` fires before the category branch, for compounds AND isolations, with `nextDelta: 10`. `startingWeightForExercise()` consumes `nextDelta`, so next session's lateral raise (35 lb) would be pre-filled at 45 lb. It also fires on Day 5, whose explicit prescription is RPE 7–8 — logging the target RPE earns an "undertraining signal" and +10 lb. *(Verified, including the pre-fill path.)*
3. **Two more progression misfires (verified):** (a) stall detection requires RPE to *strictly* increase across 4 same-load sessions — grinding at RPE 9.5 four straight sessions falls through to "▲ +5 lb"; (b) the RPE-10 hold uses strict `=== 10` against an *averaged* RPE, so sets of 9/10/10/10 (avg 9.8) also fall through to "+5 lb."
4. **Tapping the rep circle to edit pre-filled reps confirms the set at the pre-filled count — and starts the rest timer.** Sets are pre-filled with target reps; `onClick` fires `logSet()` (which sets `confirmed: true` and calls `startRestTimer()`) before he can type the real number. Editing the text un-confirms and blur re-confirms, so the trap is the tap-and-don't-edit path — a set he performed at 10 reps resting as confirmed 12 in the log, with the rest timer running. There is no tap-to-unconfirm. *(Verified.)*
5. **Every sync clones all exercise notes into the active day.** The logger seeds its notes state from ALL days' notes (keyed by exercise name only); `performFlush()` then saves every note under the *current* session's `dayNumber`. The server's unique (day, exercise) index turns this into cross-day note copies in the DB on every flush. *(Verified.)*
6. **A rejected server write (`applied: false`) wedges the client permanently.** The flush returns "pending," the pending session stays `dirty: true` forever, and the overlay keeps shadowing server data with the rejected local copy — no reconciliation path exists. This is the same failure family as the documented 2026-10-03 overlay incident, still structurally present. *(Verified.)*

**WORTH FIXING**

7. **Movement-name collisions corrupt progression history.** `canonicalMovementName` merges Day 1 "DB Lateral Raise" (45 lb) with Days 2–4 "Lateral Raise" (35 lb), and Day 3 Paused Bench (3×5) with Day 6 Paused Bench (1 set) — history matching ignores the day, so each lift's "last session" is whichever namesake ran most recently, breaking starting weights and stall detection.
8. **Offline data-loss paths (verified):** the single pending-session slot means completing Day 1 in a dead zone then starting Day 2 before a successful flush overwrites Day 1 unsynced; if a `startSession` response is lost after the server inserted, the next flush inserts a duplicate active session.
9. **Load parsing silently truncates real prescriptions.** `loggedLoad`'s regex reads "2 plates + 35/side" as `{2, plates}` and "65–70%" as `65`, and it reads the last set with a weight **regardless of the confirmed flag** — a pre-filled, never-performed set can serve as progression evidence.
10. **Rep-range progression never fires for compounds.** The compound branch returns before the double-progression block, so OHP (6–8) and Lat Pulldown/Pull-Up (6–10) add +5 lb the moment the range *minimum* is hit. Most fixed-rep isolations can't use double progression either (range min = max).
11. **6-day volume audit drops Glutes and undercounts bench.** `FRACTIONAL_VOLUME_AUDITS[6]` has no Glutes row (the row exists in the 4-day table), so Glutes vanish from the 6-day view; Day 6's Paused Bench (target "65–70%", no "×") fails `isSpecifiedVolumeExercise` and its chest/triceps sets are never counted.
12. **Program vs the 60-minute cap (set counts verified; times are Argon's estimates):** Day 1 = 21 sets (~65–70 min), Day 2 = 22 (~60–65), Day 3 = 21 + optional calves with THREE barbell lifts (squat 4×5, paused bench 3×5, RDL 4×6) (~75–85 — the worst breach), Day 4 = 22 with two unilateral compounds (~70–80), Day 5 = 18 sets + a 30–40 min incline walk inside the session (~75–85), Day 6 = 15 (~40–45, the only comfortable day).
13. **Program priority/cut tensions (Argon's coaching judgment, numbers verified):** on the default 4-day tier, Chest — priority #2 — sits at bare MEV (10 sets) behind Biceps (13.5) and Quads (13); side delts are a perfect 16 sets / 4×wk at MAV. Day 1 runs heavy OHP *before* Incline DB Press, pre-fatiguing the upper-chest movement. The Day 3 paused bench at "65–70%" has no defined anchor (of 1RM? of Day-1 load?) and Day 6's is a single set with no rep target — as *trackable prescriptions* they're broken regardless of load choice. 6-day biceps (19.5 sets, 5×/wk) and back (18) are heavy doses for a 700–1,000 kcal deficit.

**Volume table (hand-recomputed from PROGRAM + credit map; matches the app's own computed audit):**

| Muscle (priority) | 4-day | 6-day | RP MAV | Note |
|---|---|---|---|---|
| Side delts (1) | 16 · 4×/wk | 16 · 4×/wk | 16–22 | Perfectly dosed |
| Chest (2) | 10 · 2×/wk | 15 (+1 uncounted) | 12–20 | At MEV on the default tier |
| Back (3) | 14 | 18 | 14–22 | Solid; 18 is rich on a cut |
| Triceps (4) | 8 | 11 | 10–14 | Below MAV at 4 days |
| Biceps (5) | 13.5 | 19.5 | 14–20 | Out-volumes chest at 4 days |
| Rear delts (6) | 9.5 | 14.5 | 10–16 | Good |
| Quads (7) | 13 · 2×/wk | 13 | 12–18 | Fine — but ahead of chest |
| Hamstrings (8) | 10 | 10 | 10–16 | Appropriate |
| Glutes (9) | 8.5 | 8.5 (hidden in 6-day UI) | 4–12 | Fine; display bug only |
| Core (10) | 0 | 7 | — | Fine |

**UX polish (Argon):** a unit `<select>` repeated on every set row (18–22 dropdowns per session) and integer-only RPE selects (no 7.5/8.5/9.5, values 1–5 useless on work sets) are mid-workout friction on a phone.

---

## 3. CROSS-CHECK NOTES — where Argon was wrong or overstated

He was unusually accurate this round (the critical findings all reproduce in source), but:

1. **"Zero exercises have `optional: true`" — FALSE as stated.** Day 3's Calf Raise carries `optional: true` (and `finishSession` does use the flag, dropping unconfirmed optional work from completed sessions). Argon's underlying point stands — no *cut-first* work (incline walk, Day 5/6 pump) is flagged optional, so the rationale's "cut first" promise has nothing to act on — and once the calf deletion lands, the literal claim becomes true. But as an audit statement about the current code, it's wrong.
2. **The 6-day Back "stale breakdown text" is dead data, not a display bug.** The static row's `"11 base + 4 straight-arm pulldowns"` string is overridden at render by the computed breakdown; the user never sees it, and the displayed sets (18) are correct. Same for the 4-day Quads static `frequency: 1` (computed 2 displays). Code smell worth cleaning, zero user impact. The real 6-day bugs are the missing Glutes *row* and the uncounted Day 6 bench set.
3. **"No retry timer" for sync — overstated.** `performFlush` itself has no backoff, but the app re-invokes flush on a 15-second interval and on offline-change events. Retries happen; they're just dumb retries that can't fix the `applied: false` wedge (finding B6, which is real).
4. **Paused bench "RPE 4–5, too light" — disputed.** 65–70% for paused sets of 5 is a standard technique range (closer to RPE 6–8 paused). The verified defect is that the prescription is unanchored and unparseable by the app's own engine — not necessarily the load choice itself.
5. **OHP's zero triceps credit is a deliberate, commented modeling decision** in the code ("OHP earns no triceps credit"), not an oversight. Whether RP-style fractional counting should credit it is a legitimate modeling debate — flagged as Argon's disagreement with the model, not a bug.
6. **"+10 lb is how Day 1's lateral raise got its 45 lb load" — speculation.** The rule path that *could* do it is verified (finding B2); the historical claim has no evidence in the code.
7. **Nutrition crash-day example numbers are illustrative.** The direction (a 1,300 kcal / 110 g P day can outscore a compliant low-burn day under `min(deficit, blend)`) reproduces; Argon's exact 5.1 intake / 8.3 day figures assume specific carb/fat values.
8. **Day 4 "identity crisis" is a naming quibble.** The back work on the "Quad Focus" day is how Back reaches 2×/wk and 14 sets — plausibly deliberate design, not a defect.

---

## 4. THE FIX LIST — his decision list, Pareto order (nothing implemented)

**Tier 1 — data integrity & false grades (fix first)**
1. **Nutrition intraday:** treat today's burn as preliminary all day (until a completeness threshold is met), killing the noon cliff and the basal drop. [A1]
2. **Nutrition verifier:** make verify agree with the fill's intraday pro-rating (or stamp both raw and pro-rated TDEE in the provenance) so the safety gate works before noon. [A2]
3. **Nutrition history protection:** past-day DB rows below a completeness bar keep `estimated`/provisional status and never overwrite stored burn flags. [A3]
4. **Dashboard progression engine repair (one pass):** make deload reachable with RPE logged; RPE-10 hold at `>= 9.5` (averaged RPE); stall detection on non-strict RPE climb / sustained ≥9.5. [B1, B3]
5. **Dashboard +10 lb rule:** scope it to compounds; isolations cap at +2.5 lb; never let `nextDelta` from this rule pre-fill an isolation's next session. [B2]
6. **Dashboard rep-circle:** confirm on blur/Enter only, never on click; add tap-to-unconfirm. [B4]
7. **Dashboard notes:** scope note seeding and saving to the session's own day. [B5]
8. **Dashboard sync wedge:** on `applied: false`, reconcile (server-wins prompt or revision resync) instead of shadowing forever; protect the pending slot from overwrite until flushed; make `startSession` idempotent. [B6, B8]

**Tier 2 — protocol alignment & program**
9. **Nutrition targets:** fat ~65–70 g / carbs ~135–145 g at 2,000 kcal so locked templates stop auto-failing; make protein one-sided (no penalty above 200 g) and fat penalty one-sided below target; add an explicit sub-1,900 kcal floor warning. [A4, A5]
10. **Nutrition meter:** re-map pace zones so 2.0 lb/wk sits at the top of "aggressive" and anything above is red. [A6]
11. **Program session-length pass:** cut Days 3–5 to the 60-min cap (Day 3 is the worst: three barbell lifts); move Day 5's walk outside the capped session or mark it cut-first optional. [B12]
12. **Program priority pass:** get chest off bare MEV on the 4-day tier (it's priority #2, currently behind biceps and quads); swap Incline DB Press ahead of OHP on Day 1; anchor Day 3 paused bench in lb or RPE and give Day 6's bench a real prescription. [B13]
13. **Dashboard history integrity:** day-scope progression matching (or split DB/plain lateral raise and Day 3/Day 6 paused bench into distinct movements); `loggedLoad` reads confirmed sets only; parser handles "+ 35/side" and percent ranges. [B7, B9]

**Tier 3 — upgrades & polish**
14. **Nutrition intraday "remaining" block + next-meal template solver** — the MFP-replacement gap; also rest-day-aware expenditure scoring, 7-day rolling projection, and actually rendering the calorie ring. [A8, A9, A10, A7]
15. **Dashboard quick wins:** Glutes row in the 6-day audit; count Day 6 bench; rep-range progression for range compounds; RPE half-steps (7.5/8.5/9.5) and one unit control per exercise instead of per set; clean the dead static audit text and the `applyProgramSwaps` date-hack layer into a one-time migration. [B10, B11, §3.2]

*Raw Argon responses: `hidden_files/argon-audit-nutrition-raw-2026-10-14.md`, `hidden_files/argon-audit-dashboard-raw-2026-10-14.md`.*
