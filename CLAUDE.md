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
- **Scale:** ~220 registrants total; peak check-in load is student cadets only, expected in bursts over roughly 2 hours. The system was designed and built for up to **5–7 simultaneous check-in stations**, but the actual expected scope for this event is **2–3 simultaneous stations** — comfortably within that design headroom.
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

Five attendee types total — five separate `SubEvents` values now map to five distinct `AttendeeType` values (`STUDENT_CADET`, `ES_CADET`, `STEM_CADET`, `CADET_CADRE`, `SENIOR_MEMBER`), so each can be totaled separately (they're separate registration events). **Student Cadet, ES Cadet, and STEM Cadet behave identically to each other for check-in eligibility** (`STUDENT_CADET_TYPES` in `SyncRZ.gs` — only these three check in via Workflow #1). **`CADET_CADRE` joins them for every other "cadet" grouping** — O-Flight eligibility, the ratio numerator, and the cadet/senior room-pairing warning all treat all four cadet types identically (`CADET_TYPES` in `SyncRZ.gs`); only `SENIOR_MEMBER` is excluded from those. Update `STUDENT_CADET_TYPES`/`CADET_TYPES`, not scattered per-file checks, if this grouping ever changes.

- `MbrType` (CADET/SENIOR) agrees perfectly with this split and can be used as a sanity check, but **`SubEvents` is authoritative**.
- `StaffMember` (Yes/No) is a **separate flag**, not a type discriminator — some student-cadet rows have `StaffMember = Yes`. Don't use it to classify type.
- **Visitors are never in the RZ export.** They exist only in this tool's own `VisitorLog`, entered live as they arrive on-site. No CAPID.

---

## Workflows (Four Distinct Flows — Do Not Design as One)

### 1. Student Cadet Check-In (high concurrency)
- Covers all three student-cadet subtypes identically — Student Cadet, ES Cadet, and STEM Cadet all check in through this same screen/flow (`STUDENT_CADET_TYPES` in `SyncRZ.gs`); only the recorded `AttendeeType` label differs.
- **Since the three subtypes share one screen, the UI shows which event each cadet is there to attend** — a colored badge (same `t-STUDENT_CADET`/`t-ES_CADET`/`t-STEM_CADET` badge classes used on Status Roster/Assignments) appears both in the search-results row and next to the name in the selected-cadet panel, so a worker can't mistake which sub-event a cadet registered for.
- The only flow with real concurrency pressure: ~250 people over ~2 hours, clustered in bursts. Designed for up to **5–7 simultaneous stations**; **2–3 are actually expected** for this event.
- Search by name/CAPID/unit → display record (including flight/room assignment) → mark checked in. No forms/prerequisites gate — see Resolved Decision below.
- **Must be idempotent**: check for an existing check-in row for that CAPID before writing, regardless of how the request arrived (double-click, retry after timeout, lock-queue replay).
- **Must use `LockService.getScriptLock()`** around the write, with a short critical section and a sane timeout (e.g. `tryLock(10000)`), and a clear "still recording, please wait" UI state rather than a silent hang.
- **Disable the action button while a request is in flight** — this was an explicit known bug in the prior tool and must not recur here.
- **The check-in action also writes the cadet's first `StatusLog` transition (→ `Present`)**, in the same locked, combined server call as the `DayOf_CheckIns` write — one lock acquisition, both effects, same pattern as the old conference tool's combined `recordPaymentAndCheckin` function. `DayOf_CheckIns` remains the permanent record of physical arrival; `StatusLog` becomes the source of truth for current status going forward (see Workflow #2).

### 2. Status Roster — All Attendee Types (mixed concurrency)
- **Applies to student cadets, cadet cadre, AND senior members** — not cadre/senior only. Student cadets can cancel, depart, go away, or go on an orientation flight just like anyone else, and need the same status lifecycle.
- **Six states**, not five: `Present`, `Pending`, `Away`, `Departed`, `Cancelled`, **`O-Flight`** (any cadet type — student subtypes or cadre — temporarily away on an orientation flight; senior members are never O-Flight eligible).
  - Before a student cadet's first check-in, their implicit status is `Pending` — no `StatusLog` row needed for that; absence of any row **is** "Pending," same convention as cadre/senior before their first entry.
  - **`Present` vs. `Away` is about flight accountability, not physical location at the main encampment site.** `Present` means present for duty with their unit — this explicitly includes an ES or STEM flight off-site at a bivouac, trip, or the O-course under their own flight leadership; they remain accounted for and stay `Present`. `Away` means away from encampment entirely, not under their flight's accountability at an encampment activity. Don't conflate "away from the main body" with "Away" status — only the latter is a status change.
- **Append-only `StatusLog`** — every transition is a new log row (timestamp, CAPID, attendee type, old status, new status, who changed it). Never overwrite a status in place. This is what makes the ratio calculation trustworthy and the "excessive Away"/"excessive O-Flight" report possible for free (see Ratio Compliance below).
- Manual transitions only — no automatic expiry or return-trigger for `Away` or `O-Flight`. (A report flagging a stale `Away` or `O-Flight` transition with no return is a query over `StatusLog`, not a new tracking mechanism — see Build Order item 10 for the full scope and decisions.)
- **Concurrency profile is mixed, not uniformly low**:
  - The initial student-cadet `Present` transition rides along with the already-hardened check-in flow (Workflow #1) — no new risk there.
  - Cadre/senior status changes remain low-volume, small-team, as originally scoped.
  - **`O-Flight` transitions for any cadet type throughout the day are a newer, less predictable write pattern** — potentially many cadets (and occasionally cadre) rotating through sorties, not clustered like the arrival rush but not necessarily rare either. Don't assume this stays low-volume by default; account for it in the concurrency test pass.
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
- **`Identifier`**: a free-text reference field sourced from an external CSV (not RZ), typed in manually by staff — purely a display/reference value, not used for matching or validation, and not gated by any of the checks below. **Editable only on the Assignments screen**; surfaced read-only (joined by CAPID) on Check-In and Status Roster so workers can see it without needing Assignments access. Blank is normal, same as `Building`/`Room`.
- **No building/room capacity or availability modeling** — explicitly out of scope (would require modeling full building layout/availability, a considerably larger project). The two exceptions are a per-room headcount cap and a cadet/senior room-pairing check — see below. Beyond those, manual validation by staff is the accepted process.

#### Room/Gender Reference Check (warning-only, not a hard block)
- Building layouts are not simple "whole floor" gender rules — specific floors can be **half-female**, meaning the rule lives at the **individual room level**, not a formula. This is modeled as a small reference table (`RoomGenderConfig`: Building, Room, AllowedGender), populated manually by staff once physical layouts are finalized (expected in the coming weeks — the table starts empty and the check is inert until then).
- When staff enter/edit a room assignment, compare the room's `AllowedGender` (if configured) against the RZ `Gender` field for that CAPID.
- Match or room not yet configured → no warning.
- Mismatch → **neutral, mechanical warning language** ("Room 201 is configured as Female. This record's Gender field shows Male. Confirm assignment?") — never framed as a statement about the person, just a flagged data discrepancy. The mismatch could stem from a room-config error, an assignment mistake, or the RZ `Gender` field itself being wrong or outdated — the tool doesn't need to know which, and the warning shouldn't imply one over the others. Staff can override and proceed; this is a warning, never a block (explicit decision — a system block that doesn't match real-world nuance is worse than a dismissible warning here).
- **Confirmation display requirement**: before any assignment save, show Full Name, CAPID, Unit, and RZ Gender together, prominently, in one glance. This catches both a wrong-person-selected mistake (e.g., sibling mix-ups where names are similar) and a gender/room mismatch — one screen, one glance, two failure modes covered.

#### Room Occupancy Check (warning-only, not a hard block)
- **Maximum 2 people per `Building` + `Room`** (2 bunks per room) — a simple headcount against existing `Assignments` rows for that exact Building+Room combination, not full capacity/availability modeling (that remains out of scope). Count includes anyone assigned to the room regardless of attendee type — a cadet cadre leader placed in a room counts toward that room's 2, same as a student cadet would.
- If assigning a 3rd (or further) person to an already-full room, show a neutral warning ("Room 201 already has 2 people assigned (maximum: 2 bunks per room). Confirm adding another?") — **warning only, never a block**, consistent with the gender check and the customer's explicit preference for manual override over system-enforced rules.
- Runs independently of the other room checks — all can fire on the same save if applicable.

#### Cadet/Senior Room Pairing Check (warning-only, not a hard block)
- **Formerly a hard block with no override; changed to warning-only** because senior member parents legitimately room with their own cadet children at this event — a system-enforced block didn't match that real-world case. This is now the same override philosophy as every other check in this project: staff can see the warning and confirm anyway.
- **Senior members rooming with any cadet type** (Student Cadet, ES Cadet, STEM Cadet, or Cadet Cadre — `CADET_TYPES` in `SyncRZ.gs`) triggers a neutral warning at the point of entry ("Room 201 already contains a cadet, [Name]. Confirm this pairing is intentional (e.g. a parent rooming with their own cadet).") — staff can override and proceed, same as the gender and occupancy checks.
- Runs independently of, alongside, the gender and occupancy checks — all three can fire on the same save if applicable.
- **Room conflict scan** (same UI as before): periodically query `Assignments` for any `Building`+`Room` combination containing both a senior member and a cadet-type occupant, so staff can review all such pairings at once. No longer "catching violations that slipped through a block" — just a convenience for spotting every cadet/senior room together, intentional or not.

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

## Resolved Decision — Forms / Prerequisites Gate: Will Not Be Implemented

The RZ export includes two related-but-not-identical summary flags:
- `MeetsAttendPrereqs` (Yes/No)
- `RequirementsByPassed` (True/False)

These **disagree on ~7 of 220 rows** in the sample data — they were never interchangeable. There are also ~15 granular individual training/qualification columns behind them (`IS100`, `IS700`, `FirstAid`, `AGH`, `MonthlySafety`, etc.) that could have informed a more detailed warning.

**Decision: no forms/prerequisites gate will be built.** Check-in does not warn on, block on, or otherwise surface prerequisite status at all.
- The RZ columns (`MeetsAttendPrereqs`, `RequirementsByPassed`, and the individual training columns) still flow through the sync into `Registrations` as informational data — they're simply never read by any check-in or gating logic.
- **Do not conflate this with medical/CAPF-60 forms** — this export appears to be about CAP training prerequisites, not medical paperwork. Whether medical form status is tracked elsewhere is a separate, still-open question, unaffected by this decision.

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

1. **Student cadet check-in** (highest priority — designed for up to 5–7 concurrent stations, 2–3 actually expected): check for an existing check-in row before writing; wrap the write in `LockService`; disable the button while in flight.
2. **Status change (any attendee type)**: don't write a duplicate log row for the exact same transition submitted twice in immediate succession — but *do* allow legitimate repeated transitions over the course of a day (Present→Away→Present, or Present→O-Flight→Present for a cadet, is normal, not a duplicate).
3. **Visitor check-in/out**: match check-out to the correct open row, don't create orphaned duplicate check-ins for the same visitor.
4. **Room/flight assignment edits**: lower urgency (small trusted group, no time pressure), but the same "check current state before writing" principle still applies. All three room-assignment validations (gender mismatch, room occupancy cap, cadet/senior pairing) are warn-and-proceed — see Workflow #4 below. There is currently no hard-block validation anywhere in this project.

**Also carried forward from the prior tool** (these are Apps Script platform facts, not project-specific, but they bit us before and must not again):
- Convert every `Date` cell to a string before returning through `google.script.run` — a single unconverted Date silently nulls the *entire* response, not just that field.
- Never nest `google.script.run` calls (call inside a `.withSuccessHandler`) — silently kills both callbacks. Use combined server-side functions instead.
- No top-level mutable `let`/`var` for caching — Apps Script re-initializes script context on every call.
- `window.open()` from inside the HtmlService iframe is intercepted on Safari/iOS — use a `data:text/html` URI in an `<a target="_blank">` anchor instead, for anything (like a printable summary) that needs to escape the iframe.
- **Relative hrefs for cross-page navigation silently break, even with `target="_top"`.** The visible `.../exec` URL in the address bar is the *outer* wrapper frame; the actual page content is served from a nested iframe on a different origin (`*.googleusercontent.com`). A relative link resolves against that iframe's document, not the outer `.../exec` URL — `target="_top"` only controls *which frame navigates*, not how the href is resolved. Fix: build every internal nav link from `ScriptApp.getService().getUrl()` (the real deployed URL) rather than a relative `?page=...` href. This requires `doGet()` to return `HtmlService.createTemplateFromFile(file).evaluate()` instead of `createHtmlOutputFromFile(file)`, since only templates process the `<? var appUrl = ScriptApp.getService().getUrl(); ?>` / `<?= appUrl ?>` scriptlets used to inject it. All five routed pages (`LandingPage.html`, `CheckInPage.html`, `StatusRosterPage.html`, `AssignmentsPage.html`, `VisitorsPage.html`) use this pattern.
- Always deploy via **New Version**, not just saving — stale deployments are a recurring failure mode.
- **Don't hold a `getElementById()` reference across a wholesale `innerHTML` replacement of an ancestor.** This project renders lists/panels by replacing a container's entire `innerHTML` on every update (`renderTable()`, `renderResults()`, the Assignments confirmation modal's `validationArea`, etc.) — any element that was inside that container is destroyed, and a stale reference to it becomes `null`. This bit `AssignmentsPage.html`'s `openConfirmModal()`: it referenced `#checkingMsg` (present in the original static HTML) before recreating it, but the *first* successful check had already replaced `validationArea`'s contents and destroyed it — so the *second* attendee's save silently threw on `null.style.display` and aborted before the modal even opened. No error surfaced; it just looked like the button stopped working, and a page refresh "fixed" it by recreating the static markup fresh. Fix and pattern going forward: never reference an element you know gets wiped by an earlier or later `innerHTML` reset in the same flow — read it fresh only in the render function that just (re)created it.
- **Don't read a mutable "currently selected" variable inside a `google.script.run` success/failure callback — capture it into a local before the call, and thread that value through instead.** `google.script.run` calls are async; the global tracking the current UI selection (e.g. `selectedCapid`) can change between when the request is sent and when its callback fires, if the UI lets the user select something else while the write is in flight. This bit `StatusRosterPage.html`'s `confirmChange()`/`onChangeDone()`: the page uses a non-blocking inline panel (table rows stay clickable while a status write is pending), so selecting a member, confirming a status change, then clicking a *different* row before the write completed caused `onChangeDone()` — which read the live `selectedCapid` instead of the CAPID the write was actually for — to apply the result to the newly-selected person's local roster entry and reopen *their* panel with a false success banner. The actual server-side `StatusLog` write itself was always correct (function arguments are evaluated at call time, so the RPC always went to the right CAPID) — the bug was entirely in the client re-deriving "who this response is about" from a global that had moved on. Fix: capture `capid`/other selection state into locals in the function that fires the RPC, pass them through the success/failure handlers as parameters (closures), and only touch selection-specific UI (the open panel, its buttons/banner) if the captured value still matches the live selection — but still apply the underlying data update (roster array, table re-render) unconditionally, since that part reflects a real, correct write regardless of what's currently selected. `AssignmentsPage.html`'s equivalent flow (`confirmSave()`) isn't vulnerable to this despite sharing the same `selectedCapid` pattern, because its confirmation step is a true blocking modal (`#modalOverlay`, `position: fixed; inset: 0`) with no backdrop-click-to-close and a disabled Cancel button while saving — there's no way to reach a different row while a save is in flight. Any *new* selection-plus-panel UI should default to that blocking-modal shape, or explicitly apply this capture-and-thread pattern if it doesn't.

---

## Access Control

- **Execute as: the accessing user** (confirmed choice for this event) — each check-in worker authorizes the script individually the first time they open the URL, and needs **Edit access to the master Sheet** for their writes to succeed.
- **Primary method: add each worker's individual Google account directly via the Sheet's Share dialog.** A Google Group (e.g., `mawg-encampment-checkin@`) remains available as an alternate method when adding a large, stable roster of workers at once is more convenient — revocation via group removal is one action instead of N — but individual sharing is the default so access matches exactly who was actually granted it, worker by worker.
- **Worker attribution is fully automatic** — there is no manually-typed worker name/CAPID field anywhere in the app. Every write function (`checkInCadet`, `changeStatus`, `saveAssignment`, `checkInVisitor`, `checkOutVisitor`) calls the shared `getActiveUserEmail_()` helper in `Code.gs` (`Session.getActiveUser().getEmail()`) and stores that Google account email in the relevant `WorkerName`/`ChangedBy`/`UpdatedBy`/`CheckInWorker`/`CheckOutWorker` column. This depends entirely on the execute-as-user deployment mode above — if that ever changes, this attribution breaks silently (the email would resolve to the script owner, not the actual worker). Each page shows a small read-only "Signed in as" indicator (via the client-callable `getCurrentUserEmail()`) so staff can see what identity is being recorded, but there's nothing for them to type or get wrong.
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
| `DayOf_CheckIns` | Check-in app | **High** (designed for 5–7 stations, 2–3 expected) | Student cadets only |
| `StatusLog` | Status roster screen + check-in flow (combined write) | Mixed — low for cadre/senior and mid-day cadet transitions; rides along with the high-concurrency flow for initial cadet `Present` | Append-only, 6-state, **all attendee types** |
| `VisitorLog` | Visitor screen | Low | No CAPID; name-keyed |
| `Assignments` | Assignment screen | Low | Flight, Building, Room, Identifier — independent fields |
| `RoomGenderConfig` | Manual staff entry | Very low | Reference table; starts empty |
| `Sync Log` | RZ sync | N/A | Carried forward from prior sync tool |
| `Backup_*` | RZ sync (pre-sync snapshot) | N/A | Carried forward, max 10 retained |
| `AssignmentImportLog` | Assignments CSV import | N/A | Append-only, one row per CSV row processed (not per run) — see `ImportAssignments.gs` below |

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
3. ✅ Status roster (all attendee types) — `StatusRoster.gs` + `StatusRosterPage.html`. 6-state, append-only `StatusLog`, live ratio-compliance display, 30-second ratio auto-refresh. Also surfaces `Assignments.Flight` read-only (joined by CAPID, same pattern as `Identifier`), with a filter dropdown built dynamically from distinct flight values present in the roster (Flight is free-text, not a fixed enum, so this can't be a static list like the type tabs). An **Export .xlsx** button (`exportRosterXlsx()` in `StatusRoster.gs`) exports whatever rows are currently filtered/visible — not the whole roster — by writing them into a throwaway temporary Spreadsheet, converting it via Google's own `/export?format=xlsx` endpoint with `ScriptApp.getOAuthToken()`, returning the result as base64, and deleting the temp file; the client downloads it via a `data:` URI `<a download>`, the same iframe-escape pattern used elsewhere in this project (see the `window.open()` gotcha below).
4. ✅ Flight/room assignment screen — `Assignments.gs` + `AssignmentsPage.html`. Independent fields, cadet/senior room-pairing warning (changed from a hard block — see below), gender-mismatch and occupancy warnings, name/CAPID/unit/gender confirmation display, room conflict scan. Also carries an `Identifier` field (free-text, external-CSV-sourced reference value, no validation) — editable here only, joined read-only into `CheckIn.gs`/`CheckInPage.html` and `StatusRoster.gs`/`StatusRosterPage.html` by CAPID.
5. ✅ Visitor check-in/out — `Visitors.gs` + `VisitorsPage.html`. Random V+5-digit ID generated inside lock, idempotent check-out.
6. ✅ Landing page — `LandingPage.html`, routed at `?page=home`. How-to overview + links to all screens. Cross-page `<nav class="page-nav">` bar (current page marked via a `.current` class) was also added to `CheckInPage.html`, `StatusRosterPage.html`, `AssignmentsPage.html`, and `VisitorsPage.html` so staff can jump directly between screens without going back through the landing page. **Nav links are built from `ScriptApp.getService().getUrl()`, not a relative href** — see the platform-gotcha note below; `target="_top"` alone is not sufficient here.
7. ✅ Status dashboard — `Dashboard.gs` + `DashboardPage.html`, routed at `?page=dashboard`. Read-only, no worker login, no writes — safe to leave open on a shared display. Live cadet:senior ratio plus Present/Pending/Away/O-Flight totals broken down by attendee type; 30-second auto-refresh, same cadence as the Status Roster ratio bar. Departed/Cancelled intentionally not tracked here (by request — only the four listed statuses). The O-Flight card lists all four cadet types (Student/ES/STEM Cadet + Cadet Cadre) — Cadet Cadre is explicitly broken out, not folded silently into a total, so a cadre member on an O-Flight is individually visible for accountability. Senior Member is the only type omitted from that card (never O-Flight eligible). Also shows a **visitors-on-site count** next to the ratio bar (open `VisitorLog` rows with no `CheckOutTimestamp`) — displayed as a separate stat, not folded into the ratio, since visitors are excluded from ratio compliance entirely (see Ratio Compliance below). A second warning block, styled and structured like the Excessive Away/O-Flight block, flags any of those on-site visitors checked in longer than `VISITOR_STALE_HOURS` (8 hours, hardcoded) with no checkout yet — name, Visitor ID, check-in worker, and elapsed time. Both the on-site count and the stale list come from a single scan of `VisitorLog` (`scanVisitorLog_()` in `Dashboard.gs`), reusing `tsToString_` (`Visitors.gs`) and `parseLogTimestamp_` (`StatusRoster.gs`) — the same shared helpers the Excessive Away/O-Flight block uses, since `VisitorLog` timestamps are written the same way `StatusLog`'s are.
8. ❌ Forms/prerequisites gate — **will not be implemented** (customer decision). RZ prerequisite fields still sync into `Registrations` as informational data but are never read by check-in.
9. ⬜ Concurrency test pass — the system was designed and built for up to 5–7 simultaneous stations, but only **2–3 simultaneous stations** are actually expected for this event. Simulate at least the expected 2–3 against a realistic dummy roster before trusting this for the real event; testing up to the original 5–7 design target is optional extra headroom, not required to sign off.
10. ✅ "Excessive Away"/"Excessive O-Flight" block — `Dashboard.gs` + `DashboardPage.html`. Flags any CAPID whose current status is `Away` or `O-Flight` and whose most recent `StatusLog` transition is older than the threshold: **O-Flight > 4 hours**, **Away > 14 hours** (`OFLIGHT_EXCESSIVE_HOURS` / `AWAY_EXCESSIVE_HOURS` in `Dashboard.gs`). Thresholds are hardcoded constants, not Sheet-configurable — simplicity was chosen over runtime configurability since changing them is a rare, low-stakes code edit. Lives on the Dashboard (not Status Roster or a standalone page) as a full-width block below the ratio bar, shown only when non-empty, listing name/CAPID/unit/type/status/elapsed-time per person — visible to anyone viewing the shared display, no access restriction, consistent with the earlier decision to keep this visible to all tool users. Refreshes on the same 30-second cadence as the rest of the Dashboard. Elapsed time is computed server-side from `StatusLog`'s raw Timestamp cell via the new `parseLogTimestamp_()` helper in `StatusRoster.gs` (handles both Sheets-auto-converted Date cells and the original formatted string, anchored to the script's timezone via `Utilities.parseDate` — never parsed with a bare `new Date(string)`, which is timezone-ambiguous) — only the computed hours/minutes are returned to the client, never a raw Date (see the Date-object gotcha below).
11. ✅ Bulk Assignments CSV import — `ImportAssignments.gs` + `ImportAssignmentsDialog.html`, menu item **Encampment → Import Assignments CSV…** (`Code.gs` `onOpen()`). Takes a CSV (`CAPID, Flight, Building, Room` required; `Identifier, LastUpdated, SourceTab` optional) and upserts into `Assignments` (`CAPID, Flight, Building, Room, Identifier, LastUpdated, UpdatedBy`) matched by CAPID, header-name column mapping via `Utilities.parseCsv`/`buildColMap_` (no fixed indices, same convention as the RZ sync). `Assignments.LastUpdated`/`UpdatedBy` always reflect the import itself (import time + `getActiveUserEmail_()`), never the CSV's own `LastUpdated`/`SourceTab` values — those two are audit-only and preserved instead in the append-only `AssignmentImportLog` sheet, one row per CSV row (see `SCHEMA.md`), since they can legitimately differ row-to-row across a merged multi-tab CSV. Standard update rule (new CAPID → append, changed `Flight`/`Building`/`Room`/`Identifier` → update, identical → skip); unrecognized CAPIDs are skipped with a warning rather than creating orphan rows. Whole-batch write wrapped in `LockService`, since it can race a concurrent single-row `saveAssignment()` from `AssignmentsPage.html`. No Drive Advanced Service dependency — CSV, unlike RZ's `.xlsx`, parses directly. **Writes by column name, not fixed position** (same fix applied to `saveAssignment()`). **`Identifier` is optional, unlike `Flight`/`Building`/`Room`**: if the CSV has an `Identifier` column, its value (including blank) is written per row just like the other three fields; if the CSV has no `Identifier` column at all, existing values are left untouched — so a Flight/Building/Room-only re-import can't accidentally wipe out Identifiers a staff member entered by hand on `AssignmentsPage.html`. If the CSV carries `Identifier` values but the live `Assignments` sheet doesn't have that column yet, the import warns once and skips writing it rather than silently dropping the data — add the column manually (see Pre-Event Checklist) and re-import.

### Web App URL Routing

`doGet()` in `Code.gs` routes on the `?page=` query parameter:

| URL | Page | File |
|---|---|---|
| `<url>` or `<url>?page=checkin` | Student cadet check-in | `CheckInPage.html` |
| `<url>?page=roster` | Status roster + ratio | `StatusRosterPage.html` |
| `<url>?page=assignments` | Flight/room assignments | `AssignmentsPage.html` |
| `<url>?page=visitors` | Visitor check-in/out | `VisitorsPage.html` |
| `<url>?page=home` | Landing page + how-to | `LandingPage.html` |
| `<url>?page=dashboard` | Read-only status dashboard | `DashboardPage.html` |

---

## Pre-Event Checklist

- [x] `Registrations` populated from real RZ export(s), spot-checked against source
- [ ] All check-in workers added individually via Sheet Share (or via Google Group, if used as the alternate method), dry-run OAuth consent completed by each
- [ ] Protected ranges configured and tested against execute-as-user model with a real (non-owner) worker account
- [ ] `RoomGenderConfig` populated once building layouts are finalized
- [ ] `Assignments` sheet has an `Identifier` header cell added manually if the tab already existed before this column was introduced — `getOrCreateSheet_()` only writes headers when creating a brand-new sheet, and all reads/writes are by header name (`buildColMap_`), so the column can go anywhere in the row as long as the header text is exactly `Identifier`
- [x] Forms/prerequisites gate — decided: will not be implemented (see Resolved Decision above)
- [ ] Concurrency test passed at 2–3 simulated simultaneous stations (the expected scope; designed for up to 5–7)
- [ ] Deployed as Web App, **New version**, tested in Chrome and Safari
- [ ] Test rows cleared from `DayOf_CheckIns`, `StatusLog`, `VisitorLog`, `Assignments` before go-live
- [ ] Post-event: remove each worker's individual Share access (or remove all workers from the Google Group, if that method was used) to revoke access
