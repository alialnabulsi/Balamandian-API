# Demo deployment on Render Free and Neon

For the Android expo website, see the [reservation rollout](demo-reservations.md#rollout-and-provisioning-handoff).
Apply migration 0025 and the updated runtime grants before rolling out the
backend revision. Keep `DEMO_ENABLED=false` through initial configuration and
enable it after the separate synthetic account seeding task and APK upload.

Use one Render Free Node Web Service, the dedicated Neon Free PostgreSQL 18.7
database in Frankfurt, and the existing private Cloudflare R2 Standard buckets.
Select Frankfurt for the Render service. Use the existing SIS HTTPS integration.
Render Free has 0.1 CPU, 512 MB RAM and an ephemeral filesystem. Keep demo
uploads small and stagger image processing. Check memory, Neon storage and
transfer usage, database connection waits and request latency before a live
demonstration. [Render Free](https://render.com/docs/free) · [Render compute plans](https://render.com/docs/compute-plans) · [Neon Free limits](https://neon.com/docs/introduction/plans)

## Configure the existing private media buckets

1. Confirm each existing staging or demo bucket uses **Standard** storage and
   the global S3 endpoint. Verify that public `r2.dev` URLs and public custom
   domains are disabled. Keep database and bucket pairs separate.
2. Use the existing bucket-specific **Object Read & Write** credentials.
   Put the S3 keys in Render as `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`.
   Use the Cloudflare account ID for `R2_ACCOUNT_ID` and the bucket name for
   `R2_BUCKET`. Use a default/global S3 endpoint bucket with this adapter.
3. Set `COMMUNITY_MEDIA_DRIVER=r2` on Render. Production defaults to R2
   and startup requires its credentials. The backend uses signed AWS SDK
   requests to `https://<account-id>.r2.cloudflarestorage.com`, region `auto`.
   Startup checks the bucket with a bounded HeadBucket request. Verify actual
   read, write, list and delete permissions with staging uploads. No bucket
   CORS settings are needed because Flutter requests media from the API.
4. Keep incomplete multipart expiration, if enabled. Retain published objects
   until the API authorizes deletion. Avoid age-based object expiration on
   `community/`, `academic/` and `managed/` because referenced objects can outlive an
   upload window. Back up objects privately alongside PostgreSQL. Do not share
   a bucket between databases or run orphan reconciliation against an old
   database during restore or cutover.

Community posts and stories, Messaging image attachments and group icons share
the existing authenticated media routes. Academic room resources use their
existing permission checks and storage metadata. Both can keep reading existing
PostgreSQL bytes. Community removes abandoned R2 derivatives through its database
reservations. Academic maintenance retries cleanup for expired records, and a
bounded sweep checks new `academic/staged/` keys older than 24 hours against all
database references before deleting unreferenced objects. For legacy
`academic/<UUID>` keys, reconcile inventory privately and review exact references
before deleting anything. Avatars, Notes, Lost & Found and managed Marketplace
images use the shared `managed/<UUID>` namespace. PostgreSQL tracks ownership,
payload checksums and lifecycle. Unreferenced attached objects are collected
after deletion or replacement. A staged object gets a 24-hour grace period
before collection. [Create a bucket](https://developers.cloudflare.com/r2/buckets/create-buckets/) · [Bucket-scoped credentials](https://developers.cloudflare.com/r2/api/tokens/) · [Lifecycle rules](https://developers.cloudflare.com/r2/buckets/object-lifecycles/)

## Initialize the dedicated Neon database

1. In the Neon **Connect** dialog select the dedicated Frankfurt demo project,
   writable branch, and intended database. Turn off **Connection pooling**.
   Use the direct `*.neon.tech` hostname for every API, migration and listener
   connection. The hostname must omit the `-pooler` suffix on the endpoint ID.
   The application consumes `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER` and
   `PGPASSWORD`. Split a supplied connection URI into these fields privately.
   PostgreSQL stays separate from the local API database and SIS.
2. Load the Neon owner credentials from a separate private environment into
   the operator process. Keep the local `.env` out of this process. Set
   `NODE_ENV=production` and `DB_SSL_MODE=verify-full` for Node. Set
   `PGSSLMODE=verify-full` and `PGSSLROOTCERT=system` (or an approved CA file)
   for PostgreSQL 18 `psql`. Confirm the direct Neon hostname and database
   against the Connect dialog before any writes. Check the verified TLS
   session, writable target, PostgreSQL 18.7, and empty application schema:

   ```sql
   SELECT current_database(), current_setting('server_version'),
          pg_is_in_recovery(), ssl, version AS tls_version
   FROM pg_stat_ssl WHERE pid = pg_backend_pid();
   SELECT to_regclass('public.schema_migrations') AS existing_ledger;
   SELECT schemaname, tablename FROM pg_tables
   WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
     AND schemaname !~ '^pg_';
   SELECT name, default_version, installed_version
   FROM pg_available_extensions WHERE name = 'vector';
   ```

3. Enable and verify pgvector as the owner, then run the approved migration
   files through the existing runner from the API root. Expect `vector`
   version 0.8.7 in `public`.

   ```sql
   CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public VERSION '0.8.7';
   SELECT extversion, extnamespace::regnamespace
   FROM pg_extension WHERE extname = 'vector';
   ```

   ```sh
   npm ci --include=dev
   npm run build
   node --enable-source-maps dist/scripts/migrate.js
   ```

4. Create the runtime login with **SQL** as the owner over verified TLS. Neon
   Console and API role creation grant `neon_superuser` by default. Generate
   and retain the runtime password in a separate private environment file.
   Use a private client that binds the value into a transaction-local setting,
   then uses `format(..., %L)` in a `DO` block to supply it to the role DDL.
   Keep the value out of shell history, terminal output, and client logs.
   The Neon endpoint rejected a client-generated SCRAM verifier at commit.
   The parameter-bound workflow below succeeded with the checked-in grants.

   ```sql
   -- Within the owner's transaction, bind $1 through the private client.
   SELECT length(set_config('balamandian.runtime_password', $1, true));
   DO $role$
   BEGIN
     EXECUTE format(
       'CREATE ROLE balamandian_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L',
       current_setting('balamandian.runtime_password')
     );
   END;
   $role$;
   SELECT length(set_config('balamandian.runtime_password', '', true));
   ```

   Commit the role creation before applying the grants in a separate session.

   ```sh
   psql -X -w -v ON_ERROR_STOP=1 -f database/roles/production-runtime.sql
   node --enable-source-maps dist/scripts/migrate.js
   ```

   Apply the runtime grants from the same release once all its approved
   migrations are in place. The repeat migration command must report zero applied. Use the runtime
   account and separate password on the web service. Verify that the runtime
   login has no `neon_superuser` membership, migration-ledger writes, database
   or schema creation privileges, or moderation access. Retain the owner
   credentials for controlled migration and content jobs.

5. Verify notifications over two direct connections as the runtime role.
   In one session run `LISTEN balamandian_demo_probe;`. In the other run
   `SELECT pg_notify('balamandian_demo_probe', 'ok');` and confirm that the
   listener receives the event. Use `SELECT 1;` in the listener to surface
   pending notifications when using interactive `psql`. Close both sessions.
   The Neon transaction pooler lacks persistent `LISTEN` support.

[Neon TLS](https://neon.com/docs/connect/connect-securely) · [Neon roles](https://neon.com/docs/manage/roles#manage-roles-with-sql) · [Neon pgvector](https://neon.com/docs/extensions/pgvector) · [Neon pooling](https://neon.com/docs/connect/connection-pooling)

## Content publication gates

Use a fresh database. The migrations supply the existing calendar and other
schema-owned baseline rows. Leave private local data, development fixtures,
Guide publication and OpenAI jobs outside the demo database initialization.
Import only approved production dataset files in an operator run. The Phase 6B
release approval on November 30, 2026 covers the sealed publication bundle after
the source, integrity and recovery checks. Use the migration/content role. The
eight starter revisions require separate approval.

```sh
node dist/scripts/import-guide.js --validate --manifest data/guide/phase6b/publication-manifest.json
node dist/scripts/seed-guide.js # optional approved starter history
node dist/scripts/import-guide.js --import --manifest data/guide/phase6b/publication-manifest.json
node dist/scripts/index-guide.js index
node dist/scripts/index-guide.js status
npm run academic:sync
```

Run academic sync after verifying the existing SIS HTTPS catalog. Use the
operator's SIS credentials in the job environment. The initial Guide index
prepares lexical data without provider calls. After separate paid indexing
approval, supply `OPENAI_API_KEY` privately to the content operator process and run:

```sh
node dist/scripts/index-guide.js index --live
node dist/scripts/index-guide.js status
```

Budget semantic indexing separately. The live assistant's spending ledger
covers its own provider calls. The Guide and AI contract controls publication,
history and allowed corpus inputs. Use approved Marketplace content and retain
currently supported HTTPS image URLs. [Guide and AI contract](guide-ai-contract.md) · [Phase 6B release record](../data/guide/phase6b/editorial/release-approval.json)

## Configure the Render web service

| Render setting        | Value                                                                                                                                                                                                                                                                |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Service runtime       | Render Free Node Web Service in Frankfurt, repository root, approved release branch or pinned release commit                                                                                                                                                         |
| Node / npm            | Set the Render build settings `NODE_VERSION=24.22.2` and `SKIP_INSTALL_DEPS=true`. Use the explicit build command below. Verify `npm --version` satisfies `>=11.19.1 <12`.                                                                                           |
| Build                 | `npm ci --include=dev && npm run build`                                                                                                                                                                                                                              |
| Start                 | `npm start`                                                                                                                                                                                                                                                          |
| Health Check Path     | `/health` for Render liveness. Run `/ready` as a separate demo preflight.                                                                                                                                                                                            |
| Exposed host and port | `HOST=0.0.0.0`. Render supplies `PORT` and runtime `NODE_ENV=production`.                                                                                                                                                                                            |
| Ingress               | `TRUST_PROXY_HOPS=1` on the verified single-ingress route; no bypass to the application socket                                                                                                                                                                       |
| Database              | Direct Neon `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER=balamandian_runtime`, `PGPASSWORD`, `DB_SSL_MODE=verify-full`; optional `DB_TLS_CA_PEM` for a trusted custom CA                                                                                                |
| Pool tuning           | Start with `DB_POOL_MAX=5`; optional `DB_CONNECTION_TIMEOUT_MS`, `DB_STATEMENT_TIMEOUT_MS`. Allow one extra direct LISTEN connection per instance and overlap during replacement.                                                                                    |
| Auth and email        | `SIS_BASE_URL`, `SIS_SERVICE_API_KEY`, `OTP_SECRET`, `RESEND_API_KEY`, `RESEND_FROM_EMAIL`. Optional `SIS_TIMEOUT_MS`, `RESEND_TIMEOUT_MS`, `SESSION_LIFETIME_SECONDS`. Verify the Resend sender domain.                                                             |
| R2                    | `COMMUNITY_MEDIA_DRIVER=r2` plus the four Cloudflare variables above                                                                                                                                                                                                 |
| Marketplace links     | When R2 is configured, set `MARKETPLACE_MEDIA_ORIGIN` to the same HTTPS origin as Flutter's `API_BASE_URL` and `MARKETPLACE_MEDIA_SIGNING_KEY` to an independently generated 32-byte key encoded as hex. Exclude signed URL query strings from logs and cache rules. |
| Optional features     | `VOICE_ICE_URLS` and `VOICE_TURN_SECRET` for a separate TURN relay. The initial release profile keeps live AI off.                                                                                                                                                   |

### Render environment template

Copy this block into a private dotenv file and replace each angle bracket
placeholder on active assignments. In Render use **Environment → Add variable →
Import from .env** and choose **Save only** while preparing the release. Set
the two platform build settings above separately. Render supplies `RENDER=true`,
`PORT=10000` and runtime `NODE_ENV=production` by default. Generate separate
random hex secrets for OTP and signed Marketplace links. [Application template](../.env.example) · [Render environment settings](https://render.com/docs/configure-environment-variables)

```dotenv
HOST=0.0.0.0
TRUST_PROXY_HOPS=1

PGHOST=<direct-frankfurt-neon-host>
PGPORT=5432
PGDATABASE=neondb
PGUSER=balamandian_runtime
PGPASSWORD=<private-runtime-password>
DB_SSL_MODE=verify-full
# DB_TLS_CA_PEM=<trusted-multiline-ca-pem-if-required>
DB_POOL_MAX=5
DB_CONNECTION_TIMEOUT_MS=10000
DB_STATEMENT_TIMEOUT_MS=10000

OTP_SECRET=<independent-32-byte-hex-secret>
SESSION_LIFETIME_SECONDS=604800
SIS_BASE_URL=https://<existing-sis-host>
SIS_SERVICE_API_KEY=<private-sis-service-key>
SIS_TIMEOUT_MS=5000
RESEND_API_KEY=<private-resend-sending-key>
RESEND_FROM_EMAIL=<verified-sender-address>
RESEND_TIMEOUT_MS=5000

COMMUNITY_MEDIA_DRIVER=r2
R2_ACCOUNT_ID=<cloudflare-account-id>
R2_BUCKET=<private-standard-bucket-name>
R2_ACCESS_KEY_ID=<bucket-scoped-s3-access-id>
R2_SECRET_ACCESS_KEY=<private-bucket-scoped-s3-secret>
MARKETPLACE_MEDIA_ORIGIN=https://<render-service-host>
MARKETPLACE_MEDIA_SIGNING_KEY=<separate-32-byte-hex-secret>

AI_LIVE_ENABLED=false
# OPENAI_API_KEY=<private-openai-key-after-paid-approval>
AI_GENERATION_MODEL=gpt-6.1-terra
AI_GENERATION_REASONING=medium
AI_GENERATION_INPUT_TOKENS=6000
AI_GENERATION_OUTPUT_TOKENS=800
AI_GENERATION_DEADLINE_MS=45000
AI_GENERATION_CONCURRENCY=1
AI_EMBEDDING_TIMEOUT_MS=15000
AI_SPEND_LEDGER_DRIVER=postgres
AI_REQUESTS_PER_MINUTE=5
AI_REQUESTS_PER_DAY=100
AI_DAILY_SPEND_MICROUSD=1500000
AI_CUMULATIVE_SPEND_MICROUSD=2000000
AI_CUMULATIVE_PROVIDER_CALLS=200
AI_CUMULATIVE_INPUT_TOKENS=8000000
AI_CUMULATIVE_OUTPUT_TOKENS=80000

# VOICE_ICE_URLS=stun:<stun-host>:3478,turns:<turn-host>:5349?transport=tcp
# VOICE_TURN_SECRET=<private-turn-relay-secret-if-used>
# TOOLS_SUPER_ADMIN_IDS=<approved-app-user-uuid>
# TOOLS_OSA_REVIEWER_IDS=<approved-osa-reviewer-app-user-uuid>
```

The proposed live demo caps are USD 1.50 per UTC day and USD 2 over the
authorization's lifetime. The 200 combined reservations allow at most 100
generation calls because each generation follows a query embedding. Leave live
AI off until paid use and the spending authorization are approved.

### Optional configuration

For local development, the HTTP bind defaults to `127.0.0.1:3000`. Set
`HOST` to a reachable IP if a physical device needs access. Set `PORT` only
for a custom HTTP port outside Render, from 1 to 65535. PostgreSQL defaults
to port 5432. The existing local setup uses `PGPORT=5433`.

| Setting                                                                           | Default and supported values                                                                                                      |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `SESSION_LIFETIME_SECONDS`                                                        | 604800 seconds. Integer 1–2592000.                                                                                                |
| `DB_TLS_CA_PEM`                                                                   | Node trust store by default. Optional multiline trusted CA PEM with verified TLS.                                                 |
| `DB_POOL_MAX`                                                                     | 5 pooled connections. Integer 1–20. The notification listener uses a separate connection.                                         |
| `DB_CONNECTION_TIMEOUT_MS`                                                        | 5000 ms by default. Integer 1–30000. The Render profile uses 10000 for Neon cold starts.                                          |
| `DB_STATEMENT_TIMEOUT_MS`                                                         | 10000 ms. Integer 1–120000. Client query timeout is 1000 ms higher.                                                               |
| `SIS_TIMEOUT_MS`, `RESEND_TIMEOUT_MS`                                             | 5000 ms each. Integers 1–15000. Include response body consumption.                                                                |
| `AI_GENERATION_INPUT_TOKENS`, `AI_GENERATION_OUTPUT_TOKENS`                       | Defaults 6000 and 1200 tokens. Integers 2048–6000 and 64–1600 respectively. The hosted example explicitly sets 800 output tokens. |
| `AI_GENERATION_DEADLINE_MS`                                                       | 45000 ms. Integer 1000–45000.                                                                                                     |
| `AI_EMBEDDING_TIMEOUT_MS`                                                         | 15000 ms per request. Integer 1–30000.                                                                                            |
| `AI_EMBEDDING_BATCH_SIZE`, `AI_EMBEDDING_CONCURRENCY`, `AI_EMBEDDING_MAX_RETRIES` | Indexer defaults 16, 2 and 2. Ranges 1–64, 1–8 and 0–3. The live Assistant uses one input per call and zero adapter retries.      |

Use the AI budget and voice references for runtime defaults, accepted model
and reasoning values, and relay setup. Admin allowlists accept comma-separated
app-user UUIDs and grant no access when omitted. [AI settings](ai-knowledge-stage-2.md#private-configuration) · [Voice calls](voice-calls.md)

Use Render's HTTPS service domain or an approved custom domain. Deploy staging
first with the restricted role. Check the same login rate-limit bucket still
applies when an incoming request adds fake prefixes to `X-Forwarded-For`, and
verify different client IPs get independent buckets. The code uses only one
trusted hop and groups IPv6 clients by /64. Keep the direct database endpoint
for `LISTEN`. Session lifetime, review and other unrelated application contracts
carry forward. [Render web service](https://render.com/docs/web-services) · [Render health checks](https://render.com/docs/health-checks) · [Express proxy trust](https://expressjs.com/en/guide/behind-proxies/)

Render Free idles after 15 minutes without inbound traffic and can take about
a minute to resume. Neon Free suspends inactive computes after five minutes.
A suspended or restarted compute can invalidate the listener session. The
API reconnects and readers use durable inbox snapshots to recover state.
The API maintenance timers issue queries while the service is active, which
can keep Neon active. Keep Render probing `/health` so probes do not query
Neon on every check. Before the demo, allow the service to wake and confirm
`/ready` returns 200. A readiness query has a two-second response deadline
and can time out during Neon wake-up. If startup connections time out in
staging, try `DB_CONNECTION_TIMEOUT_MS=10000` and repeat the cold-start check.
Monitor Neon Free compute, storage and transfer quotas. [Render cold starts](https://render.com/docs/free#spinning-down-on-idle) · [Neon scale to zero](https://neon.com/docs/introduction/scale-to-zero)

Confirm SIGTERM drains HTTP and pending maintenance within the configured grace,
and validate listener reconnect, SIS/OTP, R2 mixed reads/writes, an unauthorized
read, expiry and an item deletion on staging. Verify Linux sharp loads from the
lockfile and check Neon recovery for the demo project. Use the stable HTTPS
origin for Flutter's `API_BASE_URL`. [Voice](voice-calls.md)

## Durable AI spending on the free stack

The November 30, 2026 release approval establishes an independent demo
authorization on the dedicated Neon production database. Its cumulative limit
is USD 2 and 200 combined provider-call reservations. The new authorization
starts with the verified empty hosted ledger. Retain the existing local file
journal and its history under the previous authorization. Guide semantic
indexing has a separate approval and its usage is outside the live demo ledger.

Keep `AI_LIVE_ENABLED=false` until paid live use is approved. Initialize the
PostgreSQL ledger with `0023_ai_spend_ledger.sql` as the Neon owner and reapply
`database/roles/production-runtime.sql`. The web role can read accounting fields
and add reservations. A restricted function accepts a one-time receipt with the
original per-call proof and permits an identical retry. Runtime has no direct
update, delete or truncate privileges. An unresolved call retains its full
reservation if the process exits. Verify these grants before enabling live AI.

For the separately approved live configuration on Render Free, set
`AI_SPEND_LEDGER_DRIVER=postgres`, `AI_LIVE_ENABLED=true` and the backend-only
`OPENAI_API_KEY`. The PostgreSQL driver needs no `AI_SPEND_LEDGER_PATH`. Keep
the existing authorized `AI_*` request, concurrency, token and spending
limits. Check startup, a restart, and an unavailable-ledger failure with mocked
provider calls in staging before paid use. The service awaits a committed
reservation before each OpenAI call and refuses to dispatch when the ledger
is unavailable.

Use one ledger per spending authorization. An empty PostgreSQL table does not
carry forward the charge history of a local file journal. If the same budget
will carry over, stop dispatch and reconcile its prior reservations and
settlements before enabling the new backend. Do not switch to an empty ledger
as a fallback. Local development keeps the default `file` driver and its
existing absolute `AI_SPEND_LEDGER_PATH`. [Render Free filesystem](https://render.com/docs/free) · [AI accounting and limits](ai-knowledge-stage-2.md)

## Preserve or migrate older media

Mixed storage is the default retention path when switching to R2. For a rollback
of new writes, set `COMMUNITY_MEDIA_DRIVER=postgres` and keep the original
bucket settings for existing object reads and cleanup.

An optional data conversion needs separate approval and a tested operator
procedure. Back up PostgreSQL and R2. Pause writes, cleanup and traffic while
converting a reviewed batch. For Community keep each original media UUID and
copy both normalized variants to `community/<id>/image.webp` and
`community/<id>/preview.webp`. Verify the byte length and digest of both
objects before changing `provider` to `r2` and clearing inline columns together
in one row update against the expected original values. For academic documents,
copy the verified bytes to a unique non-staged `academic/<UUID>` key, then set
`file_key` and clear `file_data` together after checking its digest and the
expected row. Test as an allowed member and another account. Retain the old
backup until cutover and recovery are verified. Stop on any conflict, and
reconcile uploaded keys before any retry or rollback.

For avatars, Notes and Lost & Found, retain inline bytes by default. A future
approved bulk conversion must create the reservation, copy and verify the
object, then attach it and clear the inline payload atomically while retaining
the feature ID. Keep the current API release after switching new writes back
to PostgreSQL so existing R2 rows remain readable. Existing Marketplace HTTPS
URLs can stay in place until an authorized operator replaces each one.

## Publish Marketplace images

Use the private content job with R2 configured, and a scoped DB login with the
necessary metadata and object lifecycle privileges. The web runtime does not
have permission to upload or replace catalog images. Provide an approved
JPEG, PNG or WebP file. The job verifies and normalizes it using the existing
image limits, and publishes metadata only after the upload succeeds.

```sh
node dist/scripts/marketplace-media.js put cover <place-uuid> <image-file>
node dist/scripts/marketplace-media.js put gallery <image-uuid> <image-file> <place-uuid> <sort-order>
node dist/scripts/marketplace-media.js put post <post-uuid> <image-file>
node dist/scripts/marketplace-media.js remove <cover-or-gallery-or-post> <record-uuid>
```

Managed images use five-minute session-bound signed API URLs. Downloads check
current visibility and session status. Flutter refreshes an expired link once
through authenticated Marketplace; other loading failures keep the existing
placeholder. A signed URL is a short-lived bearer capability. Disable caching
of the download path and avoid sharing or recording URLs containing signatures.
Rotate the signing key across the service instances together. Existing issued
links will need fresh Marketplace metadata if the signing key changes.

## Implementation files

- Hosting, TLS, health and lifecycle use `src/config/database.ts`,
  `src/config/server.ts`, `src/shared/database/pool.ts`,
  `src/shared/database/migrations.ts`, `src/app.ts` and `src/server.ts`.
  Authentication IP buckets are in `src/modules/auth/auth.middleware.ts`.
- Storage changes are in `src/integrations/storage/r2.ts`,
  `src/modules/community/community.media.ts` and
  `src/modules/academic/academic.items.ts`. Managed media adds
  `src/shared/managed-media.ts`, `database/migrations/0022_managed_media.sql`,
  the Profile, Notes, Lost & Found and Marketplace integrations, and
  `src/scripts/marketplace-media.ts`.
- Deployment inputs are `.env.example`, `README.md`, this runbook and
  `database/roles/production-runtime.sql`. The production grants are run
  separately from the immutable SQL migrations.
- Focused coverage is in `test/production.test.js` and
  `test/media-storage.test.js` plus
  `test/integration/managed-media.test.js` for the isolated upgrade.
