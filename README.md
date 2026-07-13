# MAWG CAP Encampment 2026 — Registration & Check-In System

A Google Apps Script web app backed by a Google Sheet for managing in-person registration and check-in at the Massachusetts Wing Civil Air Patrol Encampment (July 25, 2026).

## What It Does

| Screen | URL parameter | Purpose |
|---|---|---|
| Landing page | `?page=home` | How-to overview and links to all screens |
| Status Dashboard | `?page=dashboard` | Read-only live cadet:senior ratio + Present/Pending/Away/O-Flight totals by attendee type; 30s auto-refresh |
| Student Check-In | *(default)* | Search by name/CAPID/unit → mark cadet checked in |
| Status Roster | `?page=roster` | Track Present/Away/O-Flight/Departed/Cancelled for all attendees; live cadet:senior ratio |
| Assignments | `?page=assignments` | Set flight, building, and room for each attendee |
| Visitor Check-In | `?page=visitors` | Check walk-in visitors in and out (no CAPID required) |

The spreadsheet also has an **Encampment → Sync RZ Export** menu item to merge `.xlsx` exports from the CAP Registration Zone into the master roster.

## Using the App (Check-In Staff)

No install required — this is just a web page.

1. Ask your event admin for the **web app URL** and confirm you've been given **Edit access to the master Sheet** (added individually via Share, or via the check-in Google Group if your admin used that method) — the app needs this to save your work.
2. Open the URL and sign in with your `mawg.cap.gov` Google account if prompted. The first time you open it, Google will ask you to authorize the script — approve it.
3. Each page shows a **"Signed in as ..."** line near the top — that's the identity that gets recorded on everything you check in, change, or assign. There's no name field to fill in yourself.
4. Bookmark the specific screen you'll be using at your station (see the table above for URLs), or start from `?page=home` and use the nav bar to jump between screens.

For how to keep attendee status current across the week (Away, O-Flight, Departed, Cancelled), see the [Worker Guide](WORKER_GUIDE.md).

## Tech Stack

