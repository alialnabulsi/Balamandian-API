# Academic data from the unchanged SIS

SIS-API remains at its original commit and schema. No academic SIS endpoint,
summary table, registration table or verification flags are required. Authentication
and member identity still use the existing HTTPS SIS adapter.

The user explicitly approved a read-only database exception to AGENTS.md for
academic retrieval. `src/integrations/sis/sis.academics.ts` owns that integration;
it uses the existing pg dependency and original tables only. `sis.schedule.ts`
passes the same reader to the scheduler. No migration, seed or write is run
against SIS by the app backend.

## Configuration and privacy

Set `SIS_DATABASE_URL` privately in the backend environment to the existing SIS
database. Use a SELECT-only database account and the host's required TLS settings
(for example sslmode=verify-full for a hosted connection). Never put this value in
Flutter, tracked files, command arguments, or logs. The local ignored environment
has been configured without displaying its credentials. The pool has at most two
connections, connection/query timeouts and default_transaction_read_only=on;
each snapshot also uses a REPEATABLE READ READ ONLY transaction. Idle connection
errors are sanitized. App shutdown closes both database pools.

The phone continues to call Balamandian-API only. Session ownership determines the
SIS user ID; request bodies cannot supply another owner. Authoritative profile
roles must contain student for GPA, or student/advisor for the scheduler. Public
profile DTOs exclude academic cache fields.

## GPA/CGPA

- GET `/api/v1/profile/me/academics` reads the owner's app database cache.
- POST `/api/v1/profile/me/academics/sync` reads completed/failed enrollments joined
  to original sections, courses and semesters; saves the validated derived result
  in the owner's private profile. No body/query. Five imports per owner/minute.
- Results are explicitly `calculation: numeric_enrollments`: a weighted numeric
  average converted with the same existing university table convention used by
  Flutter. They are **calculated from SIS records, not official stored GPA fields**.
- One course is counted once per semester even if several enrolled section
  components refer to it. Conflicting grades, unsupported/non-numeric grades,
  missing grades and repeated course attempts return an honest empty result.
  No unknown repeat/transfer policy is invented. Manual entry stays usable.
- No registrar publication timestamp is fabricated. syncedAt is retrieval time.
  Earned credits count completed courses; failed courses contribute to the numeric
  average denominator, not earned credits. Zero-credit courses do not affect GPA.

Example data (test values):

```json
{
  "availability": "available",
  "source": "sis",
  "calculation": "numeric_enrollments",
  "syncedAt": "2026-11-27T12:00:00Z",
  "summary": {
    "semesterId": "1",
    "semesterLabel": "Fall 2026",
    "gpa": {
      "average": 90,
      "equivalent": 3.9,
      "countedCredits": 3,
      "weightedTotal": 270
    },
    "cgpa": {
      "average": 90,
      "equivalent": 3.9,
      "countedCredits": 3,
      "weightedTotal": 270
    },
    "earnedCredits": 3
  }
}
```

Missing source data returns availability=empty and summary=null with
NO_STUDENT_RECORD, NO_GRADED_COURSES, GRADE_DATA_INCOMPLETE or
REPEAT_POLICY_REQUIRED. Before import the app cache returns NOT_IMPORTED.
Connection/read failures are 503 ACADEMICS_UNAVAILABLE and preserve the last cache.
Other existing errors remain 400/401/403/429 for input/authentication/roles/rate.

## Schedule

Original semester dates, active program_course/student_program records,
course_prerequisite rules, section/section_meeting, student_hold and enrollment
supply the real catalog, eligibility and timetable. Source date fields are read
as date strings to avoid timezone shifts. A section is one atomic enrollment
unit; its own meetings remain together. Differing/ambiguous component groups or
unknown meeting times are not presented as valid generated combinations.

Actual enrollment determines registered status. With a valid student record and
no enrollment in a term, status is not_registered. No student record means unknown.
SIS's original schema has no registration-opening/closing columns or personal
credit-limit field. Use the already-existing trusted semester configuration in
Balamandian-API for registration dates; the sync preserves it. Never infer a
registration period from semester start/end. The 36-credit input cap is an app
bound, not a claimed university-approved personal limit. Proposals do not enroll
anyone and must be registered in SIS.

See [scheduler](scheduler.md) for owner cache, generation, revisions and routes.
App migration 0009 was already applied, so it remains immutable: its private
profile cache/date fields and five-minute semester-sync marker are reused.
No new app migration is needed for this correction.

## Verification

`test/fixtures/sis-original.sql` is an exact copy of original SIS migration 001,
used only to create a random isolated test database. The integration test proves
there are exactly 25 original tables, writes fail on the reader connection,
owned grades/real sections map correctly, alternatives are generated, and app
registration settings survive repeated source imports. It never seeds or resets
the configured SIS database. See the frontend branch audit for final run results.
