# MAWG CAP Encampment 2026 — Registration & Check-In System

*This file is read automatically by Claude Code at the start of every session in this repo. Keep it current — update it at the end of any session that changes architecture or decisions, not just code.*

---

## What This Is

A Google Apps Script Web App, backed entirely by a Google Sheet, for:
1. Merging Registration Zone (RZ) `.xlsx` exports into a master roster
2. Checking in student cadets at high-volume, multi-station, in-person registration
3. Tracking presence/status of cadet cadre and senior members for cadet:senior ratio compliance
4. Tracking on-site visitors (check-in/check-out, no RZ record)
5. Managing flight and room/building assignments, editable before and during the event

**No day-of registration and no money changes hands** — this event has neither, which removes an entire class of complexity (and a whole sheet + concurrency surface) present in the prior conference tool this project descends from.

---

## Initial Project Setup (one-time, already done)

These steps were completed when the project was first wired up. Documented here so the sequence is clear if anything needs to be recreated.

1. **Created the master Google Sheet** in the `mawg.cap.gov` Google Workspace domain.
2. **Created the Apps Script project** bound to that Sheet (Extensions → Apps Script), then updated `.clasp.json` with the real `scriptId` from the project URL.
3. **Enabled the Drive API** in the Apps Script editor (Services → Drive API v3). This is required for the xlsx→Google Sheets conversion in `SyncRZ.gs`. It's declared in `appsscript.json` under `enabledAdvancedServices`.
4. **Renamed `SyncRZ.html` → `SyncRZDialog.html`** and updated the reference in `showSyncDialog()` accordingly. Clasp treats filenames without their extension as identifiers, so `SyncRZ.gs` and `SyncRZ.html` collide. **Convention going forward: HTML dialog files always get a `Dialog` suffix** (e.g., `CheckInDialog.html`, `StatusDialog.html`) to avoid this collision with their paired `.gs` file.
5. **Verified the first RZ sync**: uploaded a real sanitized RZ export, confirmed rows landed in the `Registrations` tab with correct `AttendeeType` values and a `Sync Log` entry.

---

## Operator Context

- **Organization:** Massachusetts Wing, Civil Air Patrol
- **Google Workspace domain:** mawg.cap.gov
- **Event:** MAWG Encampment, 25 Jul 2026
- **Registration system:** CAP Registration Zone (NHQ-operated), export type `AttendancePrerequisite`
- **Scale:** ~220 registrants total; peak check-in load is student cadets only, expected in bursts across **5–7 simultaneous check-in stations** over roughly 2 hours
- **Prior project this builds on:** an April 2026 conference check-in tool (see git history / prior repo if applicable) — several hard-won lessons from that build are carried forward below. That tool also had a `SyncEventReport.gs` for RZ→Sheet merging, which this project's sync logic descends from.

---

## Why Google Sheets as the Data Store (and not a database)

Decided deliberately, not by default. At this scale (~220 people, a handful of append-only logs, simple key lookups, no complex joins), a real database (Firestore, Cloud SQL) buys almost nothing and costs a lot:

- It would require a backend service between the DB and the web app (Apps Script can't talk to Cloud SQL directly), which is a multi-week detour, not a config change.
- It throws away the single biggest practical advantage of the Sheets approach: **staff can open the spreadsheet and directly see/filter/manually fix data** during a live event. That's real disaster-recovery insurance for a small, non-professional-engineering team.
- Sheets' real limitations (all-or-nothing sharing, no strict relational integrity) are addressed at this scale by **Protected Ranges** (see Access Control below) and by careful application-level idempotency — not by a bigger database.

**Revisit this decision only if testing surfaces a concrete failure mode Sheets can't handle** (e.g., sustained write throughput far beyond what's been load-tested) — not preemptively.

---

## Attendee Types

Derived **directly and reliably from the RZ `SubEvents` column** — confirmed against a real sanitized export (220 rows, zero ambiguity):

