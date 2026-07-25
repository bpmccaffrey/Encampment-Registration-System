# Data Model — MAWG CAP Encampment 2026 Check-In System

Companion to `CLAUDE.md`. This is the column-level reference for every tab in the master Google Sheet. Update this file whenever a column is added, renamed, or repurposed — it should always match the live spreadsheet.

---

## `Registrations` (synced from RZ, read-only to check-in app)

Populated entirely by the RZ sync process. The check-in app, status roster, and assignment screens all **read** from this tab but never write to it directly.

Key: `RegistrantsCAPID` (confirmed unique, non-blank across the full sample export).

### Fields sourced directly from RZ export (mapped by header name, not fixed index)

| Field | RZ Column | Notes |
|---|---|---|
| CAPID | `RegistrantsCAPID` | Primary key |
| Rank | `Rank` | |
| NameLast / NameFirst / NameMiddle | `NameLast` / `NameFirst` / `NameMiddle` | |
| Unit | `Region` + `Wing` + `Unit` (concatenated) | **Computed at sync time**, not a direct copy — RZ exports these as three separate columns (e.g. `Region=NER`, `Wing=MA`, `Unit=002`); joined with dashes into `NER-MA-002`. The numeric `Unit` part is zero-padded to 3 digits defensively (Sheets conversion can drop leading zeros if the cell reads as numeric). |
| Gender | `Gender` | Authoritative source for the room/gender mismatch check |
| MbrType | `MbrType` | CADET / SENIOR — sanity-check only, not authoritative for type |
| SubEvents | `SubEvents` | **Authoritative source for Attendee Type** (see below) |
| StaffMember | `StaffMember` | Informational only — NOT used for type classification |
| RegistrationStatus | `RegistrationStatus` | |
| Email / CellPhonePrimary / HomePhonePrimary | as named | |
| EmergencyContactName / EmergencyContactNumber | as named | |
| MeetsAttendPrereqs | `MeetsAttendPrereqs` | Informational only — no gate implemented, see CLAUDE.md Resolved Decision |
| RequirementsByPassed | `RequirementsByPassed` | Informational only — no gate implemented |
| (Individual training columns) | `IS100`, `IS700`, `FirstAid`, `AGH`, `MonthlySafety`, `ICUTDate`, `WingRunner`, `ORMB`, `ORMI`, `CPPTExpiration`, `IntroCAP`, `Date116`, `Date117_1/2/3` | Carry through as-is, informational only — never read by check-in or any gating logic |

### Fields added by this project (not from RZ)

| Field | Purpose |
|---|---|
| `AttendeeType` | Computed at sync time from `SubEvents` (see mapping table below) — stored so the rest of the app doesn't need to re-derive it from `SubEvents` on every read |
| `SourceFile` | Name of the RZ export file this row was last written from — for merge auditability |
| `LastSyncedDate` | Timestamp of last sync that touched this row |

### Attendee Type Mapping (computed from `SubEvents` at sync time)

| `SubEvents` value | `AttendeeType` |
|---|---|
| `Basic Student` | `STUDENT_CADET` |
| `Advanced Encampment - ES Focus` | `ES_CADET` |
| `Advanced Encampment - STEM Focus` | `STEM_CADET` |
| `Cadet Cadre Only` | `CADET_CADRE` |
| `Senior Members Only` | `SENIOR_MEMBER` |
| *(anything else / unrecognized)* | Flag for manual review — do not guess |

