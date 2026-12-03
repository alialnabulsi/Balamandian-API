# Local PostgreSQL and verification

Use Node.js 24.22.2, npm 11.19.1 and a dedicated PostgreSQL 18 database with pgvector installed. The API reads the explicit PGHOST, PGPORT, PGDATABASE, PGUSER and PGPASSWORD settings. Match PGPORT to the local database listener and use an ignored .env file. DATABASE_URL is outside this service's configuration interface. [Environment template](../.env.example)

## Migrations

```sh
npm run db:migrate
```

This builds and runs the existing explicit SQL runner using private configuration,
never during server startup. `0001_authentication.sql` creates `app_user`,
`pending_registration` and `app_session`. The foundation already owns
`schema_migrations`. Never edit applied SQL; use forward migrations.

`0002_marketplace.sql` and `0003_user_profile.sql` follow authentication in the same
runner. Profile migration/synchronization and local execution evidence are in
[the profile report](profile.md). No reset or SIS database change is required.

Read-only verification through your existing psql connection:

```sql
SELECT current_database(), current_user, current_setting('server_version'), inet_server_port();
SELECT version, name, checksum, applied_at FROM public.schema_migrations ORDER BY version;
SELECT schemaname, tablename, tableowner FROM pg_tables WHERE schemaname = 'public';
```

Runtime needs SELECT/INSERT/UPDATE on the three authentication tables; UUID
defaults need no sequence grants. Production needs separate schema-owning
migration and restricted runtime roles. The current local `postgres` configuration
is not a production permission model. No roles/grants are changed here.

## Isolated tests

```sh
npm run check
npm test
node --env-file-if-exists=.env --test test/integration/*.test.js
```

The final command reuses the build. Alternatively use `npm run test:integration`.
PostgreSQL 18 credentials need CREATE DATABASE permission. Tests create a new
`balamandian_auth_<32-hex-character-uuid>_test` database, validate its name and
connection, apply migrations and run fixtures only there, then drop exactly that
generated database. No existing database is reset; no roles are created. Private
process credential overrides may be used. A forced kill can leave the generated
database for deliberate manual cleanup.

SIS/email are mocked, identities fictional, and no real email or deployed SIS
request occurs. Server startup separately needs complete SIS/OTP/Resend settings.
