# Nutritional Protocol — 10/10 Female Gaze Physique

Set 2026-09-28 at his request. Daily rules, enforced by audit.
Origin: rules adapted from Tim Ferriss's *The Four-Hour Body*; science graded below.
**Rule 1 (morning protein within 60 min of waking) DELETED 2026-10-12 at his instruction — "stale, delete, and not supported by data anyways." The 60-minute window urgency was already graded overstated below (total daily protein dominates); the rule, its audit, and the accountability loop's Rule 1 miss-flag carve-out are all retired. Two rules remain.**

## The 2 rules

1. **Legume floor:** 1/2–1 cup cooked legumes (black beans, lentils, or pinto beans) with every major meal.
2. **Meal monotony:** rotate strictly between 2–3 identical whole-food meal templates daily.

## Supporting target (what the rules serve)

- **Daily protein total: 200g** (~2.2 g/kg at 203 lb; top of the supported ~1.6–2.2 g/kg/day range for lifters in a deficit — set 2026-09-28 per his decision via Gemini, replacing the earlier 170–180g). The rules are the compliance mechanism; the total is the load-bearing number.
- **Fiber ramp:** 1.5–3 cups of legumes/day is a large fiber jump. Start at 1/2 cup once daily, add a serving every 3–4 days. GI distress is the predictable failure mode — ramp, don't hero-dose.

## Science verdict (graded 2026-09-28 — his question: what survives from 4HB?)

- **Meal monotony (ex-Rule 3) — STRONGEST, survives fully.** Sensory-specific satiety is well-replicated (Rolls): variety drives intake up, monotony drives it down. Fewer food decisions → better adherence, which fits his executive-function system exactly. Caveat: rotate the 2–3 templates every 1–2 weeks for micronutrient coverage. (Monotony works against you in a gaining phase — not his phase.)
- **Morning protein (ex-Rule 1) — DELETED 2026-10-12.** High-protein breakfasts do improve satiety and reduce later intake in RCTs (Leidy et al.), and even protein distribution modestly beats skewed intake for MPS — but the "60-minute window" urgency was never supported; total daily protein dominates (Morton et al. 2018). He called it: stale, not supported by data. Deleted, not downgraded.
- **Legume floor (ex-Rule 2) — WEAKEST, mostly 4HB dogma.** Legumes are an excellent food (fiber, satiety, micronutrients) and carbs support training, but "prevents accidental ketosis" is meaningless for a non-keto lifter, and "maintains intramuscular glycogen" — any carbs do that; nothing in physiology mandates legumes at *every* meal. The mandate is a compliance device, not a requirement. Kept as the default carb anchor because it's a good one, not because the rationale holds.

## Meal templates (DRAFT — his correction pending)

- **Template A (breakfast):** 4 whole eggs + 1/2 cup black beans + peppers/onions/salsa (~30g protein)
- **Template B (lunch/dinner):** chicken breast or lean beef + 3/4 cup lentils + mixed veg + olive oil (~40g protein)
- **Template C (lunch/dinner):** salmon or white fish + 3/4 cup pinto beans + greens (~35–40g protein)
- **Closer snack (as needed to hit ~180g):** Greek yogurt, cottage cheese, or 3-egg omelet

## Enforcement (mechanism built 2026-09-28 — his words: "Gemini endorses these 3 so I'll do them")

- **Zero-input tracking:** Muse maintains NUTRITION-LOG.md in this folder. Every reported meal is logged with the 2-rule audit and a protein estimate. He never logs anything himself.
- **Immediate audit:** whenever he mentions food in chat, audit on the spot — `Legumes ✓/✗ · Monotony ✓/✗ · ~Xg protein`. Rule misses are logged quietly, never flagged in chat (deleted Rule 1 was the only flag carve-out; it is gone).
- **Hourly sweep:** the accountability ping loop picks up food mentions since its last run, audits and logs them, and keeps the day's running protein total current against 200g. No absence counts as a miss anymore — no food mentions = no data.
- **Daily score:** the morning brief carries yesterday's score — rules held /2, protein vs target.
- **Escalation:** any single rule missed 2 days running gets called out bluntly in the brief with one concrete fix.
- **No-data rule:** no food mentions in a day = "no data," not a violation. Never nag asking what he ate.

## Presentation (locked 2026-09-29)
- Every food update renders the Apple-style HTML widget — never a Markdown table, never a from-scratch rebuild.
- Canonical template: `nutrition-widget-template.html` in this folder (theme-aware `var(--hatch-widget-*)` neutrals, dark-mode safe). Fill the `{{placeholders}}`, keep structure/classes identical.
- Burn figure is hardwired: same-day HealthKit via device backfill (start_date=end_date=today) before health-cli query. Never present yesterday's total or a "pending" placeholder as today's burn.
- No rules checklist in the widget — the three rules are aspirational and misses are never surfaced (his call 2026-09-29).
- RATING MODEL (permanent 2026-09-30, FINAL — his call): four clearly labeled sections, each with its own score + letter grade. INTAKE = the food rubric (40/35/15/10). EXPENDITURE = the burn itself: 5 pts steps vs 10k, 3 pts exercise vs 60 min, 2 pts total burn vs 3,100 (= intake target 2,000 + phase deficit target 1,100); each component caps at max. DEFICIT = the outcome vs the 1,000–1,200 kcal on-target band (phase target 1,100, ratified 2026-10-18): 1000–1200 = 10, below = 10 × deficit/1000, above = 10 − 10×(deficit−1200)/500 floored at 0, surplus = 0. Muscle-burning (rolling, re-based 2026-10-19): only when the 7-day rolling deficit exceeds the Alpert ceiling 1,330 kcal/day, or exceeds 1,200 with rolling protein under 200g/day. DAY = the total grade.
- THE DEFICIT IS NEVER GRADED FROM A PRELIMINARY BURN (permanent 2026-09-30 — the core lesson he taught me: a B intake plus an A+ expenditure cannot produce a bad deficit; if the numbers look that way the burn data is incomplete, not the day). While the burn is preliminary or missing, the DEFICIT section shows "pending" with no grade and the DAY score is a flagged provisional blend (50/50 intake+expenditure, or intake-only with no burn). Once the burn is verified, the day binds: min(deficit score, 50% deficit + 25% intake + 25% expenditure) — it can only pull the grade down when diet quality or expenditure lag, never flatter a bad outcome. All ratings persisted on the log entry (`expenditure_score`, `deficit_score`, `day_score`, `day_provisional`); computed by `fill-nutrition-widget.py`.
- PROJECTED BURN (permanent 2026-09-30 — his call): when he explicitly asks for it, the burn may be projected from his authoritative inputs (his manual step count + logged training) anchored on complete typical days, with the method stored on the log entry (`burn.projected`, `burn.projection_method`). A projected burn IS gradable but every surface labels it "projected — full sync pending", and the real HealthKit pull replaces it on arrival. Never present a projection as measured.
- One-sentence explanations (permanent 2026-09-30, his call): day, intake, expenditure, and deficit each carry exactly one sentence explaining the rating. Food-item grades never get explanations.