Five distinct `AttendeeType` values total. `STUDENT_CADET`, `ES_CADET`, and `STEM_CADET` are separate registration events and are totaled separately throughout the UI, but behave identically to each other for check-in eligibility (`STUDENT_CADET_TYPES` in `SyncRZ.gs` — only these three check in via Workflow #1). For ratio numerator, O-Flight eligibility, and the cadet/senior room-pairing warning, `CADET_CADRE` is grouped in too — see `CADET_TYPES` in `SyncRZ.gs`, the single shared definition of "any cadet type" for those rules.

Note: `Visitor` is **not** a possible value here — visitors never appear in `Registrations` at all; they exist solely in `VisitorLog`.

---

## `DayOf_CheckIns` (student cadets only — high concurrency)

Append-only. One row per check-in event. **This is the physical-arrival record only** — it does not by itself drive current status or the ratio calculation once a cadet has a `StatusLog` entry (see below).

| Column | Type | Notes |
|---|---|---|
| Timestamp | string (formatted, never a raw Date object) | |
| CAPID | string | Must match `Registrations.CAPID` |
| Name | string | Denormalized for readability in the sheet |
| Unit | string | Denormalized |
| WorkerName | string | Google account email of whoever performed the check-in — captured automatically server-side via `Session.getActiveUser().getEmail()`, not typed by the worker |
| Notes | string | Optional |

**Idempotency rule:** before appending, check whether a row for this CAPID already exists. If it does, return the existing row's info rather than writing a duplicate — regardless of whether the duplicate request came from a double-click, a lock-timeout retry, or a stale client resubmitting.

**Combined write with `StatusLog`:** the check-in action writes both this row and the cadet's first `StatusLog` transition (→ `Present`) in one locked server call — same combined-function pattern used elsewhere in this project to avoid nested `google.script.run` calls. One lock acquisition, both effects.

---

## `StatusLog` (all attendee types — student cadets, cadet cadre, senior members — append-only, mixed concurrency)

Append-only. **Never overwrite a status in place** — every transition is a new row. This is what makes both the live ratio calculation and the "excessive Away"/"excessive O-Flight" report trustworthy. **This is the single source of truth for current status for every attendee type**, including student cadets — `DayOf_CheckIns` records arrival only, it does not independently determine current status.

| Column | Type | Notes |
|---|---|---|
| Timestamp | string | |
| CAPID | string | |
| AttendeeType | string | `STUDENT_CADET` / `ES_CADET` / `STEM_CADET` / `CADET_CADRE` / `SENIOR_MEMBER` |
| OldStatus | string | One of the six states, or blank if first entry |
| NewStatus | string | `Present` / `Pending` / `Away` / `Departed` / `Cancelled` / `O-Flight` |
| ChangedBy | string | Google account email of whoever made the change — captured automatically server-side via `Session.getActiveUser().getEmail()`, not typed by staff |

- **`O-Flight`** applies to any cadet type — `STUDENT_CADET` / `ES_CADET` / `STEM_CADET` / `CADET_CADRE` — temporarily away on an orientation flight. Senior members are never O-Flight eligible. Excluded from the ratio numerator while active, same treatment as `Away`.
- **`Present` vs. `Away` distinguishes flight accountability, not location relative to the main encampment site.** `Present` = present for duty with their unit, including an ES or STEM flight off-site at a bivouac, trip, or the O-course under their own flight leadership — still accounted for, still `Present`. `Away` = away from encampment, not under a flight's accountability at an encampment activity.
- Before a student cadet's first check-in, their implicit status is `Pending` — no row is needed for that; absence of any `StatusLog` row for a CAPID **is** "Pending."

**Current status for any CAPID** = the `NewStatus` of their most recent row in this log. Never cache this elsewhere — always compute live.

**Idempotency rule:** don't write a duplicate row for the exact same transition submitted twice in immediate succession (e.g., a double-tap of "mark Present"). Legitimate repeated transitions across the day (Present → Away → Present, or Present → O-Flight → Present) are normal and each gets its own row.

**Concurrency note:** volume here is mixed, not uniformly low. The initial student-cadet `Present` transition rides along with the already-hardened, high-concurrency check-in write (Workflow #1 in `CLAUDE.md`). Senior transitions remain low-volume as originally scoped. `O-Flight` transitions for any cadet type (student subtypes and cadre) throughout the day are a newer, less predictable pattern — don't assume low volume by default; verify during the concurrency test pass.

**"Excessive Away"/"Excessive O-Flight" block** (implemented — see `CLAUDE.md` → Build Order item 10): on the Dashboard (`Dashboard.gs` + `DashboardPage.html`), for each CAPID currently `Away` or `O-Flight`, compare their most recent `StatusLog` transition against a hardcoded threshold — **O-Flight > 4 hours**, **Away > 14 hours**. No subsequent return transition within that window flags them. Pure query over this log, computed live on every Dashboard load/refresh — no new tracking mechanism, no cached state.

---

## `VisitorLog` (no CAPID — keyed by generated Visitor ID)

| Column | Type | Notes |
|---|---|---|
| VisitorID | string | Generated at check-in: `V` + 5 digits, e.g. `V04213`. See format rules below. |
| Name | string | As given at the table |
| CheckInTimestamp | string | |
| CheckInWorker | string | Google account email, captured automatically via `Session.getActiveUser().getEmail()` — not typed |
| CheckOutTimestamp | string | Blank until checked out |
| CheckOutWorker | string | Blank until checked out; same auto-captured email as `CheckInWorker` |

### Visitor ID format

- Format: `V` followed by exactly 5 digits (e.g. `V00001`–`V99999`) — always 6 characters total.
- Deliberately distinct from real CAPIDs, which are numeric-only with no letter prefix, to eliminate any possibility of collision with a real CAPID regardless of the numeric value chosen.
- Generate randomly within the 5-digit range (not sequentially) — sequential IDs risk collision with a prior event's numbering if visitor data is ever merged or compared across events; random assignment avoids that entirely.
- Generation must check the existing `VisitorLog` for the ID before assigning it (however unlikely a collision is) and regenerate on the rare clash — this is the same idempotency-of-writes discipline applied elsewhere in this project, just applied to ID generation instead of a write.
- Displayed to the visitor or kept only in the log — no requirement one way or the other; worker-facing screen should show it alongside the name for reference during check-out.

**Idempotency rule:** check-out must match against the correct **open** (no `CheckOutTimestamp` yet) row for that `VisitorID` — don't create a new row for a check-out action, and don't allow a duplicate open check-in for someone already checked in under an existing open `VisitorID`.

Confirmed scope: **no** escort, organization, or purpose fields — name + in/out timestamp + worker is sufficient.

**Stale-visitor warning** (implemented — see `CLAUDE.md` Build Order item 7): on the Dashboard, any open (not-yet-checked-out) row whose `CheckInTimestamp` is more than `VISITOR_STALE_HOURS` (8 hours, hardcoded) in the past is flagged by name, Visitor ID, check-in worker, and elapsed time — same warning-block pattern as the Excessive Away/O-Flight block, computed live on every load/refresh, no cached state.

---

## `Assignments` (Flight + Room/Building — independent fields, low concurrency)

One row per CAPID who has any assignment. Editable pre-event and day-of by cadet cadre/senior staff only.

| Column | Type | Notes |
|---|---|---|
| CAPID | string | Key |
| Flight | string | Applies to student cadets; cadet cadre/seniors may be tagged as leader/support for a flight. Displayed read-only on Status Roster (joined by CAPID, with a filter dropdown built from distinct flight values present in the roster) and on Check-In; editable only on Assignments. |
| Building | string | Independent of Flight — no inference between the two |
| Room | string | Building + Room only — **no bunk-level assignment** |
| Identifier | string | Free-text reference field, sourced from an external CSV and typed in manually by staff on the Assignments screen — not a match key, not validated, purely informational. Displayed read-only on Check-In and Status Roster (joined by CAPID); editable only on Assignments. |
| LastUpdated | string | Timestamp |
| UpdatedBy | string | Google account email of whoever saved the assignment — captured automatically server-side via `Session.getActiveUser().getEmail()`, not typed by staff |

- **Blank `Building`/`Room`/`Identifier` is a normal, expected state** for many attendees — never display or treat this as missing/error data.
- `Flight`, `Building`, `Room`, and `Identifier` are **independently set** — no formula connects them to each other or to `AttendeeType`.
- **No building/room capacity or availability modeling** — explicitly out of scope, with one bounded exception: a simple 2-person-per-room headcount cap, i.e. 2 bunks per room (see below). All room-assignment checks below (gender, occupancy, cadet/senior pairing) are warning-only — none of them block a save.

### Gender mismatch check (warning-only, applied at save time)

Look up `Building` + `Room` in `RoomGenderConfig`. If found and `AllowedGender` doesn't match the CAPID's `Registrations.Gender`, show a neutral warning ("Room X is configured as Y. This record's Gender field shows Z. Confirm assignment?"). The mismatch could stem from a room-config error, an assignment mistake, or the RZ `Gender` field itself being wrong or outdated — the warning should stay neutral rather than implying which. **Never blocks the save** — staff can always proceed.

### Room occupancy check (warning-only, applied at save time)

Count existing `Assignments` rows sharing the same `Building` + `Room`. Maximum of **2 people per room** (2 bunks per room) — a simple headcount, not full capacity/availability modeling (which remains out of scope). Count is type-agnostic: a cadet cadre leader placed in a room counts the same as a student cadet toward that room's 2. Assigning a 3rd (or further) person triggers a neutral warning ("Room X already has 2 people assigned (maximum: 2 bunks per room). Confirm adding another?") — **never blocks the save**, same override philosophy as the gender check. Runs independently of, and in addition to, the gender check.

### Cadet/Senior room pairing check (warning-only, applied at save time)

**Formerly a hard block with no override; changed to warning-only** — senior member parents legitimately room with their own cadet children at this event, so a system-enforced block didn't match that real-world case.

- At save time: if the target `Building`+`Room` already contains an occupant of the opposite category (senior vs. any cadet type — `STUDENT_CADET` / `ES_CADET` / `STEM_CADET` / `CADET_CADRE`), show a neutral warning ("Room X already contains a cadet/senior member, [Name]. Confirm this pairing is intentional (e.g. a parent rooming with their own cadet).") — **never blocks the save**, same override philosophy as the gender and occupancy checks.
- Runs independently of, and in addition to, the gender and occupancy checks — all three can fire on the same save.
- **Room conflict scan**: periodically scan `Assignments` for any `Building`+`Room` combination mixing a senior member with a cadet-type occupant, so staff can review all such pairings at once. No longer "catching violations" — just a convenience for spotting every cadet/senior room together, intentional or not. Same pattern as the "excessive Away"/"excessive O-Flight" report in `StatusLog`.

### Confirmation display (required before every save)

Show together, in one view, before confirming any assignment: **Full Name, CAPID, Unit, Gender (from `Registrations`)**. Catches both wrong-person-selected mistakes and gender/room mismatches in a single glance.

---

## `RoomGenderConfig` (reference table, manually populated, starts empty)

| Column | Type | Notes |
|---|---|---|
| Building | string | |
| Room | string | |
| AllowedGender | string | e.g. `Female`, `Male`, or blank/omitted if no restriction |

- Starts **empty** — the gender-check logic is inert until staff populate this, expected in the coming weeks once physical layouts are finalized.
- Protected range — only whoever is responsible for maintaining building layout should be able to edit this directly.
- No specific room numbers are known yet as of this writing — do not hardcode any assumptions about numbering schemes.

---

## `Sync Log` and `Backup_*` (carried forward unchanged from prior sync tool)

Same design as the existing `SyncEventReport.gs`: `Sync Log` records timestamp/added/updated/skipped/total/warnings per sync run; `Backup_YYYYMMDD_HHMM` tabs snapshot the sheet before each sync, capped at 10 retained.

---

## `AssignmentImportLog` (append-only, written by the CSV Assignments import)

One row **per CSV row processed**, not one row per import run — unlike `Sync Log`. This is deliberate: the source CSV's `SourceTab` and `LastUpdated` columns can differ row-to-row (the whole point of that CSV shape is tolerating a merge of multiple source tabs — see Multi-Source RZ Merge Design in `CLAUDE.md`), so a single per-run summary row would lose that provenance. Menu: **Encampment → Import Assignments CSV…**, `ImportAssignments.gs` + `ImportAssignmentsDialog.html`.

| Column | Type | Notes |
|---|---|---|
| Timestamp | string | Import time, not the CSV's own `LastUpdated` value |
| CAPID | string | |
| Flight | string | Value from the CSV row |
| Building | string | Value from the CSV row |
| Room | string | Value from the CSV row |
| Identifier | string | Value from the CSV row, if the CSV had an `Identifier` column — blank/absent-column cases are recorded as an empty cell either way; see notes below for how those two differ in `Assignments` itself |
| SourceTab | string | Carried through from the CSV for audit only — never written to `Assignments` |
| CSVLastUpdated | string | The CSV row's own `LastUpdated` value, carried through for audit only |
| Action | string | `Added`, `Updated`, `Skipped - unchanged`, or `Skipped - unknown CAPID` |
| ImportedBy | string | Google account email of whoever ran the import — same `getActiveUserEmail_()` attribution as every other write in this app |
| SourceFile | string | Uploaded filename |

- The CSV's own `LastUpdated`/`SourceTab` columns are **never** written into `Assignments.LastUpdated`/`Assignments.UpdatedBy` — those two always reflect the import itself (import time + importing user's email), consistent with how `saveAssignment()` stamps every other write. The CSV's provenance data lives only in this log.
- Update rule matches the RZ sync's standard rule: new CAPID → append, existing CAPID with a changed `Flight`/`Building`/`Room`/`Identifier` → update in place, identical → skip. A CAPID not found in `Registrations` is skipped with a warning rather than creating an orphan `Assignments` row.
- Whole-import write is wrapped in `LockService`, same as every other write path in this project — the bulk import can race against a concurrent single-row `saveAssignment()` call from a staff member using `AssignmentsPage.html` at the same time.
- **`Identifier` is optional in the CSV, unlike `Flight`/`Building`/`Room`.** If the CSV has an `Identifier` column, that row's value (including blank, which clears it) is written to `Assignments.Identifier` exactly like the other three fields. If the CSV has **no** `Identifier` column at all, `Assignments.Identifier` is left untouched for every row — this log's `Identifier` cell is then simply blank for that import, since there was nothing to record. If the CSV *does* carry `Identifier` values but the live `Assignments` sheet doesn't have that column yet, the import adds one warning (not per-row) and skips writing Identifier entirely for that run rather than silently dropping the data — add the column manually first (see Pre-Event Checklist in `CLAUDE.md`), then re-import.
- This log sheet auto-migrates: if it already exists from before the `Identifier` column existed (9 columns, no `Identifier`), the import adds an `Identifier` header cell at the end on its next run rather than misaligning existing columns — existing rows keep their blank cell there, new rows populate it.

---

## Explicitly Not Present in This Project

- No `DayOf_Payments` — no money changes hands at this event.
- No `DayOf_WalkIns` — no day-of registration; every attendee (except visitors) is pre-registered via RZ.
- No bunk-level room data — building + room number only.
- No full building/room capacity or availability modeling (the one exception: a simple 2-person-per-room headcount warning, i.e. 2 bunks per room — see `Assignments`).