- **Runtime:** Google Apps Script (V8), bound to a Google Sheet
- **Data store:** Google Sheets (8 tabs — see `SCHEMA.md` for column detail)
- **Local dev:** [clasp](https://github.com/google/clasp) (`npm install -g @google/clasp`)
- **Drive API:** enabled directly in the Apps Script editor (Services → Drive API v3) — required for `.xlsx` conversion during RZ sync

## Repository Layout

```
Code.gs               — doGet() router + onOpen() menu
SyncRZ.gs             — RZ export merge logic
SyncRZDialog.html     — Upload dialog (shown from the Sheet menu)
CheckIn.gs            — Student cadet check-in server functions
CheckInPage.html      — Check-in UI
StatusRoster.gs       — Status roster + ratio server functions
StatusRosterPage.html — Status roster UI
Assignments.gs        — Flight/room assignment server functions
AssignmentsPage.html  — Assignment UI
Visitors.gs           — Visitor check-in/out server functions
VisitorsPage.html     — Visitor UI
Dashboard.gs          — Read-only status dashboard server functions
DashboardPage.html    — Status dashboard UI, routed at ?page=dashboard
LandingPage.html      — Landing page (how-to + links to all screens), routed at ?page=home
appsscript.json       — Apps Script manifest
SCHEMA.md             — Full column-level schema for all 8 sheet tabs
CLAUDE.md             — Architecture decisions and design rationale
```

`.clasp.json` is gitignored — it contains the bound script ID and must be recreated locally (see Local Setup below).

## Local Setup (Developers)

**Prerequisites:** a Google Workspace account with access to Apps Script, Node.js/npm (for clasp), and either edit access to the existing bound Apps Script project or a fresh Google Sheet of your own to bind one to.

If you're not working against the real event Sheet, **set up a throwaway test Sheet instead** — never test locking/concurrency changes against the production event Sheet (see `CLAUDE.md` → Git & Versioning Conventions). To create a fresh test project: make a new Google Sheet, then Extensions → Apps Script to create and bind a new script to it (see `CLAUDE.md` → Initial Project Setup for the full one-time sequence, including enabling the Drive API below).

1. **Clone the repo** and install clasp globally if you haven't:
   ```
   npm install -g @google/clasp
   clasp login
   ```

2. **Create `.clasp.json`** in the repo root (not committed — contains the script ID):
   ```json
   {
     "scriptId": "<your-script-id>",
     "rootDir": ".",
     "fileExtension": "gs"
   }
   ```
   The script ID comes from the Apps Script editor URL: `script.google.com/home/projects/<scriptId>/edit`.

3. **Enable the Drive API** on that Apps Script project (editor → Services → + → Drive API v3). Required for the `.xlsx` → Google Sheets conversion in the RZ sync — without it, syncing an export fails.

4. **Push code:**
   ```
   clasp push
   ```
   Answer `y` if prompted about overwriting the manifest.

5. **Deploy:** In the Apps Script editor → Deploy → Manage deployments → Edit → **New version** → Deploy. Always use New Version — saving and pushing alone does not update a live deployment. Copy the **Web app URL** from that dialog; that's the link you open to use the app (see Using the App above).

6. **First open:** visiting the web app URL (or opening the bound Sheet) will prompt a one-time Google OAuth consent screen — approve it. Most Sheet tabs (`DayOf_CheckIns`, `StatusLog`, `VisitorLog`, `Assignments`, `Sync Log`) are created automatically on first write, so an empty new Sheet is fine to start from. `Registrations` is created by running a sync (Encampment → Sync RZ Export). `RoomGenderConfig` is the one tab nothing creates automatically — add it by hand (columns: `Building`, `Room`, `AllowedGender`, per `SCHEMA.md`) once building layouts are known; it's optional and the app runs fine without it.

## Development Workflow

```
# Edit .gs / .html files locally, then:
clasp push

# After any change you want live:
# Apps Script editor → Deploy → Manage deployments → Edit → New version → Deploy
```

**Do not** use `clasp pull` if you have local changes — it will overwrite them.

## Access Control

- Workers need **Edit access** to the master Sheet (the script runs as the accessing user).
- **Primary method: add each worker individually** via the Sheet's Share dialog. A Google Group is available as an alternate method for adding a large, stable batch of workers at once, with one-action revocation — but individual Share access is the default.
- The `Registrations` and `RoomGenderConfig` tabs should have Protected Ranges so only registrar/admin can edit them directly.

## Key Design Rules (short version)

- **All writes use `LockService.getScriptLock()`** — every write path is idempotent.
- **No manually-typed worker field anywhere** — every write is attributed automatically using `Session.getActiveUser().getEmail()` (the accessing user's Google account, per the execute-as-user deployment mode). Each page shows a read-only "Signed in as" indicator; there's nothing for staff to type or get wrong.
- **`StatusLog` is append-only** — never overwrite a status row; current status = most recent row per CAPID.
- **All room-assignment validations are warn-and-proceed** — gender mismatch, occupancy cap, and cadet/senior room pairing (e.g. a senior parent rooming with their own cadet) can all be overridden by staff. There is no hard-block validation anywhere in this project.
- **Never return a `Date` object through `google.script.run`** — convert to string first or the entire response silently becomes null.
- **Never nest `google.script.run` calls** inside a `.withSuccessHandler` — combine related operations into one server-side function instead.
- **Cross-page nav links must be built from `ScriptApp.getService().getUrl()`**, not a relative href — the visible `.../exec` URL is an outer wrapper frame; content actually renders in a nested cross-origin iframe, so relative links resolve against the wrong document even with `target="_top"`.

Full architecture documentation, concurrency notes, and open decisions are in `CLAUDE.md`.

## Pre-Event Checklist

- [x] `Registrations` populated from real RZ export(s) and spot-checked
- [ ] All check-in workers added individually via Sheet Share (or via Google Group, if used as the alternate method); each worker completes OAuth consent dry-run
- [ ] Protected ranges configured and tested with a non-owner worker account
- [ ] `RoomGenderConfig` populated once building layouts are finalized
- [x] Forms/prerequisites gate — decided: will not be implemented
- [ ] Concurrency test completed at 2–3 simultaneous simulated stations (the expected scope; designed for up to 5–7)
- [ ] Deployed as Web App, New version, tested in Chrome and Safari
- [ ] Test rows cleared from `DayOf_CheckIns`, `StatusLog`, `VisitorLog`, `Assignments`
- [ ] Post-event: remove each worker's individual Share access (or remove all workers from the Google Group, if that method was used)
