# SQL migrations

`0013_notes.sql` adds private folders, revisioned notes and binary attachments.
Existing applied SQL/checksums remain unchanged. See [Notes](../../docs/notes.md).

The feature migrations currently begin with `0001_authentication.sql`, containing
application users, pending registrations and opaque bearer sessions, followed by
`0002_marketplace.sql`, containing marketplace categories, places, images,
opening hours, favorites, ratings and place posts. Use unique, positive,
four-digit versions and lowercase snake_case descriptions. Gaps are allowed. Only
`.sql` files are executed.

`0003_user_profile.sql` adds institutional profile snapshots, avatars and follows.
`0012_tasks.sql` adds private account-owned planner tasks and their owner/order
index. These are forward-only additions; versions 0001–0003 remain unchanged.
`0004_community.sql` adds community and activity data. `0005_community_visibility.sql`
adds committed visibility revisions. `0006_community_notification_dedup.sql`
adds persistent per-event deduplication. `0007_messaging.sql` adds direct and group
conversations, memberships, history and media authorization. `0008_messaging_receipts.sql`
records delivery and reads for explicit message IDs. `0009_academic_spaces.sql`
adds the institutional catalog, academic conversations, announcement cursors,
study tools and reminders. `0010_platform_moderation.sql` adds restricted operator
commands and the administrative audit log. Apply them in order with the existing runner.

Run `npm run db:migrate` explicitly from the repository root with PostgreSQL 18
and migration-role credentials in the environment. Never run migrations implicitly
on HTTP startup. The runner creates only `public.schema_migrations` for tracking.

Do not apply a tracked migration manually through pgAdmin. Manually created tables
are invisible to `public.schema_migrations`, so the runner will treat their
migration as pending and fail when it tries to create them again. Use pgAdmin for
inspection and explicitly separate development seed data, not as an alternative
schema-migration mechanism.

The runner validates filenames, orders migrations numerically, and checks SHA-256
checksums against the applied history. Applied files must remain present and
unchanged. New versions must come after the entire applied history. Use a new
forward migration for corrections; there is no automatic down/reset command.

One connection and one transaction cover the advisory lock, tracking-table setup,
all pending SQL, and history inserts. A failure rolls back the whole pending batch;
another runner waits for the transaction-scoped lock, subject to the lock timeout.
Success is logged only after commit. Running again applies nothing already tracked.

If a local database predates migration tracking and already contains manually
created tables, preserve its data and stop before running more migrations. First
verify that every existing column, constraint and index matches the corresponding
immutable migration. Only after that verification may the existing version be
baselined in `public.schema_migrations` with the exact filename and SHA-256 checksum
computed by the repository's migration reader. This is a one-time recovery for an
existing local database, not the normal setup path and not permission to edit an
applied migration. Fresh databases must use `npm run db:migrate` from the start.

Migration SQL is trusted, reviewed repository code. Files must be transactional
PostgreSQL SQL: do not include transaction control (`BEGIN`, `COMMIT`, `ROLLBACK`),
psql commands, or commands prohibited inside transactions (such as
`CREATE INDEX CONCURRENTLY`). The runner does not parse or sandbox SQL. Keep new files
UTF-8 with LF endings so checksums remain stable. Original Tools checkpoint SQL
retains its exact applied bytes, including historical line endings, through
explicit Git attributes. Never normalize an already-applied migration. Authentication tables are
authorized by the complete authentication implementation task.

Use a schema-owning migration role and a separate runtime role with only the
permissions required by implemented features. The application does not create
databases, roles, or grants. Both commands use the same validated configuration;
override `PGUSER` and `PGPASSWORD` in the migration process, rather than committing
credentials. For a reviewed longer migration, raise `DB_STATEMENT_TIMEOUT_MS`
for that invocation (maximum 120000); do not disable timeouts.

- `0014_lost_found.sql`: private reports/uploads and transactional pending OSA events.
- `0015_calendar.sql`: published/private events, owner reminder opt-ins, trusted-operation audit and verified 2026-2027 date seed.
- `0016_scheduler.sql`: authoritative semester configuration, versioned academic caches and private proposals. No academic fixtures are seeded.

- `0017_academic_profile_cache.sql`: private per-profile academic results and synchronization time.

The Guide and AI foundation adds `0018`–`0021`. Install the PostgreSQL 18
pgvector binaries before running the migration batch. See the
[Guide and AI contract](../../docs/guide-ai-contract.md) for Windows setup,
backup verification and the explicit starter seed.

`0022_managed_media.sql` is the migration for optional
private object references and a lifecycle ledger for profile avatars, Notes,
Lost & Found and Marketplace. Existing inline payloads and HTTPS URLs satisfy
the new constraints. The migration does not rewrite rows or move files.

`0023_ai_spend_ledger.sql` is the migration for one application-wide
ledger for AI provider call reservations and settlements. Ledger rows are
independent of account and conversation deletion. Apply updated runtime grants
before selecting the PostgreSQL driver for the target.

`0024_campus_social.sql` adds campus sharing state and social map data.

`0025_demo_reservations.sql` adds the empty synthetic-account pool and
reservation history. Apply the updated runtime grants after the migration.
See [expo demo reservations](../../docs/demo-reservations.md) for deployment
and provisioning.

## Original Tools development database transition

Accepted migrations 0001–0011 are unchanged. Tools use 0012–0017. Before an
existing original Tools 0001–0009 database runs `npm run db:migrate`, stop its
API and make a private `pg_dump` backup. Use the normal migration command.
The runner recognizes only the exact checksum-verified original history, retained
in `database/legacy-tools/`. Within the migration transaction it archives the
original ledger and Tools tables in `tools_legacy_checkpoint`, preserves the
three genuinely shared applied rows, executes the accepted and new Tools SQL,
and copies the original data after comparing schema definitions and every row.
Profile academic cache values are preserved. Calendar seed UUIDs and deletions
are preserved. A mismatch rolls back the whole transition. The archive remains
as a recovery checkpoint; it is never used by the app. Do not relabel ledger
rows, remove the archive manually, disable checksums or reset the database.
Fresh and accepted Community databases follow the ordinary forward-only path.

The local PostgreSQL 18.6 regression fixture for the original Tools checkpoint currently rolls back on a note_attachment schema mismatch after the managed-media migration changes that table. Fresh installs and the accepted Community checkpoint pass the corresponding integration checks. Verify legacy compatibility on a disposable restore before attempting this transition on an existing original Tools database.
