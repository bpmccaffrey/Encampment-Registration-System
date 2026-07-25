# Maintaining Attendee Status During Encampment

This guide covers how to keep each attendee's status accurate throughout the
week, not just at arrival. For getting the app open and signed in for the
first time, see the [README](README.md#using-the-app-check-in-staff).

Status is tracked on the **Status Roster** page (`?page=roster`) and applies
to all attendee types — student cadets, cadet cadre, and senior members.

## The Six Statuses

| Status | Meaning | Applies to |
|---|---|---|
| **Pending** | Registered but not yet arrived. This is the default state — no action is required to set it, and it has no corresponding button. It simply describes anyone with no status change on record yet. | All |
| **Present** | Present for duty with their unit at encampment. This includes being with their unit away from the main body — at the O-course, an ES bivouac, or a STEM trip — as long as they're under their flight's accountability; that's still Present, not Away. Set automatically when a student cadet is checked in; set manually for everyone else, and for anyone returning from Away or O-Flight. | All |
| **Away** | Away from encampment — not under their flight's accountability at an encampment activity. Used for any reason — a religious service, a medical appointment, a family visit, a senior commuting home overnight, or a multi-day absence. The reason is not recorded; only the status. | All |
| **O-Flight** | On an orientation flight sortie. | Cadet types only (Student, ES, and STEM Cadet, and Cadet Cadre). Not available for senior members, who are not O-Flight eligible. |
| **Departed** | Has left the encampment and is not expected to return. The reason is not recorded. | All |
| **Cancelled** | Registered but not attending. | All |

Only **Present** counts toward the live cadet:senior ratio shown on the
Status Roster and the Dashboard. Away, O-Flight, Pending, Departed, and
Cancelled are excluded from both sides of that ratio.

Every status change is logged and none are overwritten. The "Changed" and
"By" columns on the roster show the timestamp and Google account for the
most recent change; the full history is retained underneath.

No status expires or reverts automatically. A status of Away or O-Flight
persists — including overnight and across multiple days — until someone
manually changes it back to Present.

---

## Check-In (Arrival Stations)

The check-in team is responsible for checking in student cadets on arrival.
Checking a student cadet in automatically sets their status to Present; no
separate step on the Status Roster page is required.

Following check-in, the status of attendees — including cadet cadre and
senior members — is maintained by A1 and A3 staff for the remainder of the
week. The Status Roster page is not typically needed during a check-in
shift.

**Correcting a mistaken check-in:** if the wrong registrant is checked in
by mistake, open the Status Roster page, locate that registrant, and set
their status back to **Pending**. Then return to the Check-In page and
check in the correct registrant.

If a cadet being checked in shows a status of Cancelled or Departed rather
than the expected Pending, the record was updated earlier in the week.
Check the cadet in as usual if the situation is clear (for example, a
"Departed" cadet has returned). If the reason for the status isn't clear,
route the record to A1/A3 staff for review rather than making the change
directly — see the next section for how it's handled there.

---

## Status Roster Maintenance (A1/A3 Staff)

This page is the primary tool for tracking who is currently on-site,
across all attendee types, for the duration of the encampment.

### Procedure

1. Open `?page=roster`.
2. Locate the attendee using the type tabs (All / Student / ES Cadet /
   STEM Cadet / Cadre / Seniors), the status dropdown, the flight dropdown,
   and the search box (name or CAPID). These filters combine.
3. Select the attendee's row. A panel opens showing their name, unit, and
   current status.
4. Select the new status. (The current status is shown but disabled, since
   it can't be reselected.)
5. Select **Confirm change**. The update is written immediately and the
   roster reflects it.

Each row also shows the attendee's **Flight** (set on the Assignments page)
and **Identifier**, both read-only here.

**Exporting a roster:** the **Export .xlsx** button downloads whatever rows
are currently showing — apply the type/status/flight filters or search first
to export just a subset (e.g. one flight), or clear all filters to export
everyone.

### Scenario reference

| Situation | Status to set |
|---|---|
| Cadet departs for an orientation flight | **O-Flight** |
| An ES or STEM flight is off-site at a bivouac, trip, or the O-course with their own flight leadership | No change needed — remains **Present**; they're under their flight's accountability even though they're away from the main body |
| Attendee returns from Away or O-Flight | **Present** |
| Attendee leaves temporarily and is expected back later the same day | **Away** |
| Attendee leaves for the day and is expected back a later day | **Away** |
| A senior commutes daily rather than staying overnight | **Away** at departure each evening, **Present** on return each morning — a normal recurring pattern |
| A senior is away for several consecutive days | **Away** — no additional handling is needed; the status holds until reset to Present |
| A student cadet leaves overnight and returns the next day (uncommon) | **Away**, then **Present** on return, the same as for any other attendee type |
| Attendee leaves the encampment and is not expected to return, for any reason | **Departed** — the reason does not need to be recorded |
| Attendee never arrived, or a registration is being withdrawn | **Cancelled** |
| A status was set in error | Set the correct status directly — there is no separate undo; the new entry supersedes the prior one |

### Why status accuracy matters

The cadet:senior ratio is calculated live from whoever currently shows as
Present. An outdated status — for example, someone marked Away who has
actually returned — can make the ratio display inaccurate even when
staffing on the ground is fine, or the reverse. Keeping statuses current
throughout the week is what keeps that number reliable.

---

## Related: Room-Assignment Gender Warnings

On the Assignments page (`?page=assignments`), a gender-mismatch warning
compares the room's configured gender to the `Gender` field on the
attendee's registration record — it is not a judgment about the
individual. Either value may be the one that's incorrect. The warning can
be reviewed and overridden; it does not block the save.
