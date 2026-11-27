# Calendar and device reminders

Migration `0015_calendar.sql` adds `calendar_event`, per-owner published-event
opt-ins (`calendar_reminder`), and the historical `tools_admin_audit` table. New operator commands use the shared `moderation.audit` log. Categories: academic,
university, personal. All calendar routes require authentication; academic records are readable by signed-in members. Personal records are
owner scoped; students/advisors may read published university events. All event
writes through the mobile API are personal; no public publication endpoint.

## API contract

Prefix `/api/v1/calendar`, normal data/error envelopes. Authenticated:

- GET `/meta`: `{timezone:"Asia/Beirut",today:"YYYY-MM-DD"}`.
- GET `/academic?from=YYYY-MM-DD&to=YYYY-MM-DD`: structured academic events.
- GET `/academic/:id`: academic event, never a personal or university record.

Authenticated student/advisor (mixed roles supported):

- GET `/events?from=...&to=...`: published plus own personal events.
- GET `/events/:id`: published or own personal record.
- POST `/events`: create personal event, 201.
- PATCH `/events/:id`: full editable fields with expected `revision`, 200.
- DELETE `/events/:id?revision=1`: own personal record, 204.
- PUT `/events/:id/reminder`: `{leadMinutes:15}` or `{leadMinutes:null}`;
  opt into or cancel a published event reminder privately.
- GET `/reminders`: all the owner's future reminder occurrences, reconciled
  across the device rather than limited to the visible month.

```json
{
  "title": "Project meeting",
  "details": null,
  "location": "Library",
  "allDay": false,
  "start": "2027-04-01T10:00",
  "end": "2027-04-01T11:00",
  "reminderMinutes": 30,
  "requestKey": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
}
```

Response data includes server `id`, `revision`, category, fields above (without
requestKey), source metadata, timestamps, `timezone:"Asia/Beirut"`, UTC
`startsAt`/`endsAt` and `reminderAt`. This example's startsAt is
`2027-04-01T07:00:00.000Z`, reminderAt `2027-04-01T06:30:00.000Z`.
Title 1-160 code points/single line; details optional 4000; location optional 200.
Unknown fields and control characters are rejected. Dates are 2000-2099.
Timed inputs are campus wall-clock minutes, converted using IANA Asia/Beirut via
Node Intl; DST gaps and ambiguous folds are rejected explicitly, rather than
silently selecting an offset. Start must precede end, maximum duration 366 days.
All-day inputs use date-only start and **exclusive** end, with no time instants.
All-day reminders are relative to 09:00 Asia/Beirut on the first date.
Lead choices: null, 0, 5, 15, 30, 60, 1440, 10080 minutes. Past reminders are
excluded. Query ranges are exclusive end, maximum 93 days; maximum 5000 results.
Order: start instant/campus start date, then UUID. The month UI filters locally
by category, preserving date overlap across multi-day events.

Creation request keys (32 lowercase hex) deduplicate retries. Reusing a key for
changed content produces 409. Revision checks prevent stale edits/deletes;
inaccessible records return 404, bad input 400, auth/role 401/403, conflict 409.
The editor retains input on failure and disables duplicate saves.

## Official data and trusted management

45 date-only events for 2026-2027 were transcribed into factual short labels from
[the university calendar page](https://www.balamand.edu.lb/CurrentStudents/Pages/AcademicCalendar.aspx)
and its [student calendar PDF](https://www.balamand.edu.lb/Style%20Library/PDFs/AcademicCalendar/AcademicCalendar26-27.pdf).
The structured import lives in `data/calendar/academic-2026-2027.json`; the new
migration seeds it with stable source keys and ON CONFLICT DO NOTHING. It records
source URL, label, academic year and medicine/lunar-holiday qualifications.
December vacation includes January 5 (exclusive end January 6). The PDF prints
Summer 2026 for its July 2027 examinations; the event explicitly flags the year
label for university confirmation. No demo university events were seeded.

The server-only CLI requires a valid private operator session and
`TOOLS_SUPER_ADMIN_IDS`, independent of institutional roles. JSON publication
imports are bounded, validated and transactional; stable keys upsert without
creating duplicates, revisions change, and an audit row records the operator.
A single-entry file is also the manual management path. No admin UI is built.

```powershell
node --env-file-if-exists=.env dist/scripts/tools-admin.js calendar-import data/calendar/academic-2026-2027.json academic
node --env-file-if-exists=.env dist/scripts/tools-admin.js calendar-import <verified-events.json> university
node --env-file-if-exists=.env dist/scripts/tools-admin.js calendar-unpublish <published-event-uuid>
```

The JSON root is academicYear (required for academic dates), sourceUrl (HTTPS),
sourceLabel, events (1-500). Each event: key, title, allDay, start, end, optional
details/location. Import does not delete omitted keys; unpublish is explicit,
audited and removes associated opt-ins. Clubs have no submission API/UI.

## Actual notification mechanism

No notification/device registry or remote push service exists in this repository.
Android reminders use native **AlarmManager.setAndAllowWhileIdle**, a private
BroadcastReceiver and NotificationManager, bridged over
`balamandian/calendar-reminders`. No Timer, new plugin, delivery credential or
push channel is used. Server UTC instants initialize alarm times; the backend's
IANA timezone conversion handles Beirut DST, independent of phone timezone.

POST_NOTIFICATIONS is requested only from the user's enable/reminder action;
denial leaves Calendar usable with feedback. Reminders use a named channel and
private lock-screen visibility. Unique owner/event PendingIntent URIs and
notification tags deduplicate. Reconciliation cancels old alarms/notifications
before storing/scheduling the new set; edits, removals and lead changes replace
old occurrences. Past times are skipped. Delivered occurrences are removed.
App-wide account lifecycle clears previous-owner alarms and ignores stale API
responses. Boot, package update, wall-clock and timezone receivers restore future
stored reminders. Notification taps route cold/warm starts to the event only if
the owner matches the current session; otherwise private content is withheld and the normal route authentication guard applies.

These are **inexact** alarms: Android/Doze/Samsung battery settings can delay them.
Force-stop suppresses alarms until the app is reopened, per Android behavior.
Server-originated changes made while all devices are closed cannot be pushed:
cancellations/edits reconcile on the next successful app sync/resume. There is
no duplicate local-plus-push delivery because push is not configured. No claim
of remote real-time cancellation or exact-to-the-minute delivery is made.
Native code is compiled; physical foreground/background/terminated/boot checks
remain the device acceptance work described in the frontend report.
