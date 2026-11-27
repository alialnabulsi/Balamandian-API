# Schedule and proposed Scheduler

## SIS source and cache

The institutional adapter uses authenticated SIS-API HTTP endpoints exclusively.
SIS database access from Balamandian-API is prohibited. See the
[academic contract](sis-tools-contract.md) and [academic integration](academics.md).
The inspected SIS checkout lacks the proposed academic endpoints; Ali must confirm
and implement them. Saved app caches and honest unavailable states are preserved.

Semester metadata is cached for five minutes; POST `/sync` refreshes it. First
read imports an uncached owner/term snapshot; ordinary reads use the app cache.
Explicit refresh and generation/save/delete recheck source records. Failures
retain the last cache. Existing app-side registration configuration is preserved.
The original SIS schema has semester dates but no registration-window fields;
planning remains disabled until a trusted operator supplies those dates.

## Persistence and trusted configuration

Forward migration `0016_scheduler.sql`: `scheduler_semester`, shared
`scheduler_offering_cache`, owner/semester `scheduler_member_cache`, and
`scheduler_draft`. Source, semester, version and sync timestamps are persisted.
A draft stores selected complete section bundles, credits, all three source
versions, optimistic revision and an optional linked personal registration
reminder. Actual registration stays in the member snapshot, never in the draft.

No default registration periods are guessed from dates in the public calendar.
A valid server-only operator session plus `TOOLS_SUPER_ADMIN_IDS` controls
semester configuration; an audit row records it:

```powershell
node --env-file-if-exists=.env dist/scripts/tools-admin.js semester-config <verified-semester.json>
```

Fields: id (1-64 allowed identifier characters), label (120), phase
upcoming/current/past, registrationOpensAt/registrationClosesAt (explicit-offset
ISO instants or both null), source and version. Do not configure periods until
verified. There is no public configuration or academic-cache write endpoint.
The cache is written only by the injected trusted gateway after validation.
Changed cache or semester configuration content requires a changed source version; failed refreshes never
replace the last valid cache. Ordinary cached screen reads and local searches do not call SIS. Explicit term refresh is limited to three per member/minute.

Planning requires a student record, authoritative not_registered status,
upcoming/current semester, configured registration currently open, and snapshots no
older than 24 hours. Registered accounts cannot change proposals during add/drop.
Unknown registration blocks planning. Advisors without a student record retain
entry but see unavailable academic data, with no other student's schedule.

## HTTP

Prefix `/api/v1/scheduler`, bearer session + authoritative student/advisor role
(including mixed roles). All private snapshots/drafts use session owner only.
Normal data/error envelopes; other owners cannot supply an owner field.

| Method/path                | Request/result                                                                                                                     |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| GET `/`                    | Semester configuration and explicit missing capabilities                                                                           |
| GET `/:semester`           | Cached actual, eligibility, offerings, freshness and private draft                                                                 |
| POST `/:semester/refresh`  | No body; authoritative refresh or 503, preserving cache                                                                            |
| POST `/:semester/generate` | candidateIds, targetCredits, offeringVersion, memberVersion, semesterVersion                                                       |
| PUT `/:semester/draft`     | courseBundles:[{courseId,bundleId}], targetCredits, same versions, revision:null for first save or current integer for replacement |
| PUT `/:semester/reminder`  | leadMinutes; creates/replaces private calendar reminder for a verified saved draft                                                 |

```json
{
  "candidateIds": ["COURSE-A", "COURSE-B", "COURSE-C"],
  "targetCredits": 7,
  "offeringVersion": "verified-offers-v2",
  "memberVersion": "verified-member-v4",
  "semesterVersion": "verified-semester-v1"
}
```

Generation data:

```json
{
  "outcome": "no_solution",
  "options": [],
  "nodes": 12,
  "reasons": [],
  "message": "No valid combination matches the exact credit target in this candidate pool."
}
```

Other outcomes: complete, incomplete_data, truncated. Missing/unknown academic
information is distinct from a mathematical impossibility. A search cap never
claims that no schedules exist. Valid options contain real course identifiers,
credits and complete source section bundles with their components/meetings.

Targets are >0 through 36 credits, at most two decimal places. Candidate pools
contain 1-24 distinct IDs. The deterministic ordered generator explores **subsets**
and alternative actual bundles, uses integer hundredths, suffix credit pruning,
deduplication, a default 30-result/100000-node/200ms search budget. Limits are
configurable constructor/function options for controlled use/tests, not client
parameters. Unknown eligibility/prerequisites/corequisites/required components
or meeting times are not accepted as verified. Completed/in-progress courses
are excluded. Prerequisites require verified completion; corequisites must be
completed or present in the selected subset. Bundle links are supplied by the
trusted adapter rather than guessed from section names.

Meetings carry weekdays (ISO Monday=1), minute ranges, inclusive date ranges,
location, weekInterval 1/2 and a Monday weekAnchor. Conflict checks intersect
actual dates/weekday/alternating-week patterns and times. Adjacent classes are
allowed. Components of the same bundle are also checked for conflicts. No
walking-distance or travel-time claim is made without source requirements.

Saving validates the exact requested bundles against the latest source and
registration state, then rechecks versions/eligibility/freshness under the same
semester lock used by cache updates. Optimistic revisions prevent lost edits.
Malformed input 400; authentication/roles 401/403; missing semester 404; stale,
ineligible, invalid proposal or changed registration 409; unavailable SIS 503.

An optional registration reminder is a personal calendar event at the configured
registration close, with the selected lead time. Its unique key replaces the
same event on repeated requests. It lists draft courses and explicitly says
**not enrolled**. Replacing the draft updates its reminder details; an
actual registered snapshot cancels it. Lead times in the past are rejected.
The frontend requests notification permission and synchronizes the calendar
reminders on demand; denial leaves the saved calendar reminder and clear
permission requirements. A safe official SIS external link is provided.

Flutter chooses the workflow automatically for the selected semester. During
verified open registration an unregistered student can create a schedule, choose
an eligible candidate pool and target credits, generate alternatives and select
one. Selection hides the builder and displays the saved proposed timetable.
DELETE `/:semester/draft?revision=N` removes only that owner's matching proposal
and reminder, only while still eligible to plan. POST `/sync` refreshes semesters.
After registration or outside the period, actual timetable is read-only. An
existing unregistered proposal remains labelled proposed, never enrolled.
The week grid uses university colors and horizontal scrolling on phones; agenda
and full section details remain available. The requested target is bounded by the app input limit; the original SIS schema does not expose a personal registration credit limit. Zero-credit required
components/corequisites can be included without ending the search early.
