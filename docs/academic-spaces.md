# Academic spaces

Apply `0009_academic_spaces.sql` and `0010_platform_moderation.sql` with `npm run db:migrate`. Run `npm run academic:sync` to refresh the catalog using the existing `SIS_BASE_URL` and `SIS_SERVICE_API_KEY`. When private `SIS_DATABASE_URL` is configured, refresh uses the existing read-only academic adapter against the original SIS `faculty`, `department`, `course`, `program` and `program_course` tables. SIS-API remains unchanged. Otherwise the existing HTTP path requires `/api/v1/catalog/departments` and `/api/v1/catalog/courses`; explicit `--local-sis` continues to select HTTP. The refresh reads bounded pages, validates the full response, and swaps the active snapshot in one transaction. An empty department catalog is rejected and the previous cache is preserved; populate authoritative SIS records rather than adding application fixtures. Removed SIS records become inactive while existing conversations keep their historical associations. Course departments come from the programs that list a course. A course may belong to several departments or have none. Run `npm start` on the same port 3000. The local fictional demo on port 3101 seeds its own catalog and test conversations. Remote SIS data and the local application database stay separate.

For a local SIS checkout, start that API with its configured institutional database, then run `npm run academic:sync -- --local-sis http://127.0.0.1:5000` with the appropriate local port and matching existing service key. The override applies only to this CLI invocation and accepts loopback HTTP origins. An empty course catalog leaves room creation without available courses until the SIS publishes records. Official channel provisioning can still use imported departments.

The SIS checkout contains the [catalog seed and Render rollout commands](../../SIS-API/README.md#academic-catalog-seed-and-render-rollout). A Balamandian database maintainer can retrieve the synced IDs for channel provisioning with `SELECT id, code, name FROM public.academic_department WHERE active ORDER BY name;`. Use the returned department ID when invoking `moderation.channel` from a named operator connection. This preserves the separation between catalog maintenance and platform moderation.

## Member routes

All paths below use `/api/v1/messaging/academic` and the ordinary application bearer session. Discovery returns space identity, member count, registration state and authorized image metadata. A current, verified Balamandian role snapshot supplies the student requirement. Membership is independent of SIS enrollment. Joining opens existing history with the read cursors initialized to the latest sequence. Removal prevents rejoining and revokes file access. Files, history, discussion and announcements share the existing scope, block and session checks.

| Method and path                                                  | Purpose                                                                                    |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `GET /capabilities`                                              | Whether the verified account can create a study room.                                      |
| `GET /courses?q=&after=`                                         | Active SIS courses by code, name or department.                                            |
| `GET /spaces?kind=&q=&after=`                                    | Official channels or study rooms by title and institutional association.                   |
| `PUT /spaces/:thread/join`                                       | Idempotent open membership.                                                                |
| `PUT /rooms/:thread`                                             | Create a study room with `course`, `title`, `description` and optional authorized `image`. |
| `GET /rooms/:thread/items?kind=&after=&question=`                | Paginated resources, notes, questions, sessions or answers to a question.                  |
| `PUT /rooms/:thread/items/:id`                                   | Publish a note, question, answer or scheduled session. `startsAt` is UTC ISO 8601.         |
| `PATCH /rooms/:thread/items/:id`                                 | `pin`, `delete`, `resolve` with an answer UUID or null, and `remind`.                      |
| `PUT /rooms/:thread/resources/:id?filename=&title=&description=` | Upload a PDF or UTF-8 text document as raw bytes.                                          |
| `GET /rooms/:thread/resources/:id`                               | Authorized attachment download.                                                            |

Official channels have a single current channel per authoritative department. Platform operators assign and revoke their administrators. Academic administrators manage announcements independently of the discussion lock. Group settings, presence, reports, photos, message replies and reactions reuse the messaging routes. Room owners can transfer ownership. Moderators can remove members and moderate a space without gaining a platform role. Study-item reports hold a bounded metadata and text snapshot. Announcement, resource, session and reminder Activity records reuse `chat_notify`, respecting mutes and notification preferences. The API checks opt-in reminders each minute during the 30 minutes before a session. Reminders are in-app only.

Resource uploads support PDF and UTF-8 `.txt` up to 8,000,000 bytes and 100 active documents per room. Content types, extensions, filenames and signatures are checked. Downloads have attachment disposition, no-store caching and a sandbox CSP. Android shows the first PDF page through a nonexported isolated renderer and previews plain text in the app. The shared private storage adapter keeps bytes in PostgreSQL by default, with R2 as an alternative. The maintenance task removes expired deleted content unless it is retained for review. PDF signature checks do not scan for malware. Export explicitly grants the selected Android app access to the exported copy. [OWASP file-upload guidance](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html) · [Android PdfRenderer](https://developer.android.com/reference/android/graphics/pdf/PdfRenderer)

## Operator provisioning

Provision an individual database login with your PostgreSQL administrator or managed identity process. Use an independently generated credential through your normal secret store and require TLS for remote access. The operator login must have no ordinary application role, table writes, database ownership, role creation, bypass privileges or general table access. The migration owner grants it only the moderation schema functions and optional read-only access to the audit log. Regular application users have no route to these functions. The PostgreSQL login recorded as `session_user` owns each audit entry. [PostgreSQL function security](https://www.postgresql.org/docs/18/sql-createfunction.html)

Replace `named_operator` with the provisioned login identifier before granting access. Revoke these grants when an operator leaves.

```sql
GRANT USAGE ON SCHEMA moderation TO named_operator;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA moderation TO named_operator;
GRANT SELECT ON moderation.audit TO named_operator;
```

Run the following functions as the operator with the authoritative department ID and application UUIDs. Pass a clear reason for each decision. Channel administrators can then configure identity, an image, and discussion from the Android app.

```text
moderation.channel(department_id, title, description, reason)
moderation.channel_role(channel_uuid, account_uuid, grant_boolean, reason)
moderation.reports(optional_before_timestamp)
moderation.decide(report_uuid, reviewing | resolved | dismissed | remove, reason)
moderation.account(account_uuid, disabled_boolean, reason)
```

For example, after a maintainer finds the imported Computer Science department ID, connect to the **Balamandian** database using the named operator login. Substitute the actual integer department ID and the publisher's Balamandian account UUID in this `psql` session.

```sql
\set department_id 'REPLACE_WITH_DEPARTMENT_ID'
\set publisher_id 'REPLACE_WITH_BALAMANDIAN_ACCOUNT_UUID'
SELECT moderation.channel(:'department_id'::integer, 'Computer Science',
  'Official department announcements and discussion.', 'Approved Stage 3 launch') AS channel_id \gset
SELECT moderation.channel_role(:'channel_id'::uuid, :'publisher_id'::uuid, true,
  'Approved department publisher');
```

Report review exposes only submitted evidence. Account restriction revokes existing application sessions. Stage 4 should call `allowsAudio` for the conversation kind, then authorize current membership, blocks, call consent and signaling separately. Official channels always fail the kind gate.