| `SubEvents` value in RZ export | Attendee Type |
|---|---|
| `Basic Student` | Student Cadet |
| `Advanced Encampment - ES Focus` | ES Cadet |
| `Advanced Encampment - STEM Focus` | STEM Cadet |
| `Cadet Cadre Only` | Cadet Cadre |
| `Senior Members Only` | Senior Member |

Five attendee types total — five separate `SubEvents` values now map to five distinct `AttendeeType` values (`STUDENT_CADET`, `ES_CADET`, `STEM_CADET`, `CADET_CADRE`, `SENIOR_MEMBER`), so each can be totaled separately (they're separate registration events). **Student Cadet, ES Cadet, and STEM Cadet behave identically everywhere except the label/total** — same check-in eligibility (Workflow #1), same O-Flight eligibility, and all three count identically as "cadet" for ratio compliance and the cadet/senior room-separation rule (see below). `STUDENT_CADET_TYPES` and `CADET_TYPES` in `SyncRZ.gs` are the shared lists used everywhere this grouping matters — update those lists, not scattered per-file checks, if this ever changes.

- `MbrType` (CADET/SENIOR) agrees perfectly with this split and can be used as a sanity check, but **`SubEvents` is authoritative**.
- `StaffMember` (Yes/No) is a **separate flag**, not a type discriminator — some student-cadet rows have `StaffMember = Yes`. Don't use it to classify type.
- **Visitors are never in the RZ export.** They exist only in this tool's own `VisitorLog`, entered live as they arrive on-site. No CAPID.

---

## Workflows (Four Distinct Flows — Do Not Design as One)

### 1. Student Cadet Check-In (high concurrency)
- Covers all three student-cadet subtypes identically — Student Cadet, ES Cadet, and STEM Cadet all check in through this same screen/flow (`STUDENT_CADET_TYPES` in `SyncRZ.gs`); only the recorded `AttendeeType` label differs.
- The only flow with real concurrency pressure: **5–7 simultaneous stations**, ~250 people over ~2 hours, clustered in bursts.
- Search by name/CAPID/unit → display record (including flight/room assignment, and forms/prereq status once that logic is decided — see Open Decision below) → mark checked in.
- **Must be idempotent**: check for an existing check-in row for that CAPID before writing, regardless of how the request arrived (double-click, retry after timeout, lock-queue replay).
- **Must use `LockService.getScriptLock()`** around the write, with a short critical section and a sane timeout (e.g. `tryLock(10000)`), and a clear "still recording, please wait" UI state rather than a silent hang.
- **Disable the action button while a request is in flight** — this was an explicit known bug in the prior tool and must not recur here.
- **The check-in action also writes the cadet's first `StatusLog` transition (→ `Present`)**, in the same locked, combined server call as the `DayOf_CheckIns` write — one lock acquisition, both effects, same pattern as the old conference tool's combined `recordPaymentAndCheckin` function. `DayOf_CheckIns` remains the permanent record of physical arrival; `StatusLog` becomes the source of truth for current status going forward (see Workflow #2).

### 2. Status Roster — All Attendee Types (mixed concurrency)
- **Applies to student cadets, cadet cadre, AND senior members** — not cadre/senior only. Student cadets can cancel, depart, go away, or go on an orientation flight just like anyone else, and need the same status lifecycle.
- **Six states**, not five: `Present`, `Pending`, `Away`, `Departed`, `Cancelled`, **`O-Flight`** (student cadets temporarily away on an orientation flight).
  - Before a student cadet's first check-in, their implicit status is `Pending` — no `StatusLog` row needed for that; absence of any row **is** "Pending," same convention as cadre/senior before their first entry.
- **Append-only `StatusLog`** — every transition is a new log row (timestamp, CAPID, attendee type, old status, new status, who changed it). Never overwrite a status in place. This is what makes the ratio calculation trustworthy and the "excessive Away" report possible for free (see Ratio Compliance below).
- Manual transitions only — no automatic expiry or return-trigger for `Away` or `O-Flight`. (A report flagging `Away` > 12 hours with no return is a query over `StatusLog`, not a new tracking mechanism — build it whenever convenient.)
- **Concurrency profile is mixed, not uniformly low**:
  - The initial student-cadet `Present` transition rides along with the already-hardened check-in flow (Workflow #1) — no new risk there.
  - Cadre/senior status changes remain low-volume, small-team, as originally scoped.
  - **`O-Flight` transitions for student cadets throughout the day are a newer, less predictable write pattern** — potentially many cadets rotating through sorties, not clustered like the arrival rush but not necessarily rare either. Don't assume this stays low-volume by default; account for it in the concurrency test pass.
  - Same idempotency principle applies throughout regardless of volume: don't double-write the same transition submitted twice in immediate succession.

### 3. Visitor Check-In / Check-Out (simple)
- No RZ record, no CAPID. Instead, a generated **Visitor ID**: `V` + 5 digits (e.g. `V04213`) — 6 characters total, letter-prefixed specifically so it can never collide with a real numeric CAPID.
  - Generated randomly (not sequentially) within the 5-digit range, checked against existing `VisitorLog` entries before assigning, regenerated on the rare clash.
- Fields: Visitor ID, name, check-in timestamp + worker, check-out timestamp + worker. Nothing more — confirmed sufficient by the customer.
- Idempotency here means matching a check-out action to the correct **open** (not-yet-checked-out) row for that Visitor ID.

### 4. Flight & Room/Building Assignment (low concurrency, edited before and during event)
- **Flight**: an organizational grouping. Applies to student cadets. Cadet cadre and senior members can also be tagged as leader/support for a given flight.
- **Room**: `Building` + `Room number` only — **no bunk-level assignment** through this tool.
  - Applies to student cadets, cadet cadre, and **some but not all** senior members. Absence of a room value is a normal, expected state for many seniors — **never treat a blank room as an error**, just as "not applicable/not on-site overnight."
  - Editable both pre-event and day-of (absences, personality conflicts, medical issues are named real reasons for day-of changes) by cadet cadre and senior staff — a small, trusted group, not the general check-in worker pool.
- `Flight`, `Building`, and `Room` are **independent fields** — no formula or inference connects them to each other or to attendee type. They're set by staff, full stop.
- **No building/room capacity or availability modeling** — explicitly out of scope (would require modeling full building layout/availability, a considerably larger project). The two exceptions are a per-room headcount cap and an absolute cadet/senior separation rule — see below. Beyond those, manual validation by staff is the accepted process.

#### Room/Gender Reference Check (warning-only, not a hard block)
- Building layouts are not simple "whole floor" gender rules — specific floors can be **half-female**, meaning the rule lives at the **individual room level**, not a formula. This is modeled as a small reference table (`RoomGenderConfig`: Building, Room, AllowedGender), populated manually by staff once physical layouts are finalized (expected in the coming weeks — the table starts empty and the check is inert until then).
- When staff enter/edit a room assignment, compare the room's `AllowedGender` (if configured) against the RZ `Gender` field for that CAPID.
- Match or room not yet configured → no warning.
- Mismatch → **neutral, mechanical warning language** ("Room 201 is configured as Female. This record's Gender field shows Male. Confirm assignment?") — never framed as a statement about the person, just a flagged data discrepancy. The mismatch could stem from a room-config error, an assignment mistake, or the RZ `Gender` field itself being wrong or outdated — the tool doesn't need to know which, and the warning shouldn't imply one over the others. Staff can override and proceed; this is a warning, never a block (explicit decision — a system block that doesn't match real-world nuance is worse than a dismissible warning here).
- **Confirmation display requirement**: before any assignment save, show Full Name, CAPID, Unit, and RZ Gender together, prominently, in one glance. This catches both a wrong-person-selected mistake (e.g., sibling mix-ups where names are similar) and a gender/room mismatch — one screen, one glance, two failure modes covered.

#### Room Occupancy Check (warning-only, not a hard block)
- **Maximum 4 people per `Building` + `Room`** — a simple headcount against existing `Assignments` rows for that exact Building+Room combination, not full capacity/availability modeling (that remains out of scope). Count includes anyone assigned to the room regardless of attendee type — a cadet cadre leader placed in a room counts toward that room's 4, same as a student cadet would.
- If assigning a 5th (or further) person to an already-full room, show a neutral warning ("Room 201 currently has 4 people assigned. Confirm adding another?") — **warning only, never a block**, consistent with the gender check and the customer's explicit preference for manual override over system-enforced rules.
- Runs independently of the other room checks — all can fire on the same save if applicable.

#### Cadet/Senior Room Separation — HARD BLOCK, NO OVERRIDE (the one exception to "warning, never a block")
- **Senior members must never be assigned to the same room as any cadet type** (Student Cadet, ES Cadet, STEM Cadet, or Cadet Cadre — `CADET_TYPES` in `SyncRZ.gs`). "Cadet" here means any cadet member of the CAP organization — CAP cadet protection policy applies to all cadets regardless of age or student/cadre status, so all four cadet subtypes are treated identically for this rule. This is a cadet-protection rule, not a scheduling preference, and is the **only validation in this project that has no override path** — every other check in this system is intentionally warn-and-proceed.
- **Enforced at the point of entry**: if staff attempt to save a room assignment that would place a senior member in a room already occupied by a cadet (of either type), or a cadet into a room already occupied by a senior, **the save must fail outright**. The error message should state the conflict plainly and instruct staff to resolve it via reassignment — there is no confirmation button that lets it through.
- **Also needs a backup scan/report** (same pattern as the "excessive Away" report): periodically query `Assignments` for any `Building`+`Room` combination containing both a senior member and a cadet-type occupant, to catch data that predates this rule or slipped in through a bug. This is a detection report, not a live enforcement mechanism — the point-of-entry block is the actual enforcement.
- This check is independent of, and takes precedence over, the gender and occupancy checks above — if a save would violate this rule, it is rejected regardless of what the other (warning-only) checks would have said.

---

## Ratio Compliance (Live Calculation — Never Cached)

**Minimum ratio: 12 cadets : 1 senior member.**

- **"Cadet" = all cadet members of the CAP organization, regardless of student/cadre designation** — `STUDENT_CADET`, `ES_CADET`, `STEM_CADET`, and `CADET_CADRE` are all counted identically in the numerator (`CADET_TYPES` in `SyncRZ.gs`). Cadet cadre are not supervisory adults for this purpose. The three student subtypes are totaled separately elsewhere in the UI (they're separate registration events), but for ratio purposes they're one undifferentiated "cadet" bucket.
- **Numerator** = count of cadets (student subtypes + cadre) whose **current status = `Present`** in `StatusLog`.
- **Denominator** = count of senior members whose **current status = `Present`** in `StatusLog`.
- **Only `Present` counts on either side** — `Pending`, `Away`, `O-Flight`, `Departed`, and `Cancelled` are all excluded from both numerator and denominator. A cadet on an orientation flight (`O-Flight`) does not count toward the numerator while flying, same treatment as `Away`.
- **Visitors are excluded entirely.**
- "Current status" = the most recent `StatusLog` row for that CAPID — **`StatusLog` is the single source of truth for everyone's current status**, student cadets included, not just cadre/senior. `DayOf_CheckIns` is only the physical-arrival record; it does not independently drive this calculation once a cadet has a `StatusLog` entry.
- This is a **computed view**, always derived live from `Registrations` (for type) + latest status per person from `StatusLog` — **never a stored/cached value**, so it can't go stale.
- Display as a clear pass/fail indicator (e.g., "11.2 : 1 — OK" in green vs. "14.8 : 1 — NEEDS SENIORS" in red), not raw counts staff have to do math on during a live event.

---

## ⚠️ Open Decision — Forms / Prerequisites Gate (NOT YET RESOLVED)

The RZ export includes two related-but-not-identical summary flags:
- `MeetsAttendPrereqs` (Yes/No)
- `RequirementsByPassed` (True/False)

These **disagree on ~7 of 220 rows** in the sample data — they are not interchangeable, and neither should be assumed authoritative without a decision. There are also ~15 granular individual training/qualification columns behind them (`IS100`, `IS700`, `FirstAid`, `AGH`, `MonthlySafety`, etc.) that could inform a more detailed warning if wanted.

**Status: customer is deciding after consulting another person.** Until resolved:
- The `Registrations` schema reserves space for whichever field(s) end up mattering (see `SCHEMA.md`).
- The check-in UI reserves a warning slot (e.g., "⚠ Prerequisites incomplete — see registrar") but the actual trigger condition is **not implemented** — do not guess at this logic; wait for the decision.
- **Do not conflate this with medical/CAPF-60 forms** — this export appears to be about CAP training prerequisites, not medical paperwork. Whether medical form status is tracked elsewhere and needs its own separate gate is still an open question too.

---

## Multi-Source RZ Merge Design

The customer anticipated multiple separate RZ export files (e.g., one per sub-event or role) needing to merge into one master roster. The actual sample provided turned out to already be a single unified export (all types via one `SubEvents` column) — but **the sync logic should still be built to tolerate multiple files merging over time**, since this was an explicit original requirement and future events or re-exports may not stay unified:

- Match rows across files/syncs by `RegistrantsCAPID` (confirmed clean: zero duplicates, zero blanks in the sample).
- Map columns **by header name**, not fixed index (the existing `SyncEventReport.gs` already does this correctly — carry the pattern forward; do *not* regress to fixed 0-based indices like the older conference tool's `Code.gs` did).
- **`Unit` is the one field that isn't a straight header-name copy**: RZ exports `Region`, `Wing`, and `Unit` as three separate columns (e.g. `NER`, `MA`, `002`). `SyncRZ.gs` concatenates them at sync time into `Region-Wing-Unit` (e.g. `NER-MA-002`) for `Registrations.Unit`, zero-padding the unit number defensively in case the xlsx→Sheets conversion drops leading zeros. See `SCHEMA.md` for the exact rule.
- Tag every row with `SourceFile` and `LastSyncedDate` for auditability — if a CAPID's `SubEvents` value changes between two sync runs (implying a type change), log a warning rather than silently overwriting.
- Standard update rule: new CAPID → append; existing CAPID with changed data → update in place; identical data → skip. (Same behavior as the prior sync tool — no change needed to that core logic.)

---

## Concurrency & Idempotency — Core Design Principle

**Idempotency** = performing an operation more than once has the same effect as performing it once. This matters everywhere a network retry, a double-click, or a lock-queue wait could cause the same logical action to reach the server twice.

Applied consistently across all four write-paths in this project:

1. **Student cadet check-in** (highest priority — 5–7 concurrent stations): check for an existing check-in row before writing; wrap the write in `LockService`; disable the button while in flight.
2. **Status change (any attendee type)**: don't write a duplicate log row for the exact same transition submitted twice in immediate succession — but *do* allow legitimate repeated transitions over the course of a day (Present→Away→Present, or Present→O-Flight→Present for a student cadet, is normal, not a duplicate).
3. **Visitor check-in/out**: match check-out to the correct open row, don't create orphaned duplicate check-ins for the same visitor.
4. **Room/flight assignment edits**: lower urgency (small trusted group, no time pressure), but the same "check current state before writing" principle still applies. Note: this is also the **only** write path in the system with a genuine hard-block validation (the cadet/senior room separation rule) rather than a warn-and-proceed check — see Workflow #4 below for details. Every other validation in this project (gender mismatch, room occupancy cap) is deliberately overridable; this one is not, and that distinction should be preserved in code, not flattened into "just another warning."

**Also carried forward from the prior tool** (these are Apps Script platform facts, not project-specific, but they bit us before and must not again):
- Convert every `Date` cell to a string before returning through `google.script.run` — a single unconverted Date silently nulls the *entire* response, not just that field.
- Never nest `google.script.run` calls (call inside a `.withSuccessHandler`) — silently kills both callbacks. Use combined server-side functions instead.
- No top-level mutable `let`/`var` for caching — Apps Script re-initializes script context on every call.
- `window.open()` from inside the HtmlService iframe is intercepted on Safari/iOS — use a `data:text/html` URI in an `<a target="_blank">` anchor instead, for anything (like a printable summary) that needs to escape the iframe.
- **Relative hrefs for cross-page navigation silently break, even with `target="_top"`.** The visible `.../exec` URL in the address bar is the *outer* wrapper frame; the actual page content is served from a nested iframe on a different origin (`*.googleusercontent.com`). A relative link resolves against that iframe's document, not the outer `.../exec` URL — `target="_top"` only controls *which frame navigates*, not how the href is resolved. Fix: build every internal nav link from `ScriptApp.getService().getUrl()` (the real deployed URL) rather than a relative `?page=...` href. This requires `doGet()` to return `HtmlService.createTemplateFromFile(file).evaluate()` instead of `createHtmlOutputFromFile(file)`, since only templates process the `<? var appUrl = ScriptApp.getService().getUrl(); ?>` / `<?= appUrl ?>` scriptlets used to inject it. All five routed pages (`LandingPage.html`, `CheckInPage.html`, `StatusRosterPage.html`, `AssignmentsPage.html`, `VisitorsPage.html`) use this pattern.
- Always deploy via **New Version**, not just saving — stale deployments are a recurring failure mode.

---

## Access Control

- **Execute as: the accessing user** (confirmed choice for this event) — each check-in worker authorizes the script individually the first time they open the URL, and needs **Edit access to the master Sheet** for their writes to succeed.
- **Share via a Google Group** (e.g., `mawg-encampment-checkin@` or similar), not individual emails — revocation after the event is then one action (remove from group), not N.
- **Protected Ranges** to prevent accidental manual fat-fingering, layered on top of Sheet-wide Edit access:
  - `Registrations` (the RZ-synced master roster) — protected so only registrar/admin can edit directly; workers only ever read it via the app.
  - `RoomGenderConfig` — protected to whoever is populating it (small staff subset).
  - Write-target logs (`DayOf_CheckIns`, `StatusLog`, `VisitorLog`, `Assignments`) — left writable by the full checkin-worker group, since the app's execute-as-user writes depend on it. **Do not over-restrict these** or the app itself will fail for ordinary workers.
  - **Test the protected-range + execute-as-user interaction explicitly before event day** — a script running as a restricted user can silently fail on a protected range even though it works fine for you in testing. This is a known interaction risk, not a hypothetical.

---

## Data Model Summary

See `SCHEMA.md` for full column-level detail. Sheets/tabs in the merged project:

| Tab | Written by | Concurrency | Notes |
|---|---|---|---|
| `Registrations` | RZ sync only | Low (batch sync) | Source of truth for roster + type + assignments read context |
| `DayOf_CheckIns` | Check-in app | **High** (5–7 stations) | Student cadets only |
| `StatusLog` | Status roster screen + check-in flow (combined write) | Mixed — low for cadre/senior and mid-day cadet transitions; rides along with the high-concurrency flow for initial cadet `Present` | Append-only, 6-state, **all attendee types** |
| `VisitorLog` | Visitor screen | Low | No CAPID; name-keyed |
| `Assignments` | Assignment screen | Low | Flight, Building, Room — independent fields |
| `RoomGenderConfig` | Manual staff entry | Very low | Reference table; starts empty |
| `Sync Log` | RZ sync | N/A | Carried forward from prior sync tool |
| `Backup_*` | RZ sync (pre-sync snapshot) | N/A | Carried forward, max 10 retained |

No `DayOf_Payments` or `DayOf_WalkIns` in this project — confirmed out of scope (no money, no day-of registration).

---

## Git & Versioning Conventions (Novice-Friendly, Sized for This Project)

- **Branching:** `main` only, plus short-lived feature branches (`feature/lock-service`, `fix/duplicate-checkins`). Merge to `main` when working, delete the branch after.
- **Commit messages:** small, single-purpose, prefixed — `fix:`, `feat:`, `docs:`, `chore:`. E.g. `fix: wrap appendRow in LockService to prevent duplicate check-ins`.
- **Tag every deploy:** `git tag v1.0-encampment2026 && git push --tags` immediately after every `clasp deploy`. "What was live on event day" should be `git show <tag>`, never a guess.
- **Comment the *why*, not the *what*** — the existing Date-object gotcha comment in the old `Code.gs` is the right model; keep that style.
- **`.gitignore`:** exclude `.clasp.json` if it contains a script ID you don't want public.
- **Test deployments:** maintain a separate throwaway test Spreadsheet + test deployment URL. Never test locking/concurrency changes against the real event Sheet.

---

## Build Order

1. ✅ RZ sync — `SyncRZ.gs` + `SyncRZDialog.html`. Multi-source-tolerant, header-name mapping. First sync verified against real export.
2. ✅ Student cadet check-in — `CheckIn.gs` + `CheckInPage.html`. `LockService` + idempotency + disabled-button-in-flight. Combined write to `DayOf_CheckIns` and `StatusLog` in one locked call.
3. ✅ Status roster (all attendee types) — `StatusRoster.gs` + `StatusRosterPage.html`. 6-state, append-only `StatusLog`, live ratio-compliance display, 30-second ratio auto-refresh.
4. ✅ Flight/room assignment screen — `Assignments.gs` + `AssignmentsPage.html`. Independent fields, cadet/senior hard block (re-validated inside lock), gender-mismatch and occupancy warnings, name/CAPID/unit/gender confirmation display, room conflict scan.
5. ✅ Visitor check-in/out — `Visitors.gs` + `VisitorsPage.html`. Random V+5-digit ID generated inside lock, idempotent check-out.
6. ✅ Landing page — `LandingPage.html`, routed at `?page=home`. How-to overview + links to all screens. Cross-page `<nav class="page-nav">` bar (current page marked via a `.current` class) was also added to `CheckInPage.html`, `StatusRosterPage.html`, `AssignmentsPage.html`, and `VisitorsPage.html` so staff can jump directly between screens without going back through the landing page. **Nav links are built from `ScriptApp.getService().getUrl()`, not a relative href** — see the platform-gotcha note below; `target="_top"` alone is not sufficient here.
7. ⏸️ Forms/prerequisites gate — **blocked on customer decision**, implement once resolved.
8. ⬜ Concurrency test pass — simulate 5–7 simultaneous stations against a realistic dummy roster before trusting this for the real event.

### Web App URL Routing

`doGet()` in `Code.gs` routes on the `?page=` query parameter:

| URL | Page | File |
|---|---|---|
| `<url>` or `<url>?page=checkin` | Student cadet check-in | `CheckInPage.html` |
| `<url>?page=roster` | Status roster + ratio | `StatusRosterPage.html` |
| `<url>?page=assignments` | Flight/room assignments | `AssignmentsPage.html` |
| `<url>?page=visitors` | Visitor check-in/out | `VisitorsPage.html` |
| `<url>?page=home` | Landing page + how-to | `LandingPage.html` |

---

## Pre-Event Checklist

- [x] `Registrations` populated from real RZ export(s), spot-checked against source
- [ ] Google Group created, all check-in workers added, dry-run OAuth consent completed by each
- [ ] Protected ranges configured and tested against execute-as-user model with a real (non-owner) worker account
- [ ] `RoomGenderConfig` populated once building layouts are finalized
- [ ] Forms/prerequisites gate logic implemented per resolved decision
- [ ] Concurrency test passed at 5–7 simulated simultaneous stations
- [ ] Deployed as Web App, **New version**, tested in Chrome and Safari
- [ ] Test rows cleared from `DayOf_CheckIns`, `StatusLog`, `VisitorLog`, `Assignments` before go-live
- [ ] Post-event: remove all workers from the Google Group to revoke access
