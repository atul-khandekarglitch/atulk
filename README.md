# ClassRescue – AI-Powered Smart Timetable Rescheduling System

> **Smart Timetable. Instant Recovery.**  
> Built for **AIgnite 2026** hackathon problem statement.

ClassRescue is a complete, working full-stack timetable rescheduling system for college timetable coordinators. It combines natural-language disruption understanding (via **Gemini API** with a clearly labelled **Demo Mode** fallback) with a **deterministic JavaScript scheduling engine** and an **independent clash-detection validator**.

## Key Features

- **Dashboard**: Live KPIs, today's timetable overview, quick AI reschedule actions, recent disruptions, and recent modifications.
- **Today's Timetable**: Search by class/subject, filter by faculty/room/time, toggle **Updated vs Original**, green highlights for changed entries, and an interactive **Independent Clash Detection Tester (Test 7)**.
- **AI Rescheduling**: Natural-language input → structured JSON → clarification when time/resource is missing → affected class warning cards → ranked replacement proposals with explanations & alternate selector → independent validation → coordinator confirmation.
- **Multiple Disruptions**: Always starts from the latest saved timetable (`data/state.json`), preserves valid prior changes, and flags/repairs invalidated earlier modifications.
- **Student Notifications**: Auto-generated separate notices per affected class with **Copy Notice** and **Regenerate Notice**.
- **Faculty & Classroom Management**: Add/edit availability and room status while blocking edits that would silently invalidate active lectures.
- **Change History**: Full audit log with previous timetable snapshots, replacements, reasons, validation status, and timestamps.

## Quick Start

```bash
# 1. Start the server (zero external npm dependencies required)
npm start

# 2. Open in browser
http://localhost:3000

# 3. Run all 7 required scenario tests
npm test
```

## Enabling Live Gemini API

1. Copy `.env.example` to `.env`:
   ```bash
   cp .env.example .env
   ```
2. Add your key:
   ```env
   GEMINI_API_KEY=your_actual_gemini_api_key
   GEMINI_MODEL=gemini-2.5-flash
   ```
3. Restart `npm start`. The UI badge will switch from **Demo Mode** to **Live Gemini API**.

> **Security**: `GEMINI_API_KEY` is read strictly on the Node.js server (`server.js` / `src/aiParser.js`) and is never sent to or exposed in the browser.

## Deployment

### Option A: Vercel (recommended for full-stack)
- `vercel.json` is pre-configured to route `/api/*` to `server.js` and serve `public/`.
- Set `GEMINI_API_KEY` in **Vercel Project Settings → Environment Variables**.

### Option B: Netlify (frontend) + Render/Railway (backend)
- `netlify.toml` is included.
- Deploy `server.js` to Render/Railway with `GEMINI_API_KEY` in environment variables.
- Uncomment the `/api/*` proxy redirect in `netlify.toml` pointing to your backend URL.

## Required Hackathon Test Scenarios

| Test | Input | Expected Outcome |
|------|-------|------------------|
| 1 | `"Patil sir is on leave after 11."` | Identifies SY-B DSA (11–12), finds valid replacement (e.g. Deshmukh), passes independent validation. |
| 2 | `"Lab 2 PCs are down today."` | Identifies SY-A DBMS Lab (11–12), enforces lab-only rule (rejects Room 303), finds Lab 1 time-shift at 12–1. |
| 3 | `"Room 302 is unavailable from 12 PM."` | Identifies SY-B Maths (12–1), reassigns to Room 303, passes validation. |
| 4 | `"All teachers are unavailable."` | Honestly reports no valid replacement exists; never invents resources. |
| 5 | `"Patil sir is unavailable."` | Asks coordinator for the missing time period instead of guessing. |
| 6 | Second disruption after applying first | Recalculates from updated saved timetable and preserves valid earlier changes. |
| 7 | Manual conflicting assignment | Independent JS validator rejects faculty/room/class/lab clashes and suggests valid alternatives. |
