# Private To-do Planner API

Base path: `/api/v1/tasks`. Every operation requires an existing application
bearer session. The planner has one account-owned data set for future List and
Kanban views; changing a column is a status PATCH. No Flutter changes, due dates,
manual card ordering, sharing, attachments or other tool implementation are included.

## Authentication, eligibility and ownership

Send `Authorization: Bearer <application-session-token>`. Existing authentication
checks token expiry/revocation, verified email and active account status. Before
body parsing or task lookup, `TaskService.requireEligible` reads the current
owner profile through `ProfileService.own`. The authoritative
`account.institutionalRoles` must contain `student` or `advisor`. Other roles
in a multi-role account do not remove eligibility. Public role labels and
client-supplied role/owner fields never grant access.

The existing profile service reads the persisted SIS identity snapshot and uses
its established recoverable hydration for legacy accounts without a profile.
It does not call SIS on every task request or cache task eligibility. Hydration
failure returns `503 PROFILE_UNAVAILABLE`, retaining the otherwise valid session.
Institutional role changes in the local authoritative profile take effect on the
next request. This grants planner access only, never administrative privileges.

Controllers obtain the owner UUID only from `authenticatedSession(res.locals)`.
Every SELECT, UPDATE and DELETE includes that owner in SQL. INSERT receives the
same trusted owner. Foreign-owned and missing task IDs return the identical
`404 TASK_NOT_FOUND` response. No cross-account listing/filtering exists.

## Schema and persistence

Forward migration `0004_tasks.sql` creates `public.user_task`:

| Column       | Definition                                                             |
| ------------ | ---------------------------------------------------------------------- |
| `id`         | UUID primary key, `gen_random_uuid()` default                          |
| `user_id`    | Required UUID FK to `app_user(id)`, `ON DELETE CASCADE`                |
| `title`      | Required nonblank `varchar(160)`                                       |
| `details`    | Nullable text, at most 2000 Unicode code points                        |
| `status`     | Required text: `todo`, `in_progress`, `done`; default `todo`           |
| `created_at` | Required `timestamptz`, database current timestamp                     |
| `updated_at` | Required `timestamptz`, initially creation time; never before creation |

`user_task_owner_order_idx (user_id, created_at, id)` supports the foreign key
and list order. Updates stamp `updated_at` using the database clock, never
client timestamps, without changing `created_at`. Partial UPDATE expressions
preserve omitted columns and distinguish clearing details from omission.
Concurrent writes to the same field use the last database update; there is no
revision/ETag conflict protocol. Applied migrations 0001–0003 are unchanged.

Use the normal `npm run db:migrate` workflow; migrations do not run at HTTP startup.
No reset, development seed, new database role or SIS database change is needed.

## HTTP operations

| Method | Path                            | Success                        |
| ------ | ------------------------------- | ------------------------------ |
| GET    | `/api/v1/tasks?page=1&limit=20` | 200, page plus global progress |
| GET    | `/api/v1/tasks/:taskId`         | 200, one owned task            |
| POST   | `/api/v1/tasks`                 | 201, created task              |
| PATCH  | `/api/v1/tasks/:taskId`         | 200, updated task              |
| DELETE | `/api/v1/tasks/:taskId`         | 204, empty body                |

Successful JSON uses `{ "data": value }`. Responses retain global `no-store`
and `nosniff` headers. No response exposes `user_id`, SIS identifiers or roles.
GET and DELETE accept no body. Only the list accepts query parameters.

Create request (status/details may be omitted):

```json
{
  "title": "Read chapter 4",
  "details": "Review the examples",
  "status": "todo"
}
```

Create defaults: `details: null`, `status: "todo"` (display label **To do**).
**In progress** is `in_progress`; **Done** is `done`. POST and PATCH responses
contain the same task shape (fictional example):

```json
{
  "data": {
    "id": "11111111-1111-4111-8111-111111111111",
    "title": "Read chapter 4",
    "details": "Review the examples",
    "status": "todo",
    "createdAt": "2026-11-25T10:00:00.000Z",
    "updatedAt": "2026-11-25T10:00:00.000Z"
  }
}
```

PATCH accepts any nonempty subset of `title`, `details`, `status`. Examples:

```json
{ "status": "in_progress" }
```

```json
{ "title": "Review chapter 4", "details": null, "status": "done" }
```

Omitted details remain unchanged. `null`, an empty string or whitespace-only
details clear the value to `null`. All transitions among the three statuses
are allowed. There are no separate List/Kanban storage models or endpoints.

## List order and progress

Order is **`created_at ASC, id ASC`**, including the UUID tie-breaker. A status
change does not reorder tasks. Pagination follows existing feature conventions:
`page` defaults to 1 (maximum 1000000); `limit` defaults to 20 (maximum 50).
Both must be positive decimal strings, without leading zeroes, signs, fractions,
exponents or whitespace. Unknown/repeated/nested query parameters are invalid.

