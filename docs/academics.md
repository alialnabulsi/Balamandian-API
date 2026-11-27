# Academic data through SIS HTTP

## Architecture and configuration

Flutter -> Balamandian-API -> authenticated SIS-API -> SIS PostgreSQL.
Balamandian-API independently accesses only its own PostgreSQL database.
The former direct SIS database adapter has been removed. `SIS_DATABASE_URL` is
not consumed. Use existing `SIS_BASE_URL`, `SIS_SERVICE_API_KEY` and
`SIS_TIMEOUT_MS`; the key remains server-only and TLS validation remains enabled.

`SisAdapter` owns authenticated bounded HTTP requests. `SisAcademicsAdapter`
validates institutional DTOs, derives the existing numeric grade summary and
normalizes schedule snapshots. It cannot create a database connection or query
SIS tables. See [the handoff contract for Ali](sis-tools-contract.md) for exact
proposed endpoints, shapes, bounds, ownership and unavailable behavior. Those
endpoints are not asserted to exist in the original SIS checkout.

## Profile and GPA

GET `/api/v1/profile/me/academics` reads the owner's private application cache.
POST `/api/v1/profile/me/academics/sync` retrieves that authenticated user's SIS
records through `/api/v1/members/:userId/academics/results`, validates ownership
and saves the derived result in the same private profile cache. Existing
student-containing role eligibility and import limits remain unchanged.

Results remain labelled `calculation: numeric_enrollments`. They use the existing
weighted numeric calculation and equivalence convention, not invented official
registrar GPA. Incomplete/non-numeric grades and repeated attempts retain the
existing honest empty result; manual GPA entry remains usable. Retrieval time is
syncedAt, not an asserted publication timestamp.

## Scheduler and study plan

Semesters use `/api/v1/academics/semesters`. The member's actual timetable, plan
eligibility and section choices use the owner/semester snapshot endpoint in the
handoff. Stable versions, validation, application caches, generation and optimistic
proposal revisions are preserved. SIS null registration dates preserve existing
trusted app configuration; no window is inferred from semester dates.

## Failure and verification

Missing academic endpoints (404/501) become 503 ACADEMICS_UNAVAILABLE. Upstream
service authentication failure becomes 503 SIS_UNAVAILABLE, not app logout.
Malformed/wrong-owner/wrong-semester payloads become 502 SIS_INVALID_RESPONSE.
Failures preserve profile and schedule caches. Empty successful records remain
empty; no fictional academic data is seeded. Existing cache reads require no SIS
request. Catalog refresh uses only existing authenticated SIS catalog endpoints.

Focused tests mock an authenticated SIS HTTP server and use a separately generated
application PostgreSQL test database for cache assertions. No SIS schema, record,
connection or copied SIS DDL is used. Existing migrations remain unchanged.
