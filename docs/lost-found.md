# Lost & Found

Member workflow: `/tools/lost-found` offers FOUND, LOST and My reports. Students
and advisors (including mixed roles) use authoritative persisted profile roles.
Guests get the existing sign-in prompt. There is no public feed/search, public
file URL, matching/contact flow, or OSA administration screen.

## Persistence and HTTP

Migration `0006_lost_found.sql` adds `lost_found_report`, `lost_found_upload`, and
`lost_found_event`. UUIDs/timestamps/owners are server assigned. Reports and their
submission/withdrawal events change in one transaction. Owner row locks serialize
submissions/uploads. Events stay **pending**: no OSA recipient or delivery worker
is configured, and no university personnel were contacted.

All endpoints below are `/api/v1/lost-found`, bearer-authenticated, eligible-role
protected and owner scoped. JSON uses `{ "data": ... }`; errors use the existing
`{ "error": { "code", "message" } }` envelope.

| Method/path           | Body / result                                                                                                    |
| --------------------- | ---------------------------------------------------------------------------------------------------------------- |
| GET `/`               | `?page=1`, 50 items plus `hasMore`, newest `createdAt DESC, id DESC`                                             |
| POST `/`              | `{type:"lost"                                                                                                    | "found",title,description?:string | null,uploadIds?:uuid[],submissionKey:32 lowercase hex}`; 201 report |
| GET `/:id`            | Report plus private upload metadata                                                                              |
| POST `/:id/withdraw`  | No body; updated report, repeat withdrawal is idempotent                                                         |
| POST `/uploads`       | Raw JPG/PNG/WebP/PDF; `Idempotency-Key:32 hex`, `X-Filename:URI encoded name`, actual Content-Type; 201 metadata |
| GET `/uploads/:id`    | Authenticated binary attachment, no-store/nosniff, attachment disposition                                        |
| DELETE `/uploads/:id` | Discard an unused staged upload only; 204                                                                        |

Example title-only request:

```json
{
  "type": "found",
  "title": "Keys",
  "submissionKey": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
}
```

Example response data (illustrative identifiers):

```json
{
  "id": "11111111-1111-4111-8111-111111111111",
  "type": "found",
  "title": "Keys",
  "description": null,
  "status": "submitted",
  "createdAt": "2026-11-26T10:00:00.000Z",
  "updatedAt": "2026-11-26T10:00:00.000Z"
}
```

Title: 1-160 Unicode code points, trimmed, single line. Description: optional,
maximum 4000 code points; empty normalizes to null. Up to five distinct staged
upload references per report, all owned by the session and unused. Maximum five
MiB per upload, maximum twenty unused uploads per owner. Images follow the same
normalization as Notes (bounded full decode, stripped metadata, WebP); PDFs use
bounded signature/trailer validation, not full parsing or malware scanning.
Shared sanitizer: `src/shared/private-upload.ts`. PostgreSQL bytea is private;
there are no public storage links. Unused uploads older than 24 hours are lazily
collected on that owner's next upload/report transaction. The editor discards
known unused files when cancelled. An upload interrupted before acknowledgment
can remain until lazy cleanup; there is no background cleanup worker.

Submission keys are unique per owner. Exact retries return the same report;
different normalized content for the same key gives 409. Upload keys likewise
reject different bytes. Event uniqueness prevents duplicate lifecycle events.
Member transitions: submitted/under_review -> withdrawn only. Trusted OSA can
move submitted -> under_review and active -> resolved. Resolved/withdrawn are
terminal. No deletion of submitted report history. Another owner's valid UUID
returns the same 404 as a missing record; malformed identifiers/fields give 400,
missing/expired session 401, ineligible roles 403, conflicting state/key 409,
oversized requests 413, rate limits 429.

## Trusted operations and delivery

Server-only environment allowlists contain application user UUIDs:
`TOOLS_OSA_REVIEWER_IDS` and `TOOLS_SUPER_ADMIN_IDS` (comma separated). Default is
no permission. Institutional staff/advisor/admin strings do not grant these
permissions. The local administration CLI authenticates the private
`TOOLS_ADMIN_SESSION_TOKEN` through the normal session service before checking
the allowlist. Never put tokens in command arguments or tracked files.

```powershell
node --env-file-if-exists=.env dist/scripts/tools-admin.js osa-transition <report-uuid> under_review
node --env-file-if-exists=.env dist/scripts/tools-admin.js osa-transition <report-uuid> resolved
```

A future OSA screen/worker must consume the private queue/outbox and implement
configured, retry-safe delivery. Persisting an event does not mean notification
was sent or received. This checkpoint intentionally sends no OSA messages.
