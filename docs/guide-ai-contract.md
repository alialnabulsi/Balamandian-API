# Guide and AI Assistant foundation contract

Balamandian-API is the only Guide and AI endpoint for Flutter. It owns application storage in `public` and will broker OpenAI for AI. The shared corpus is verified, public university material. Private SIS records, Community and Messaging content, and conversation history never enter the corpus. PostgreSQL is the authoritative conversation store. Use the existing bearer session and the internal UUID `app_user.id` for ownership.

The foundation supplies the database schema, starter seed, reference types and optional composition slots. The REST and SSE wire contracts below are for the feature branches. Both API routers are absent by default, and Flutter still shows the existing Guide and AI placeholders.

## Local setup

Use the installed PostgreSQL 18 server on `127.0.0.1:5433`, Node 24 and the existing ignored API `.env`. The API stays on port 3000 and Flutter uses the existing ignored `dev-config.json`. PostgreSQL 17 on port 5432 belongs to a separate installation.

Install the Windows binaries once per PostgreSQL 18 installation. Use the existing Visual Studio C++ Build Tools with an x64 Windows SDK. If `corecrt.h` is missing, open Visual Studio Installer, modify Build Tools, and add the Windows 10 or 11 SDK under Individual Components. Open **x64 Native Tools Command Prompt** as administrator. Use the `PGROOT` of the service on 5433. The pinned upstream tag for local development is `v0.8.7`, commit `f37c13f68b57d2c3472b2214fbcff699d6d34876`.

```cmd
set "PGROOT=C:\Program Files\PostgreSQL\18"
cd /d "%TEMP%"
git clone --depth 1 --branch v0.8.7 https://github.com/pgvector/pgvector.git balamandian-pgvector-v0.8.7
cd balamandian-pgvector-v0.8.7
git rev-parse HEAD
```

Compare the commit with the pin above, then build and install from the same directory.

```cmd
nmake /F Makefile.win
nmake /F Makefile.win install
```

Open a new connection to the application database using your local migration role. Replace `postgres` in this example if your role differs. The catalog must show PostgreSQL 18, port 5433, and `vector` with default version `0.8.7` before migration. An empty `installed_version` on a clean database is expected because `0020` enables it.

```powershell
& 'C:\Program Files\PostgreSQL\18\bin\psql.exe' -X -h 127.0.0.1 -p 5433 -U postgres -d balamandian -c "SELECT current_database(), current_setting('server_version'), inet_server_port();" -c "SELECT name, default_version, installed_version FROM pg_available_extensions WHERE name = 'vector';"
```

Before upgrading a retained database, take a private `pg_dump --format=custom` archive using PostgreSQL 18. Inspect its table of contents with `pg_restore --list` and verify recovery by restoring to an isolated database using `pg_restore --exit-on-error`. Keep the backup outside Git. Use the existing migration command and a migration-authorized connection. From the API root, run the starter seed explicitly after migration.

```powershell
npm run db:migrate
npm run guide:seed
npm run guide:seed
```

On a clean migrated database the seed inserts eight verified revisions on the first run and zero on the next. Check the installed extension and the exact-cosine operator using the same `psql` connection.

```sql
SELECT extversion, extnamespace::regnamespace AS schema FROM pg_extension WHERE extname = 'vector';
SELECT vector_dims('[1,0]'::vector), '[1,0]'::vector <=> '[0,1]'::vector AS cosine_distance;
SELECT locale, count(*) FROM public.guide_published_article GROUP BY locale ORDER BY locale;
```