```json
{
  "data": {
    "items": [],
    "pagination": {
      "page": 1,
      "limit": 20,
      "totalItems": 0,
      "totalPages": 0,
      "hasNextPage": false,
      "hasPreviousPage": false
    },
    "progress": {
      "totalTasks": 0,
      "completedTasks": 0,
      "percentage": 0
    }
  }
}
```

Nonempty `items` contain the task objects shown above. `progress` always covers
**all of the owner's tasks**, not only the current page, using the same database
statement snapshot as the page. Percentage is `completed / total * 100`, rounded
to two decimal places (one of three tasks: 33.33). Empty planners return 0%; an
out-of-range page returns empty items but retains actual totals and progress.
The future frontend must fetch subsequent pages for a complete List/Kanban view.

## Validation and errors

- Title: string, 1–160 Unicode code points before trimming, nonblank after trim;
  control characters and Unicode line/paragraph separators are rejected.
- Details: null or string up to 2000 Unicode code points before trimming;
  LF newlines are allowed, other control characters (including CR/tab/NUL) rejected.
- Text must be well-formed Unicode; unpaired UTF-16 surrogates are rejected.
- JSON must be an object containing only the documented fields. PATCH must contain
  at least one field. Owner, roles, IDs and timestamps are never writable.
- IDs: canonical hyphenated UUID syntax; hexadecimal case is normalized.
- POST/PATCH require uncompressed UTF-8 `application/json`, limited to **16 KiB**.
  The independent byte cap also applies to Unicode-escaped JSON representations.
- Mutations share a bounded, per-user process-local limit of 60 attempts per
  15 minutes, including invalid attempts after eligibility. Reads do not consume
  this budget. Multi-instance hosting requires shared rate-limit storage.

Errors use the existing envelope, for example:

```json
{
  "error": { "code": "TASK_NOT_FOUND", "message": "This task is unavailable." }
}
```

| Status | Code / behavior                                                                                     |
| ------ | --------------------------------------------------------------------------------------------------- |
| 400    | `VALIDATION_ERROR` for fields, queries, IDs or disallowed bodies; `INVALID_JSON` for malformed JSON |
| 401    | Existing `UNAUTHENTICATED`, with `WWW-Authenticate: Bearer`                                         |
| 403    | `TASKS_FORBIDDEN` for authenticated accounts without student/advisor roles                          |
| 404    | `TASK_NOT_FOUND` for missing or foreign-owned tasks, including repeated deletion                    |
| 413    | `REQUEST_TOO_LARGE`                                                                                 |
| 415    | `UNSUPPORTED_MEDIA_TYPE`                                                                            |
| 429    | `RATE_LIMITED`, with `Retry-After`                                                                  |
| 503    | Existing recoverable `PROFILE_UNAVAILABLE` when legacy identity cannot load                         |
| 500    | Existing redacted `INTERNAL_ERROR` for unexpected failures                                          |

## Verification

Use Node 24.22.2 / npm 11.19.1 and the repository scripts:

```sh
npm run check
npm test
npm run test:integration
```

`test/tasks.test.js` covers validation, eligibility, HTTP parsing and envelopes,
progress, owner-scoped statements and mutation limits. `test/integration/tasks.test.js`
creates a generated `balamandian_tasks_<uuid>_test` database, validates the target,
upgrades from migrations 0001–0003, and tests PostgreSQL persistence, CRUD,
clearing details, all statuses, order/progress, role changes and two-user isolation.
It closes connections and drops only its generated database. All identities and
SIS/email adapters are fictional/mocked; tests never reset the development DB.
Existing authentication fixture truncation explicitly includes the new FK table,
and existing migration assertions include 0004.

Local checkpoint verification on 2026-11-25: `npm run check` passed; `npm test`
passed 46 tests; `npm run test:integration` passed 50 tests with no skips.
The configured development target reported `127.0.0.1:5432`, database
`balamandian`, PostgreSQL 18.0 (the older setup report describes a different
historical port/version). Preflight matched all three applied checksums and
confirmed only 0004 was pending. `npm run db:migrate` applied exactly
`0004_tasks.sql`; postflight matched all four checksums, preserved existing
account/session/profile/place row counts and confirmed an empty task table.
No generated integration-test databases remained. Private configuration was
loaded through the existing workflow without printing credentials.

Official references consulted before implementation:
[Express 5](https://expressjs.com/en/5x/api/),
[TypeScript object types](https://www.typescriptlang.org/docs/handbook/2/objects.html),
[parameterized pg queries](https://node-postgres.com/features/queries),
[PostgreSQL 18 constraints](https://www.postgresql.org/docs/18/ddl-constraints.html),
[ordering](https://www.postgresql.org/docs/18/queries-order.html),
[timestamps](https://www.postgresql.org/docs/18/functions-datetime.html),
[Node 24 tests](https://nodejs.org/docs/latest-v24.x/api/test.html), and
[OWASP authorization](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html).
