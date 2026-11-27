# My Notes API

All routes are under `/api/v1/notes`, authenticated by the existing opaque bearer
session boundary. The saved owner profile must contain `student` or `advisor`,
including mixed roles. Guests receive `401 UNAUTHENTICATED`, other institutional
roles `403 NOTES_FORBIDDEN`. Public-profile settings never expose Notes data.
Ownership is always the authenticated application UUID, never a request field.

## Database and hierarchy

Forward migration `0005_notes.sql` adds `note_folder`, `personal_note` and
`note_attachment`. UUIDs, `timestamptz` timestamps, owner cascade foreign keys and
owner/folder/title/attachment indexes follow existing conventions. Composite
owner/id foreign keys prevent cross-account hierarchy and attachment references.
A partial unique index permits one Playground per owner. Its creation is
idempotent; renaming, moving and deletion are prohibited.

Every Notes transaction first locks the owner's `app_user` row. Folder moves
validate the complete proposed tree under this lock, preventing self/descendant
cycles and concurrent opposing moves, with a maximum depth of 20. Nested IDs and
relationships survive moves. Limits: 1000 folders including Playground and 1000
notes per owner.

Folder deletion is atomic: direct child folders move to the deleted folder's
parent; direct notes move to that parent, or Playground when deleting a root
folder. Contents inside child folders remain there. Moved notes increment their
revisions so stale editors cannot silently reverse the rehoming.

## Contract

| Method/path                                 | Request                                           | Response                          |
| ------------------------------------------- | ------------------------------------------------- | --------------------------------- |
| GET `/folders`                              | No body/query                                     | Owner folder array                |
| POST `/folders`                             | `name`, optional `parentId` (null=root)           | `201` folder                      |
| PATCH `/folders/:folderId`                  | `name` and/or `parentId`                          | Updated folder                    |
| DELETE `/folders/:folderId`                 | No body                                           | `204`, preserved contents rehomed |
| GET `/`                                     | Optional `folderId`, `search`, `page`             | Paginated summaries               |
| POST `/`                                    | Optional `title`, `folderId`, `document`          | `201` complete note               |
| GET `/:noteId`                              | No body                                           | Complete note                     |
| PATCH `/:noteId`                            | Required `revision`, plus title/document/folderId | Updated note                      |
| DELETE `/:noteId`                           | `If-Match: "3"` for revision 3                    | `204`                             |
| POST `/:noteId/attachments`                 | Raw bytes, Content-Type, X-Upload-Id, X-Filename  | `201` metadata                    |
| GET `/:noteId/attachments/:attachmentId`    | No body                                           | Private authenticated bytes       |
| DELETE `/:noteId/attachments/:attachmentId` | No body                                           | `204` if unreferenced             |

JSON responses use `{ "data": ... }`; errors use the existing safe
`{ "error": { "code": "...", "message": "..." } }` envelope. Titles allow 160
Unicode code points and default to `Untitled note` when initially blank/omitted.
Folder names are required/nonblank, at most 80 code points. Names/titles reject
controls. Unknown fields, malformed UUIDs and unsupported query fields fail.

Omitted note destinations/list folders default to Playground. A nonblank `search`
(up to 160 characters) searches all owner titles case-insensitively and literally,
without SQL wildcard interpretation. Pages have 50 items, ordered by
`updated_at DESC, id ASC`. `page` is a positive decimal integer of up to six digits.
The Flutter client computes search-result paths from the returned owner folder
tree. Folders are ordered Playground first, then lower-case name and UUID.

Summary response example (fictitious IDs):

```json
{
  "data": {
    "items": [
      {
        "id": "33333333-3333-4333-8333-333333333333",
        "folderId": "44444444-4444-4444-8444-444444444444",
        "title": "Lecture notes",
        "revision": 2,
        "updatedAt": "2026-11-26T10:00:00.000Z",
        "preview": "Read chapter one"
      }
    ],
    "total": 1,
    "page": 1,
    "hasMore": false
  }
}
```

Complete notes additionally contain `createdAt`, `document` and `attachments`.
Folder objects contain `id`, `parentId`, `name`, `playground`. Attachment metadata
contains `id`, `filename`, `mediaType`, `size`; it never contains a public URL.

## Versioned document

