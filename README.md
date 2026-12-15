# FORM — Workout Tracker

A dependency-free (at runtime except CDN scripts) dark workout calendar and progression tracker. Existing data remains compatible with the original `form-workout-tracker-v1` localStorage key.

## Run

Serve this folder over HTTP, for example:

```powershell
python -m http.server 8080
```

Open `http://localhost:8080`. Opening `index.html` directly also supports guest mode, but OAuth requires an HTTP(S) URL.

## Guest mode and Supabase

No configuration is required. With blank Supabase constants, all features use localStorage and the **Sign In / Sync** button opens setup instructions.

To enable cloud sync:

1. Create a Supabase project.
2. Run `supabase-schema.sql` in **Supabase Dashboard → SQL Editor**. This creates `user_workouts` and restricts every row to its owner with row-level security.
3. At the top of `app.js`, paste the project URL and **public anon key** into `SUPABASE_URL` and `SUPABASE_ANON_KEY`. Never paste a service-role key into browser code.
4. Enable Email/Password and any desired providers in **Supabase → Authentication → Providers**. The UI supports Google, Microsoft (`azure`), Discord, GitHub, and Apple.
5. Add the app URL (for example `http://localhost:8080/`) to **Authentication → URL Configuration → Redirect URLs**, then reload.

Schedules, logs, working weights, weight history, and non-secret settings are stored as one private JSON document per user. `localStorage` remains the instant cache and offline fallback. Sync uses last-write-wins timestamps. NVIDIA and Gemini API keys are deliberately excluded from cloud payloads and backups; they remain only in the current browser.

## Progression logging

The existing workout log dialog now includes optional actual reps and weight for every planned working set. Double progression only activates after the top of the target rep range is reached on **every working set in two consecutive logged sessions**. Legacy checkmarks and logs with blank set results still count as completed sessions and contribute duration, but cannot trigger a load recommendation or volume.

Volume is `sets × actual reps × load`; timed exercises are excluded. Working-weight and session-weight history can be expanded under each exercise. The lbs/kg toggle converts display values without changing the underlying measurements.

The progression guidance is general sports-science education, not medical advice. Technique, recovery, and individual coaching take precedence over a badge.

## Browser smoke tests

With Python, Playwright, and Chrome or Edge installed:

```powershell
python tests/browser_smoke.py
```

Set `CHROME_PATH` to a browser executable if needed, or install Playwright’s Chromium with `python -m playwright install chromium`. Tests start a temporary local server and cover offline guest mode, plan import, calendar states, progression, volume/duration, unit conversion, persistence, the active-workout capsule, the intro, all OAuth provider calls, and mocked cloud sync/secret exclusion. No real Supabase project or network credentials are needed.
