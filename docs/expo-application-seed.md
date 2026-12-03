# Expo application seed

The CLI uses the encrypted SIS member export and checks all 236 identities against the active SIS member HTTP endpoint. It creates a verified, active app account for each member, using a stable UUID and an Expo username. The institutional roles remain student (200), instructor (20), advisor (8) and staff (8) in the app profile. These profiles confer no platform administration privileges. The app continues to authenticate against SIS. The CLI sends no OTP mail.

The demo pool accepts exactly the 150 manifest-designated trial students. A fresh pool is populated in SIS ID order through the existing FIFO sequence. On a later run, existing queue positions and credentials are preserved and missing entries are appended in SIS ID order. The CLI verifies previously encrypted entries with the supplied key and stops on an unexpected pool entry or account collision. Trial instructors, advisors and staff are reserved for manual demonstration. The SIS operator manifest and its key should stay with the operator. If an administrative-role identity is needed for a demonstration, use a separate reviewed provisioning procedure for a named account and the existing application administrator authorization process independently of its SIS role.

## Public content

The supplied inventory produces 52 Community posts, 156 comments, 312 reactions, 350 follows and 20 stories. The five synthetic Marketplace places include 40 ratings and five news posts. Ten discoverable study rooms hold 120 messages, 50 academic items and 20 downloadable text resources. The fixture's three departments add three channels and 18 messages. Existing active department channels retain their content and take precedence. Visitors can discover and join the academic spaces from their own account. No trial account is added to a conversation or assigned fabricated private activity. Private group chats, visitor-authored content, reports, Lost & Found submissions, and operational or moderation history are outside the seed.

The CLI uses the existing catalog sync against SIS HTTP for departments, courses and relationships. The app continues to fetch grades, enrollments and semester snapshots through its existing SIS adapters. Scheduler planning requires the existing trusted application registration-window configuration for the chosen term. The seed does not supply official dates, grades or enrollments.

## Media

The inspected collection contains 30 illustrated avatars, 13 Community photos and five Marketplace photos. Existing normalizers validate and re-encode the images to WebP, strip metadata and deduplicate identical normalized sources. A full run plans 101 private object writes. This comprises 30 avatars, five covers and the original and preview for each of 13 photo posts and 20 stories. Community media uses the established per-publication keys and attachment authorization, so each story and post retains its own object pair even when sharing a source photo. The five Marketplace covers and the avatars use the managed-media store. The application serves its ordinary protected media URLs after the local image files are removed.

The CLI commits the account and media reservations first, then publishes catalog, content and demo queue in a second transaction. Each R2 upload has a durable reservation. A partial write can be retried using the same key, and an existing object's checksum is verified before it is reused. If the second phase fails, its database writes roll back while the account and staged media reservations remain tracked for retry or existing cleanup. The Git-ignored media inventory lives at .expo-private/media-<hex-encoded-database-name>.json and contains object keys, SHA-256 digests, sizes, owners and intended references. It carries no account credentials. Use the R2 bucket assigned to the target application database.

The default story batch is opening. Re-running the same batch preserves its original timestamps. After expiry, set EXPO_STORY_BATCH to a new lowercase identifier such as expo-day-2 and run the same dry run and apply commands while the source images are accessible. Only new stories use the new batch identifier. The ordinary story lifecycle handles expired media.

## Manually run against production

Use the approved application PostgreSQL target, verified TLS and the seeding database permissions. The CLI uses the existing PGHOST, PGPORT, PGDATABASE, PGUSER and PGPASSWORD variables and accepts DB_SSL_MODE and DB_TLS_CA_PEM as documented for the application. The existing SIS_BASE_URL, SIS_SERVICE_API_KEY and optional SIS_TIMEOUT_MS configure institutional reads. Use COMMUNITY_MEDIA_DRIVER=r2 and the existing R2_ACCOUNT_ID, R2_BUCKET, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY for the private bucket. Supply credentials through the deployment secret store or a private session. The defaults for EXPO_MEMBER_MANIFEST and EXPO_MEDIA_ROOT point to the sibling SIS checkout and Expo collection respectively.

Run these commands from PowerShell after loading the database, SIS and R2 configuration. Reuse the existing Render demo encryption key. The member key prompt expects the derived base64url manifest key from the SIS handoff.

```powershell
Set-Location 'C:\Users\user\Desktop\Projects\Balamandian-API'
$env:NODE_ENV = 'production'
$env:DEMO_ENABLED = 'false'
$env:COMMUNITY_MEDIA_DRIVER = 'r2'
$env:DB_SSL_MODE = 'verify-full'
$env:EXPO_SEED_CONFIRM = Read-Host 'Exact application database name'
$env:EXPO_MEMBER_MANIFEST_KEY = [System.Net.NetworkCredential]::new('', (Read-Host 'Derived SIS member manifest key' -AsSecureString)).Password
$env:DEMO_CREDENTIALS_KEY = [System.Net.NetworkCredential]::new('', (Read-Host 'Existing Render demo encryption key' -AsSecureString)).Password
npm run build
if ($LASTEXITCODE -ne 0) { throw 'Build failed' }
npm run seed:expo -- --dry-run
if ($LASTEXITCODE -ne 0) { throw 'Expo dry run failed' }
npm run seed:expo -- --apply
if ($LASTEXITCODE -ne 0) { throw 'Expo apply failed' }
```

Dry run checks SIS, the private bucket, local images and database constraints. It rolls back database changes and sends no object uploads. Keep the hosted reservation flag disabled throughout this procedure.

The focused test uses EXPO_APP_TEST_URL for an empty migrated loopback database named expo_app_fixture, EXPO_SIS_TEST_URL for the isolated seeded SIS database, and EXPO_FIXTURE_MANIFEST and EXPO_FIXTURE_MEMBER_KEY for its encrypted export. From this repository, run node --test test/expo-seed.test.js after building. Its storage adapter simulates a partial upload and checks that the retry reuses the stored object.