```json
{
  "version": 1,
  "blocks": [
    {
      "id": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "type": "heading",
      "text": "Lecture one",
      "bold": true,
      "italic": false,
      "underline": false
    },
    {
      "id": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      "type": "drawing",
      "strokes": [
        {
          "color": 1,
          "width": 0.008,
          "points": [
            { "x": 0.1, "y": 0.2 },
            { "x": 0.7, "y": 0.8 }
          ]
        }
      ]
    }
  ]
}
```

Text types: `paragraph`, `heading`, `bullet`, `numbered`. All three formatting
booleans are required and apply to a whole block. Drawings store editable strokes:
finite normalized x/y in `[0,1]`, colour indices 0–4, width `.004`, `.008` or `.016`
as a fraction of canvas width. Rendering keeps a 4:3 aspect ratio. An attachment
block has only `id`, `type:"attachment"`, and an owner/note-authorized attachmentId.
Block IDs are unique 32-character hex strings; array order preserves placement.

Per-document limits: version 1, 512 KiB serialized JSON, 100 blocks, 50,000 Unicode
text characters, 200 strokes, 10,000 points and 10 attachment blocks. Text permits
LF/tab, with other controls rejected. Unknown keys/types, duplicate IDs, invalid
geometry and references fail. No HTML or arbitrary executable embed is accepted.

## Files, revision safety and cleanup

- Inputs: JPEG/PNG/WebP/PDF, at most 5 MiB and 10 stored attachments per note,
  including unreferenced uploads. Images are fully decoded by existing Sharp,
  limited to one frame and 4096×4096 input, rotated/resized inside 2048×2048 and
  re-encoded as metadata-free WebP. Original image bytes are not served.
- PDF validation checks bounded header/version, `startxref` and terminal `%%EOF`.
  This is signature/trailer validation, **not full structural parsing, malware
  scanning or active-content sanitization**. Opening delegates to an installed
  Android PDF viewer. The API does not render or execute PDF content.
- X-Filename is URI-encoded UTF-8, bounded and sanitized server-side. Storage IDs
  are generated UUIDs; bytes are private `bytea`, reusing the avatar-storage model.
  A 32-hex X-Upload-Id gives per-note upload idempotency; same key/bytes returns the
  same ID, different bytes conflict. Raw hashes are not exposed.
- Document saves authorize references against both owner and note. Removing a
  previously saved reference atomically removes its binary row. Direct deletion
  of a referenced attachment receives `409 ATTACHMENT_IN_USE`.
- Note/account deletion cascades attachments. Unreferenced uploads older than
  24 hours are lazily collected on the owner's next Notes transaction. This also
  handles uploads that committed before cancellation was observed. No public
  media directory, permanent public URL or filesystem/object-store orphan exists.
- Updates/deletes compare revisions under the owner lock. Stale writes return
  `409 NOTE_CONFLICT` and leave server content unchanged. PATCH never creates a
  missing note, so late autosave cannot resurrect deletion.
- Missing/deleted/foreign records share `404 NOTE_NOT_FOUND`. Other errors:
  `400 VALIDATION_ERROR`, `400 PLAYGROUND_PROTECTED`, `400 FOLDER_CYCLE`,
  `400 ATTACHMENT_INVALID`, existing JSON/body-size/media errors and rate limits.
  Existing no-store/nosniff and session-expiry handling apply to all reads/files.

## Verification and workflow

The configured target was confirmed without credentials:
`127.0.0.1:5432 / balamandian`, PostgreSQL 18.0. `npm run db:migrate` applied only
`0005_notes.sql`; earlier migration SQL/checksums were preserved. No reset occurred.

`npm run check` passes, `npm test` passes 50 tests, and `npm run test:integration`
passes 58 tests. Integration tests retain strictly validated random database names
and cleanup only those databases. Files now run serially against the one local
PostgreSQL instance to avoid repeatable parallel-fixture loopback timeouts; tests
inside those files still exercise concurrent API requests, including opposing
folder moves. No server timeout or production authorization was weakened.

References: [PostgreSQL locking](https://www.postgresql.org/docs/18/explicit-locking.html),
[Express 5](https://expressjs.com/en/5x/api/),
[Node 24](https://nodejs.org/docs/latest-v24.x/api/fs.html),
[TypeScript](https://www.typescriptlang.org/docs/handbook/2/narrowing.html), and
[OWASP upload guidance](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html).
See sibling Flutter `Docs/my-notes.md` for recovery, device checks and staging.
