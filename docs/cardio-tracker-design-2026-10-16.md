# Cardio Protocol Tracker — Design Spec (Argon HIGH consult 2026-10-16 + Anwar's tracking refinement)

## Protocol
120 total minutes/week (Sun-Sat) at ~130 bpm. Treadmill incline walk 3 mph, incline as the dial. Template 4x30; minutes are the score. Break walks do NOT count.

## Tracking model (ANWAR'S WORD 2026-10-16 20:36)
Muse tracks it — sessions flow from Apple Health via Muse's sync pipeline into the dashboard automatically. NO manual-entry form (or strictly limited). The only in-app manual controls: reclassify a session (protocol <-> break walk) when the classifier flags a borderline one. Any other correction happens through Muse in chat.

## Argon design (condensed from the full consult)
- Section lives in the Workout Dashboard (Noir & Gold: near-black #18181D track, gold #D4AF37 fill, champagne #F3E5AB surplus edge). Mobile-first.
- Hero: "95 / 120 min" + progress bar with 30/60/90 hairline ticks; left label = minutes remaining; right verdict = factual pace copy (e.g., "25m short · Saturday closes it"; "+25m over target"; closed-short = "Closed · 90 / 120m (-30m)" in muted zinc, NEVER red, no shame mechanics, no exclamation marks).
- Bar caps at 100% width; surplus shows as champagne end-cap + true total in the hero.
- This-week session list (protocol sessions only, with min/kcal/avg HR); 12-week history strip of bars; tapping a week loads its sessions.
- Streak: consecutive Sun-Sat weeks >= 120m. Current week increments the moment it crosses 120; does not reset to 0 until Saturday 23:59 passes short. Closed-short renders muted zinc.
- FIRST WEEK = BASELINE (mode 'baseline'): the inaugural week (Oct 11-17, standard set mid-week, 95 banked) neither increments nor breaks a streak; history strip shows it muted gold labeled BASE.

## Classification (Muse's sync applies this before pushing)
- Duration floor: ignore walks < 10 min.
- HR present trumps all: avg HR >= 120 = protocol (whole-session mean runs 122-128 due to ramp-up at a true 130 hold); < 115 = break walk; 115-119 grey zone -> kcal/min tiebreak >= 9.0 = protocol, else break walk + needsReview flag.
- No HR: kcal/min >= 9.0 = protocol; 8.2-9.0 = break walk + needsReview; < 8.2 = break walk. (Protocol burns 9.5-11.5 kcal/min; break walks 4-8.)
- Manual overrides are sticky: re-syncs never overwrite a manual classification.
- Borderline sessions surface a subtle gold prompt in the section footer: [Count] [Ignore].

## Data model (for the builder)
- cardio_sessions: id, external_id (HealthKit workout id, unique), started_at ISO, local_date, week_key (Sunday date), duration_min, kcal, avg_hr, classification ('protocol'|'break_walk'|'ignored'), classification_reason, is_manual_override, needs_review.
- cardio_weeks_meta: week_key PK, mode ('standard'|'baseline'), target_min default 120.
- Server actions: syncHealthKitWalks(payload[]) idempotent upsert returning counts; setCardioClassificationOverride(sessionId, classification). (logManualCardioSession DROPPED per Anwar — no manual entry UI.)
- Weekly summary computed from sessions: bankedMin (protocol only), status + verdict copy per Argon's state machine.

## Seed data (week of Sun Oct 11, 2026 — baseline)
- Sun Oct 11: 15 min, 153 kcal — protocol
- Mon Oct 12: 45 min, 433 kcal — protocol
- Fri Oct 16: 35 min, 398 kcal — protocol
- (Break walks Tue 31m/157, Wed 35m/186, Thu 34m/257 + Mon 42m/181 = break_walk class, not counted; they may be stored for the review UI but never bank minutes.)
- Banked: 95 / 120. Remaining: 25 — Saturday Oct 17 closes it.
