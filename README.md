# Balamandian Application API

Balamandian-API is the application backend for the Balamandian Android app and Expo website. It is an Express 5 modular monolith written in strict TypeScript using Node.js 24 and ESM. PostgreSQL 18 stores application data. University Guide content, AI conversations, the pgvector knowledge index and the durable AI spending ledger share that application database.

[Backend and integration architecture](docs/architecture/README.md) · [Technical documentation](docs/README.md)

## Services and boundaries

| Area                                                                                                  | Responsibilities                                                                                                                                                                                                                                            |
| ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Authentication and profiles](docs/authentication.md)                                                 | Verify institutional credentials through SIS-API, deliver registration codes through Resend and own application accounts, profiles and bearer sessions.                                                                                                     |
| [Community](docs/community.md), [messaging](docs/messaging.md) and [voice calls](docs/voice-calls.md) | Apply visibility and membership policies. Persist messages, receipts, Activity events and call metadata. PostgreSQL wake-ups support bounded HTTP synchronization. The API signals WebRTC calls and audio travels between clients, optionally through TURN. |
| [University Guide and AI Assistant](docs/guide-ai-contract.md)                                        | Store curated revisions and source provenance, retrieve eligible Guide evidence, and return grounded local replies or conditionally stream provider responses. Live OpenAI calls are subject to request, token and spending gates.                          |
| [Marketplace](docs/marketplace.md), [campus tools](docs/README.md#campus-and-academics) and academics | Serve the campus directory and member tools. Read institutional catalog and records through authenticated SIS HTTP and store app-owned caches, preferences and draft schedules.                                                                             |
| [Managed media](docs/README.md#media-and-deployment)                                                  | Validate uploads and authorize reads by feature. Local PostgreSQL storage and private Cloudflare R2 are supported. Hosted object URLs are authorized and short-lived where used.                                                                            |
| [Expo reservations](docs/demo-reservations.md)                                                        | Allocate eligible synthetic accounts to browser visitors for five minutes, recover reservation state, consume a reservation at first login and authorize signed APK downloads from private R2.                                                              |

SIS-API alone accesses institutional PostgreSQL. The application API derives the institutional user ID from the verified application session and uses a private service bearer to read SIS data. Browser and Flutter clients use the application API as their boundary. [SIS integration contract](docs/sis-tools-contract.md)

## Repository layout

| Path                                                                  | Responsibility                                                                                    |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| [src/modules/](src/modules/)                                          | Feature routes, services, repositories, policy and composition.                                   |
| [src/integrations/](src/integrations/) and [src/shared/](src/shared/) | SIS, email, AI and storage adapters, plus shared HTTP, media and database infrastructure.         |
| [src/scripts/](src/scripts/)                                          | Explicit migration, Guide publication, indexing, academic sync and Expo operator commands.        |
| [database/](database/) and [data/](data/)                             | Ordered migrations, runtime grants, legacy recovery SQL, seed inputs and versioned Guide content. |
| [docs/](docs/) and [test/](test/)                                     | Technical contracts, runbooks, unit, integration and local verification suites.                   |

## Local setup

Use Node.js 24.22.2, npm 11.19.1 and a dedicated PostgreSQL 18 database with the pgvector extension available. For identity workflows, configure an isolated SIS instance and the same service bearer on both backends.

1. Install the locked dependencies with `npm ci`.
2. Copy [the environment template](.env.example) to an ignored `.env`. Use your local database host, port, database, role and password in the `PG*` variables. Set `SIS_BASE_URL` to the SIS origin and `SIS_SERVICE_API_KEY` to the local service key. Provide a private, random 32-byte hex `OTP_SECRET` and the configured Resend sender and service key. Leave optional live AI, Expo and R2 integrations disabled for basic local work.
3. Run the commands below against the dedicated local database. Use a schema owner for migrations. Start the API with the credentials intended for that environment.

```sh
npm run db:migrate
npm start
```

`db:migrate` compiles the server and runs the tracked SQL in order. Subsequent edits can be compiled and restarted with `npm run dev`. `GET /health` checks liveness and `GET /ready` checks database connectivity in the running service. [Local database setup](docs/local-database-setup.md) · [Migration history](database/migrations/README.md)

```sh
npm run check
npm run build
npm test
```

`npm run test:integration` requires a disposable PostgreSQL environment. Some suites require their own explicitly named scratch database or flags. [Verification setup](docs/local-database-setup.md)

## Deployment and limits

The original Tools checkpoint upgrade currently fails the managed-media schema comparison in the local regression suite. Fresh installs and the accepted Community checkpoint follow the verified forward path. [Migration history](database/migrations/README.md#original-tools-development-database-transition)

The [deployment runbook](docs/production-deployment.md) describes the Render service backed by Neon PostgreSQL and private Cloudflare R2. Build with `npm ci` and `npm run build` and start the compiled service with `npm start`. Apply reviewed migrations separately and use a restricted PostgreSQL runtime role. Server startup validates configuration and, in production, checks migration history and runtime privileges.

- Some rate limits and transient coordination are process-local. Multi-instance operation requires shared coordination.
- In-app notifications depend on client synchronization. The backend has no remote push transport.
- Guide coverage follows curated publication and indexing. Provider-backed AI requires valid private configuration and budget availability.
- Expo downloads require private object configuration and an operator-supplied signed APK.

## Related repositories

[Balamandian Android App](https://github.com/alialnabulsi/Balamandian) · [SIS-API](https://github.com/alialnabulsi/SIS-API) · [Balamandian Expo Website](https://github.com/mohamadAbouNaasse-cs/Balamandian-Webpage)
