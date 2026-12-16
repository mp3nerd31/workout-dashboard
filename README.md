# Workout Dashboard

Anwar's Workout Dashboard app (Muse web artifact, slug `workout-dashboard`),
exported for ChatGPT access. Auto-synced daily from Muse.

- `client/` — React client source
- `server/` — server actions + schema source
- `drizzle/` — DB migrations
- `app.db` — SQLite database (live data as of last sync)
- `data-export/` — every DB table as JSON + CSV, plus `schema.sql`
- `docs/` — training philosophy/program docs: GOAL, female-gaze training
  guidelines, nutrition protocol + log, meal templates, weigh-in log,
  health-daily, pillars state, supplement/skincare/biometric protocols
- `AGENTS.md`, `DATA-PLAN.md`, `space.json`, `package.json` — app config/notes

Excluded: node_modules, build caches/dist output, audit snapshots, secrets.