Expect `public`, dimension `2`, cosine distance `1`, and starter counts `ar=1`, `en=7`. The seed only reads local files and PostgreSQL. The migration role and seed process use the existing private environment. OpenAI credentials and network access are unnecessary for this setup. [Pinned pgvector release and Windows instructions](https://github.com/pgvector/pgvector/blob/f37c13f68b57d2c3472b2214fbcff699d6d34876/README.md#windows) · [PostgreSQL backup and restore](https://www.postgresql.org/docs/18/backup-dump.html)

## Migration and data relationships

The existing runner applies the pending batch transactionally under its advisory lock. Keep `0001`–`0017` byte-for-byte, including historical line endings. `0020` expects a relocatable `vector` extension in `public` at version 0.8.1 or later. A managed provider can enable it with an administrator before the runner if the migration role lacks extension creation privileges. The existing runner recognizes an already-enabled extension through the same migration. Application startup stays separate from migration and seeding.

| Migration                     | Relations and rules                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0018_guide_knowledge.sql`    | `guide_section` has a UUID, immutable slug, optional parent, depth, JSON labels and sort order. The deferred parent FK requires a parent exactly one level higher, so a cycle cannot commit. Reparent in one transaction and update every affected depth. `guide_article` has an immutable UUID, slug, locale and optional translation key unique per locale. `guide_article_revision` keys on `(article_id, version)` and has section, display content, visible search text, tags, verification, applicability, publication directive and hash. `guide_article_source` keys on `(article_id, version, source_key)`. Sources and revisions are immutable. Deferred checks enforce matching source count and publication pointers. `guide_bookmark` keys on `(user_id, article_id)` and cascades on account deletion. `guide_published_article` exposes the latest effective publication subject to applicability.                                                                                                                                              |
| `0019_ai_conversations.sql`   | `ai_conversation` belongs to one immutable owner. `ai_message` keys turn ordering by `(conversation_id, turn_no, attempt_no)`. Attempt `0` is the user prompt. Positive attempts are assistant replies and reference attempt `0` in the same turn. `ai_generation` belongs to exactly one assistant message. Request key uniqueness and the one-active-generation index are scoped to the conversation. The origin session must belong to the owner when creating a generation, and session deletion clears only that reference. `ai_citation` and `ai_feedback` reference completed assistant messages. A citation stores the exact `(article_id, article_version, source_key)`, heading and optional evidence excerpt. The source label and URL remain available from the immutable source row when chunks retire. `ai_usage_window` has separate owner/minute and owner/day counters for request and token reservations and usage. Deleting a conversation cascades through chat content and feedback. Quota rows survive until expiry or account deletion. |
| `0020_enable_vector.sql`      | Enables or verifies pgvector in the current application database.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `0021_ai_knowledge_index.sql` | Immutable `ai_embedding_profile` records provider, model and dimensions. The initial ID is `openai-text-embedding-3-small-1536`. `ai_article_index` tracks leases, retry, progress and completion per `(article_id, article_version, chunker_version, profile_id)`. `ai_article_chunk` has an ordered unique set for each revision and chunker version. `ai_chunk_embedding` keys on `(chunk_id, profile_id)` and checks the actual vector dimension against the profile, with a nonzero norm. Removing a chunk cascades to its embeddings. Citations remain anchored to Guide. `ai_current_article_chunk` joins chunks to the current publication view.                                                                                                                                                                                                                                                                                                                                                                                                       |

Browse, owner pagination and work claims have B-tree indexes. Article and chunk search vectors have GIN indexes. Apply `guide_search_config(locale)` and `guide_normalize_search(text)` on both indexing and querying paths. English and Arabic use the matching PostgreSQL configuration. Arabic search strips diacritics and tatweel from query and search input while display text stays intact. Exact cosine search orders by `<=>` within one profile. There are no approximate vector indexes in the foundation.

## Dataset and lifecycle

`data/guide/manifest.json` uses UTF‑8 JSON. `schemaVersion` is `1`. Section records contain `id`, `slug`, `parentId` or `null`, `labels` with a nonempty `en` and optional `ar`, and a nonnegative `sortOrder`. Section IDs and slugs are stable. Derive depth from the complete parent chain. Reject a missing parent, a cycle or an identity collision. A section move preserves its UUID and updates its descendants’ depths transactionally.

Article records have `id`, `slug`, `sectionId`, `locale` (`en` or `ar`), optional `translationKey`, positive integer `version`, `title`, `summary`, `markdownPath`, string `tags`, and `sources`. Each source has a stable lowercase `key`, absolute reviewed HTTPS `url`, `label`, and optional `locator`. `verifiedOn` is `YYYY-MM-DD` and required for `published`. `publication` is `draft`, `published` or `unpublished`. Optional `academicYear` is `YYYY-YYYY`. Optional `validFrom` and `validUntil` are ISO 8601 timestamps with offsets and millisecond precision at most. A start is inclusive and an end is exclusive. Use an explicit Beirut offset for local academic dates. Resolve the Markdown file within the dataset directory after resolving symlinks. Store the original Markdown and extract visible text for search. The starter uses only headings and paragraphs. Keep the synthetic published fixture in `test/fixtures/guide-ai.sql`.

The canonical digest is lowercase SHA-256 of the UTF-8 output of `JSON.stringify`. Construct the object with the fields `id`, `slug`, `sectionId`, `locale`, `translationKey`, `version`, `title`, `summary`, `markdown`, `tags`, `sources`, `verifiedOn`, `publication`, `academicYear`, `validFrom`, `validUntil` in that order. Use lower-case UUIDs. Normalize Markdown CRLF and CR to LF, preserving all other bytes, including any final newline. Trim, deduplicate and sort tags by JavaScript default string order. Sort sources by `key` and serialize each as `key`, `url`, `label`, `locator`. Use JSON `null` for missing optional values and UTC ISO strings with milliseconds for applicability instants. Include Markdown contents in the digest in place of the file path. Keep that field order and normalization when implementing the production importer.

Mohammad’s importer validates all records and source URLs before writing, uses the transaction advisory lock `(18022026, 2)`, and applies the identity, revision, sources and pointers in one transaction. Exact version/hash replay is a no-op. A different hash for an existing version is a conflict. A version lower than the current latest cannot be inserted. Omitted entries in a partial import are left alone. `draft` advances `latest_version` while leaving the last publication directive effective. `published` advances both pointers. `unpublished` advances the latest pointer and clears the published pointer. Future or expired publication windows produce no current article, even if an older revision once applied. Publish or withdraw with a new version. Historical rows and their sources remain available for citation integrity.

The foundation seed reads only the checked-in version‑1 starter. It inserts new identities and exact revision/source rows. Identical seeded versions are skipped, even after a later revision is published. The seed preserves existing section edits and aborts on identity/hash conflict. General path and format validation, arbitrary manifest imports, and maintainer operations belong to the production importer.

Ali’s indexer scans `guide_published_article` without using Guide HTTP. Claim work with a short lease on `ai_article_index`, release the connection for remote calls, and recheck the lease and publication before committing. Split content by headings and paragraphs, publish the whole versioned chunk set in one transaction, then batch missing embeddings. Hash the content for chunks and the exact text submitted to the embedding provider for `input_hash`. Copy a vector to a new chunk only on a matching profile and exact input hash. Chunks with missing vectors stay eligible for keyword search once the full chunk set is stored. Exclude inactive, superseded and expired revisions from both lexical and vector candidates through `ai_current_article_chunk`. On a model change, backfill a new profile and switch retrieval and query embeddings together. Use a later cleanup pass for retired index rows, chunks and vectors.

## API conventions

The Guide base is `/api/v1/guide`. The AI base is `/api/v1/ai`. Both inherit `sessionAuthentication` at their mount, and handlers read `authenticatedSession(response.locals)`. Resolve every private lookup by owner from that session, including by nested message or generation ID. Never accept `userId` from a request. Return `404` for a missing, foreign, or inadmissible private resource. Reject malformed UUIDs, cursors and bodies with `400 INVALID_REQUEST`. Normal JSON responses use `{ "data": ... }`. Errors before stream headers use `{ "error": { "code": "…", "message": "…" } }` and stable safe messages. Success operations with no body use `204`. Use opaque cursor tokens tied to the endpoint, owner and filter set where applicable. Page size defaults to 20 and is capped at 50. UUIDs are lower-case strings. Timestamps in JSON use UTC ISO 8601.

### Guide

`GuideArticleRef` has `{articleId, version, title}`. A section summary has `{sectionId, slug, label, hasChildren}`. An article summary extends the shared reference with `{slug, sectionId, summary, locale, tags, verifiedOn}`. An article detail adds `{markdown, sources, academicYear, validFrom, validUntil}`. Represent missing detail fields as `null`. Source entries have `{key, url, label, locator}` in source key order.

| Request                                                          | Data or result                                                                                                                                                                                                     |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /sections?locale=en`                                        | Array of root section summaries ordered by `(sort_order, id)`. Falls back to the English label when the Arabic label is absent.                                                                                    |
| `GET /sections/{sectionId}?locale=en&articleCursor=…`            | `{section, breadcrumb, subsections, articles: {items, nextCursor}}`. Only immediate children and visible summaries for the requested locale. Article order is title ascending and UUID ascending as a tie-breaker. |
| `GET /articles/{articleId}`                                      | Detail for the current published revision. Hidden or unknown article returns `404 ARTICLE_NOT_FOUND`.                                                                                                              |
| `GET /search?q=…&locale=ar&cursor=…`                             | `{items, nextCursor}` of ranked summaries, each optionally with a plain-text `excerpt`. Rank descending and UUID ascending.                                                                                        |
| `GET /bookmarks?cursor=…`                                        | `{items, nextCursor}` of visible saved summaries in descending save time, then ascending UUID.                                                                                                                     |
| `PUT /bookmarks/{articleId}` and `DELETE /bookmarks/{articleId}` | Idempotent `204`. `PUT` requires a published article. `DELETE` removes a retained bookmark even after withdrawal.                                                                                                  |

Browse and article requests may return a route-specific strong ETag. Produce it from the response representation, including locale and applicability. Authorize and re-evaluate visibility before returning `304`. Override the current global `no-store` only for eligible content with `Cache-Control: private, no-cache`. Flutter keeps a bounded per-session cache for those responses. Show summaries until the full Markdown is explicitly requested, revalidate before display on reopen, and drop cached results on logout or session change. Bookmarks carry no shared cache.

### AI

A conversation summary is `{conversationId, title, createdAt, updatedAt}`. `POST /conversations` accepts optional `{title}` and returns the summary with `201`. `GET /conversations?cursor=…` returns `{items, nextCursor}` in `updatedAt` descending, UUID ascending order. `PATCH /conversations/{id}` takes `{title}` and returns the summary. `DELETE /conversations/{id}` aborts any active attempt, deletes its history and returns `204`. All operations use `no-store`.

`GET /conversations/{id}/messages?before=…` pages complete turns, newest page first, with turns inside a page in ascending order. Data is `{items, nextCursor}`, and each item has `{turnNo, user, assistantAttempts}`. Each message has `{messageId, role, body, createdAt}`. Assistant attempts also have `{attemptNo, generationId, status, citations}`. The most recent completed attempt represents the turn in future context. `GET /conversations/{id}/generations/{generationId}` returns `{generationId, userMessageId, assistantMessageId, status, body, citations, failureCode}`. Noncompleted attempts can have null body. `POST /conversations/{id}/generations/{generationId}:cancel` returns the current saved generation status. `PUT /conversations/{id}/messages/{assistantId}/feedback` takes `{vote: -1|1, comment?}` and returns `204`. `DELETE` on the same path also returns `204`.

`POST /conversations/{id}/messages:stream` takes `{text, locale, contextArticleId?}`. `POST /conversations/{id}/messages/{userMessageId}:regenerate` regenerates the latest user turn only, using the stored text and context after revalidation. Both require a UUID `Idempotency-Key` header. Express route declarations must escape the literal colon in action suffixes. Deduplicate on conversation and request key plus a canonical request hash. The same key and request returns `200 application/json` with `{data: {generationId, userMessageId, assistantMessageId, status}}`. A conflicting key returns `409 IDEMPOTENCY_CONFLICT`. A competing active attempt returns `409 GENERATION_ACTIVE`. Use `404 CONTEXT_UNAVAILABLE` if an explicitly supplied article is no longer current. Exhausted quotas return `429 RATE_LIMITED` with `Retry-After`.

New accepted requests stream UTF‑8 `text/event-stream` over the authenticated POST, with a JSON `data` line per event and a blank line delimiter. `Cache-Control` is `no-store`. Use heartbeat comments during idle periods, honor Node write backpressure, and keep the response unbuffered at the edge.

| SSE event | JSON data                                                                                         |
| --------- | ------------------------------------------------------------------------------------------------- |
| `start`   | `{generationId, userMessageId, assistantMessageId}`                                               |
| `delta`   | `{sequence, text}` with contiguous sequence numbers starting at `1`. Text is provisional.         |
| `done`    | `{generationId, status: "completed", body, citations}` after committing the answer and citations. |
| `error`   | `{generationId, status: "failed"                                                                  | "cancelled", code, message}` after persisting a terminal result, when the connection remains writable. |

Reserve quota, allocate the turn and write a `streaming` attempt before contacting OpenAI. Use parameterized SQL and short transactions with no pool connection held across network operations. Guard completion with a lock or conditional transition and set canonical assistant text before setting `completed`. Insert validated citations in that transaction. Use application-level deadlines and abort upstream on stop, lost connection, revocation or graceful shutdown. Reconcile unclosed attempts after their deadline. On reconnect, the client fetches saved state and history. On logout and owner change it cancels the stream and clears draft state and history from memory. Bound conversation context, upstream concurrency and token spend. Configure the model and OpenAI key only in the backend. Use PostgreSQL history with Responses `store: false`. Guide functionality remains available during AI downtime.

Each citation includes `{articleId, version, title, heading, availability, source}` with `availability` equal to `current`, `updated` or `unavailable`. `heading` may be null. For `current` and `updated`, `source` uses the exact cited revision’s immutable source shape. For `unavailable`, return `source: null` and no excerpt. Never turn model-supplied URLs into citations. Validate evidence labels against retrieved sources. Recheck cited revisions when committing answers and stop a provisional answer whose eligible evidence changed during generation.

## Flutter routes and composition

The shared location builders live in `lib/routing/guide_ai_links.dart`. The immutable reference lives in `lib/domain/models/guide_article_ref.dart`. Guide registers `guide` under the existing Home shell with children `sections/:sectionId` and `articles/:articleId`. AI registers `ai` under Home with child `conversations/:conversationId`. Register using the separate `MainApp` and `createAppRouter` `guideRoute` and `aiRoute` slots. In-app cross-feature navigation uses the existing router/session guard. The current startup path handles Community links, so native cold-start deep links for Guide and AI require separate integration.

A citation opens `/guide/articles/{articleId}?rev={version}`. Guide fetches the current detail and shows an update notice if the cited revision differs. An unavailable citation has no Guide action. “Ask AI” opens `/ai?articleId={articleId}` with an editable draft and no automatic submission. The backend revalidates the article ID and prioritizes evidence from the current revision within its relevance budget. Both features can inject the other destination’s availability into feature-local UI. Show cross-feature actions only when both corresponding real routes are wired. Use session-bound `http` services, repositories, dedicated widgets and view models. Render source URLs through the existing external URL service and disable raw HTML in Markdown. Use locale-appropriate directionality for English and Arabic content.

The API `createApp` has independent `knowledge.guide` and `knowledge.ai` `Router` slots. Compose each in its marked `src/server.ts` position. Feature-local routers declare paths relative to their mount. Existing `response.locals.auth` is available, including the owner and originating session ID.

## Ownership and acceptance

| Owner                       | Files and responsibilities                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Mohammad, `feature/guide`   | `src/modules/guide/`, production `src/scripts/import-guide.ts`, `data/guide/`, `lib/ui/guide/`, `lib/data/repositories/guide_repository.dart`, `lib/data/repositories/api_guide_repository.dart`, `lib/data/services/guide_api_service.dart`, and feature-local `lib/domain/models/guide_*.dart` files. Own the content, importer, search, bookmarks, Guide UI and Flutter Markdown dependencies.                                    |
| Ali, `feature/ai-assistant` | `src/modules/ai-assistant/`, `src/integrations/openai/`, `src/scripts/index-guide.ts`, `lib/ui/ai_assistant/`, `lib/data/repositories/ai_assistant_repository.dart`, `lib/data/repositories/api_ai_assistant_repository.dart`, `lib/data/services/ai_assistant_api_service.dart`, and `lib/domain/models/ai_*.dart`. Own the backend OpenAI configuration, retrieval, embedding, generation, streaming, history, feedback and AI UI. |

Use the assigned slots in `src/server.ts` and Flutter `lib/app.dart`. Coordinate edits to `src/app.ts`, `lib/routing/app_router.dart`, `.env.example`, dependency manifests and lockfiles, shared routing helpers, wire types and this contract. Reserve later migration numbers centrally starting at `0022`. Acceptance covers Guide without OpenAI, AI against seeded PostgreSQL without Guide endpoints, bilingual search, owner isolation, citation resolution after update or withdrawal, and stream completion, stop, logout and reconnect. Exercise cross-feature links together before enabling them.

For future hosting, select PostgreSQL 18 with `vector` supported and a runtime role restricted to required queries. Keep migration, curator/import, runtime and indexing privileges scoped to their actual operations. The current config supports loopback with TLS off. Add explicit hosted host and verified TLS policy appropriate to the selected endpoint before deployment. Keep the Community listener on a direct or session-preserving connection. Place API and database in the same region if available. Check edge response buffering, idle timeouts, and disconnect propagation for SSE. Size pools and generation concurrency together and measure retrieval and first-token latency before adding infrastructure.

## Parallel Development and Collaboration Protocol

### Authority and consistency

Both developers and their AI development assistants must follow:

- All applicable repository `AGENTS.md` instructions.
- Existing project architecture and engineering conventions.
- Repository documentation.
- The Guide and AI foundation contract.
- Previously approved project requirements and architectural decisions.

If any requirement conflicts with another, report the conflict before implementation. Never silently redefine an agreed contract.

### Developer ownership

Mohammad owns `feature/guide` in both repositories.



Ali owns `feature/ai-assistant` in both repositories.



Both development tracks originate from the same approved foundation commits on `dev`.



Neither developer may independently redesign shared components or modify functionality owned by the other developer.

### Shared changes

The following changes require coordination and approval:

- Database schema changes and new migrations.
- Shared API request and response contracts.
- Shared Flutter models and navigation contracts.
- Knowledge dataset format and publication lifecycle.
- Shared dependencies and dependency versions.
- Authentication and session behavior.
- Global application composition.
- Changes to this contract.

Migrations `0001`–`0021` are immutable. Additional migration numbers must be coordinated centrally, beginning with `0022`.



Mohammad owns the Flutter Markdown dependency selection. Ali must coordinate with Mohammad before introducing or changing any shared Markdown rendering dependency.



Preserve the reproducibility of the original eight-article foundation seed when expanding the production Guide dataset. Content updates must follow the approved revision lifecycle.

### Independent development

The Guide must function without the AI module or OpenAI availability.



The AI Assistant must function against the seeded PostgreSQL knowledge base without requiring the Guide HTTP endpoints.



Cross-feature actions must follow the agreed navigation contracts and remain conditional on the corresponding destination being available.



Do not introduce temporary incompatible interfaces merely to bypass unfinished work on the other branch.

### Implementation workflow

For every development task:

1. Read applicable repository instructions and the latest shared contract.
2. Verify the current branch and relevant repository state.
3. Understand existing implementations before modifying them.
4. Implement only the authorized feature scope.
5. Preserve accepted functionality and existing application data.
6. Run focused verification appropriate to the changes.
7. Report actual results, limitations, blockers and shared integration impacts.
8. Leave commits, pushes and merges to the developer unless explicitly authorized.

### Cross-developer change reporting

Every implementation report must identify:

- Developer and branch.
- Implemented functionality.
- Modified shared files.
- Database or migration changes.
- Dependency changes.
- Changes affecting the other developer.
- Verification performed.
- Remaining limitations and blockers.
- Required synchronization actions.

Explicitly state when no changes affect the other development track.

### Integration

Merge the completed Guide feature first, then synchronize and merge the AI Assistant feature.



Validate the complete knowledge import, publication, indexing, retrieval, citation and navigation lifecycle.



Neither feature is considered fully integrated until the shared acceptance requirements have been verified.



Do not merge either feature into `main` without separate approval."

Can I just add this at the end myself?