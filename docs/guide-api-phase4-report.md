# University Guide — Phase 4 implementation report

Developer: Mohammad Hani Abou Naasse

Repository: Balamandian-API

Branch: `feature/guide`

Review date: 2026-11-28 (Asia/Beirut)

## Result and repository verification

Implemented all seven authenticated Guide endpoints using the existing modular monolith, strict TypeScript/ESM, session authentication, shared article reference and Guide composition slot. The Guide runs independently of AI Assistant/OpenAI. No content is seeded, imported, published or indexed at startup.

Verified branch `feature/guide`, HEAD `fe967a106c5539353a8b2c129e148e5e0f373281`. The initial working tree already contained the uncommitted Phase 2 dataset and Phase 3 importer. Those files were preserved. Nothing was committed, pushed, merged or deployed. Mandatory inspection covered API instructions, README/architecture, the full shared contract and collaboration protocol, migrations 0018–0021, current-publication view, seed/importer, shared reference, authentication/errors, composition, existing tests and pagination patterns.

## Complete Phase 4 file inventory

| File                                     | Change / responsibility                                                                                                    |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `src/modules/guide/guide.types.ts`       | New: response and persistence types; extends the unchanged shared `GuideArticleRef`                                        |
| `src/modules/guide/guide.validators.ts`  | New: UUID, query, locale, body, encoding and bounded search validation                                                     |
| `src/modules/guide/guide.cursors.ts`     | New: authenticated opaque cursors bound to endpoint, owner and filters                                                     |
| `src/modules/guide/guide.repository.ts`  | New: parameterized current-publication browsing/search/bookmark SQL                                                        |
| `src/modules/guide/guide.service.ts`     | New: feature rules, safe missing-resource errors and lookahead pagination                                                  |
| `src/modules/guide/guide.controller.ts`  | New: exact supported query fields, authenticated owner and response/status handling                                        |
| `src/modules/guide/guide.routes.ts`      | New: all seven routes and feature-owned malformed-path handling                                                            |
| `src/modules/guide/guide.composition.ts` | New: explicit Pool/repository/cursor/service/router composition                                                            |
| `test/guide-api.test.js`                 | New: six focused validation, cursor, HTTP, composition and projection tests                                                |
| `test/integration/guide-api.test.js`     | New: guarded PostgreSQL integration parent with 12 behavioral subtests                                                     |
| `docs/guide-api.md`                      | New: maintainer and Phase 5 wire/run/test handoff                                                                          |
| `docs/guide-api-phase4-report.md`        | New: this review report and captured responses                                                                             |
| `src/server.ts`                          | Modified: one Guide factory import and one `guide: createGuideDependencies(pool).router` registration in the assigned slot |

Total: **12 new files and one modified file** for Phase 4. Existing untracked Phase 2/3 files are not Phase 4 additions. Build output under ignored `dist/` was regenerated locally.

## Endpoint matrix

All routes require the existing application bearer session. Base path: `/api/v1/guide`.

| Endpoint                       | Supported query                  | Successful result                                                                                            |
| ------------------------------ | -------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `GET /sections`                | `locale`                         | 200, root summaries in `(sort_order, id)` order                                                              |
| `GET /sections/:sectionId`     | `locale`, `articleCursor`        | 200, selected section, root-to-current breadcrumb, immediate children and paginated direct article summaries |
| `GET /articles/:articleId`     | None                             | 200, current eligible detail with Markdown and exact revision sources                                        |
| `GET /search`                  | Required `q`; `locale`, `cursor` | 200, relevance-ranked summaries and plain-text excerpts                                                      |
| `GET /bookmarks`               | `cursor`                         | 200, owner's visible saved summaries across locales                                                          |
| `PUT /bookmarks/:articleId`    | None                             | Idempotent 204, no body; eligible current article required                                                   |
| `DELETE /bookmarks/:articleId` | None                             | Idempotent 204, no body; retained hidden/withdrawn bookmarks removable                                       |

There are no request bodies and no client-supplied owner IDs. Locale defaults to `en`; accepted locales are `en` and `ar`. Arabic section labels fall back to English when absent, without cross-locale article fallback. Summaries omit Markdown, sources, internal ranks, save timestamps and editorial data. Detail includes nullable applicability/source-locator fields.

## Authentication, validation and error behavior

`createApp` applies the existing `sessionAuthentication`; controllers use `authenticatedSession(res.locals).user.id`. No authentication implementation/configuration was changed. Integration tests exercised actual `AuthRepository` and `AuthService` with synthetic database sessions: active sessions succeed; absent, revoked and expired sessions return 401. External SIS/email methods throw if invoked; no external calls occurred. Existing independent Guide/AI composition tests pass; `/health` remains available and an unwired AI route remains absent.

Validation rejects malformed UUIDs/encoding, unsupported/repeated/array query fields, unsupported locales, nonempty bodies, invalid/incompatible cursors, control characters and empty or overlong queries with `400 INVALID_REQUEST`. UUIDs normalize to lower case. Search is trimmed and bounded to 500 Unicode code points before trimming. Every SQL value is a parameter; statement structure is static.

Unknown/ineligible detail and ineligible bookmark PUT return `404 ARTICLE_NOT_FOUND` with the same safe message. A missing section returns `404 SECTION_NOT_FOUND`. Unknown bookmark DELETE succeeds without exposing existence. Unexpected repository failure is covered by an HTTP test and produces the existing safe `500 INTERNAL_ERROR` envelope, without driver errors, stack traces or credentials.

```json
{ "error": { "code": "INVALID_REQUEST", "message": "Invalid Guide request." } }
```

```json
{
  "error": {
    "code": "ARTICLE_NOT_FOUND",
    "message": "This Guide article is unavailable."
  }
}
```

The existing `Cache-Control: no-store` policy and disabled ETags are retained. Tests check that conditional GET does not turn a Guide read into an authentication/visibility bypass. No private user records, AI conversations, tokens or unpublished historical content are response fields.

## Search and bilingual verification

Search uses `guide_published_article`, its existing indexed generated `search_vector`, `guide_search_config(locale)` and `guide_normalize_search(text)`. `websearch_to_tsquery` handles user terms and `ts_rank_cd` orders matches descending with ascending UUID ties. No OpenAI, embedding, semantic retrieval, AI index query, external search or editorial-file read is involved.

English `calendar` and Arabic `التقويم` find the corresponding starter articles. Synthetic `كتاب`, diacritized `كِتَاب` and tatweel-bearing `كـِتَاب` queries resolve the same Arabic article while display strings remain intact. Tests exercise the English configuration, a higher-ranked title match, 45 tied matches, punctuation, quotes, stopwords, emoji, SQL-like input and locale isolation. Empty valid result sets return `{items: [], nextCursor: null}`.

The unchanged importer projection was checked with representative headings, lists, emphasis, visible link labels, code, blockquotes and Arabic. HTTP search finds visible content; a hidden Markdown link destination is not searchable. No reproducible defect required an importer modification. Excerpts are plain visible text limited to 240 PostgreSQL characters, without HTML highlighting; they are introductory text rather than centered match snippets.

## Pagination and bookmarks

All three lists use SQL keysets and `LIMIT 21`, return at most 20 items, and use one extra row only to determine `nextCursor`. The shared contract caps pages at 50 but specifies no page-size query field. Fixed pages of 20 satisfy those constraints; unsupported `limit`/`pageSize` are rejected rather than adding a wire field.

- Section articles: title ascending, UUID ascending. The opaque anchor references the immutable article revision used to recover its title, even if a later revision is published.
- Search: rank descending, UUID ascending, preserving the database rank through the cursor without rounding.
- Bookmarks: save time descending, UUID ascending. Cursor timestamps preserve six fractional digits, including records within one JavaScript millisecond and equal-time ties.

AES-256-GCM cursors encrypt the position and authenticate the endpoint, internal account UUID and applicable section/query/locale filters. Modified, malformed, foreign-owner, cross-endpoint and filter-incompatible cursors return 400. Three-page traversals match the database's complete ordered expected results with no duplicate or skipped IDs for unchanged sets: 47 English section articles, 46 English search hits, and 46 bookmarks across English/Arabic.

Bookmarks use `(user_id, article_id)` identity, `ON CONFLICT DO NOTHING` for repeat saves, and owner-scoped deletion. Eligibility and insert happen in a single SQL statement. Repeated PUT preserves the save time. A second real authenticated test account sees no first-account bookmarks, cannot delete them and cannot use their cursor. Publication tests preserve the bookmark row through a newer draft, a later published revision and withdrawal; the listing resolves only the current eligible revision. Withdrawal/future/expiry hide the retained row; removal still succeeds twice with empty 204 responses. No fallback to an older publication occurs.

Cursors are valid for the current composition/process lifetime. Restart invalidates them; clients should reload the first page after 400. Multiple API processes need coordinated key handling or routing affinity before deployment. Lists are live across requests; the unchanged-result-set guarantee is not a multi-request snapshot guarantee during edits. Section metadata and its page share a read-only repeatable-read transaction.

## Automated results and database isolation

| Verification                                                            | Result                                                                           |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `npm run build`                                                         | Passed                                                                           |
| TypeScript check inside `npm run check`                                 | Passed                                                                           |
| Whole-repository ESLint inside `npm run check`                          | Passed, zero warnings                                                            |
| Focused Guide + existing Guide/AI composition + Phase 3 unit regression | 19 passed, 0 failed, 0 skipped                                                   |
| Isolated PostgreSQL Guide integration                                   | 13 Node tests passed (parent + 12 subtests), 0 failed, 0 skipped                 |
| Phase 4 new-file formatting                                             | Passed                                                                           |
| `git diff --check` and new-file whitespace check                        | Passed                                                                           |
| Whole-repository formatting                                             | Only accepted baseline failure: `docs/guide-ai-contract.md`; kept byte-identical |

Total selected automated tests: **32 passed, zero failures or skips**. This is focused verification, not a claim that every unrelated application integration suite was run. The full application startup/background services were not launched against application data during this phase. The real HTTP app composition was exercised on an ephemeral loopback port.

Latest integration target: `balamandian_guide_api_test_95ca7becff384872a960fcc9a77b6c5f` on `127.0.0.1:5432`. Both the provisioning process and test positively verified the actual local server; server version number was `180000` (PostgreSQL 18). The test checked its exact dedicated name, actual loopback server address/port and zero public tables before any migrations, seed or fixture writes. All 21 migrations applied and pgvector 0.8.7 was available through the foundation. Test exit code: `0`. The database was dropped afterward (`removed: true`).

The provisioning connection used only the local `postgres` maintenance database to create/drop that fresh random target. Neither the application database nor recovery database was connected. The ignored `.env` was only read privately for existing local credentials and was not written. No credentials or raw connection errors were printed. Fixture directories were created under the OS temporary directory and cleaned by the existing fixture helper. Optional safe response/plan/isolation evidence was captured outside Git in temporary JSON files.

The committed integration test is fail-closed for an explicitly supplied target: it requires `GUIDE_API_TEST_DATABASE` matching `^balamandian_guide_api_test_[0-9a-f]{32}$`, host `127.0.0.1`, port `5432`, PostgreSQL major 18 and an empty public schema. It has no application `PGDATABASE` fallback. Without the dedicated name it skips, which is not acceptance evidence. Reproducible creation/run/cleanup commands are in [the API runbook](guide-api.md#run-and-verify).

## Query-plan observations

Executed the actual repository SQL with `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` on initial and subsequent pages after analyzing the synthetic dataset. No planner switches were forced.

| Query            | Execution time, ms | Returned rows including lookahead |
| ---------------- | -----------------: | --------------------------------: |
| `section`        |              0.502 |                                21 |
| `search`         |              0.418 |                                21 |
| `bookmarks`      |              0.193 |                                21 |
| `section-next`   |              0.411 |                                21 |
| `search-next`    |              0.283 |                                21 |
| `bookmarks-next` |              0.618 |                                21 |

Each plan retained its top-level Limit and SQL cap of 21. The existing `guide_revision_search_idx` GIN index was verified. With this small corpus, PostgreSQL chose sequential scans and sorting for parts of the plans, plus existing identity/revision/publication indexes where estimated useful. The GIN index was not selected by these small-corpus search plans. That is not evidence of a defective index; no genuine performance problem was observed and no speculative index/migration was added. These timings are local observations, not a production-scale latency guarantee or a load benchmark. Returning bounded pages does not mean the planner examines only 21 candidate rows.

## Importer compatibility and protected foundations

In isolation, the actual starter seed inserted eight published version-1 articles. The actual importer then loaded all 64 expanded **draft** revisions (56 new identities and eight version-2 starter updates). Exactly the same eight publication identities, versions and hashes remained visible; new draft-only article IDs returned 404. Section metadata from that isolated import was visible as expected, independently of publication. The production manifest/directives on disk were not changed.

Synthetic later revisions were published through the real importer to verify Markdown/source revision selection, section moves, stable bookmarks, current-article replacement, withdrawal and applicability changes. Their manifests/content lived only in disposable fixture directories. No actual production publication directives were edited or executed against application data.

A SHA-256 comparison against the Phase 4 pre-work baseline of **281 files** found exactly one changed pre-existing file: `src/server.ts`, with its two authorized additions. The other **280 files are byte-identical**, including all **71 Phase 2 files** and **10 Phase 3 files**. Protected items include migrations 0001–0021, original starter Markdown/manifest/seed, shared contract/reference, importer, auth, `src/app.ts`, AI foundations, Scheduler, package manifests and lockfile. No migration 0022, dependency, schema or shared wire change was introduced.

| Protected item                        | Unchanged SHA-256                                                  |
| ------------------------------------- | ------------------------------------------------------------------ |
| `data/guide/manifest.json`            | `65a1143a7fe935073401ea107762b895805214ff1e9250ad40ac67ee5138447b` |
| `src/scripts/seed-guide.ts`           | `d8db5c16e701172e370ca11d3b16a6bf820bc226a5d124848364406291b7f802` |
| `docs/guide-ai-contract.md`           | `ddb53d2b710a07f7cafff5c931cad7ee97a89901645f0854c60a04dcd2b723ec` |
| `src/shared/guide-article-ref.ts`     | `3363197c872fb9e02fc28f1357672c5edb8fe6149f3913d58b372bcb3b8fe780` |
| `data/guide/production/manifest.json` | `55a0d603105dbea1fac0c3ae3f663a19b7e96ba0cfe8e300ed0ce8a4713003da` |
| `src/modules/guide/guide-importer.ts` | `da79f5729d072484afb630cf9ed33be9de582acd0bdf189e09ef919fba101136` |

## Ali integration considerations

Ali's router slot, AI configuration, chunker, indexer, embedding and retrieval implementations are unchanged. Guide reads current publication data directly; Ali can continue using `guide_published_article` / `ai_current_article_chunk` without calling Guide HTTP. Immutable article/revision/source citation identities and the shared `GuideArticleRef` remain intact. The production draft dataset remains unpublished and no index job is triggered by Guide composition.

For later cross-feature UI, citations still open the current Guide article and compare its returned version with the cited revision. Do not add a historical backend read to satisfy client `?rev=` routing. Coordinate jointly before enabling Ask AI/citation navigation or making any future shared routing/configuration change. No shared change was necessary in this phase.

## Exact run and verification commands

Run from the Balamandian-API root:

```powershell
npm run build
npm start
```

These use the already installed dependencies and existing private configuration. Starting the normal server retains existing non-Guide service requirements; Guide introduces no OpenAI setting or import/seed step. The normal startup command is provided for the developer and was not executed against application data as part of verification.

```powershell
node --test test/guide-api.test.js test/guide-ai-composition.test.js test/guide-import.test.js
npm run check
git diff --check
```

With the exact dedicated environment and verified fresh empty target described in [the runbook](guide-api.md#run-and-verify):

```powershell
node --test --test-concurrency=1 test/integration/guide-api.test.js
```

The acceptance run used a private temporary Node provisioning harness invoking that exact test command. It checked the local PostgreSQL 18 maintenance connection, created a random `template0` database, passed dedicated test environment variables (OpenAI credentials empty), and dropped only the database it created in `finally`. The runbook supplies a PowerShell equivalent so reproduction does not depend on that temporary harness. Do not run broad application integration commands for this verification.

## Remaining limitations and blockers

No implementation blocker remains for architectural review or Phase 5 planning. Remaining limits:

- Existing shared-contract formatting causes the aggregate check to exit nonzero; typecheck/lint and phase-owned formatting pass. The protected document was not reformatted.
- The contract's old local setup note says port 5433. Actual verified PostgreSQL 18 is on 5432, as explicitly authorized for these tests. Service configuration and the shared document were not changed.
- Cursor lifetime is process-local; deployment across independently keyed processes needs coordination. Client restart recovery is specified above.
- Search is lexical, with plain introductory excerpts. The prior importer projection's documented conservative Markdown limits remain; no new defect was found in tested Guide content.
- Query plans were tested on a realistic multi-page but small corpus. Large-corpus/concurrency benchmarking was not performed.
- Existing production content/source/editorial gaps remain Phase 2 review work. This phase does not reverify university sources or authorize publication. The examples below are the unchanged starter knowledge, not the expanded draft prose.
- Native cold-start deep links and shared Guide/AI cross-navigation remain separate client integration work under the contract.

## Phase 5 Flutter requirements

Implement session-bound Guide API service/repositories, typed domain models, dedicated reusable widget components and MVVM using current official Flutter/Dart documentation. Use assigned Guide composition slots and preserve shared authentication/navigation. Fetch lightweight section/search/bookmark pages separately from article details. Support Arabic RTL, nullable applicability, exact source links and Markdown with raw HTML disabled; reuse the external URL service.

Keep cursors opaque and per account/filter; reset on account/filter changes or invalidated cursors, and terminate at `nextCursor: null`. Handle 204 without JSON decoding, 401 with the existing session lifecycle, and article 404 with an unavailable state. Bookmark lists span locales. The client citation URL may contain `?rev=...`; omit that field from the backend request and compare versions locally. Enable cross-feature actions only after both real routes are integrated and reviewed with Ali. No Flutter code has been changed in this phase.

## Official documentation consulted

Framework behavior was checked against official documentation; fixed page size, cursor lifetime, input bounds and excerpt style are project implementation choices, not framework requirements.

- [Express 5 API](https://expressjs.com/en/5x/api/) and [error handling](https://expressjs.com/en/guide/error-handling.html): Router composition, request handling and rejected asynchronous handlers using existing middleware.
- [PostgreSQL 18 text search controls](https://www.postgresql.org/docs/18/textsearch-controls.html), [search indexes](https://www.postgresql.org/docs/18/textsearch-indexes.html) and [LIMIT/order behavior](https://www.postgresql.org/docs/18/queries-limit.html): web-search query parsing, ranking, existing GIN infrastructure and deterministic ordering.
- [Node.js 24 crypto](https://nodejs.org/docs/latest-v24.x/api/crypto.html): authenticated encryption, associated data and random IV/key generation.
- [TypeScript narrowing](https://www.typescriptlang.org/docs/handbook/2/narrowing.html): narrowing untrusted values before use.
- [OWASP SQL injection prevention](https://cheatsheetseries.owasp.org/cheatsheets/SQL_Injection_Prevention_Cheat_Sheet.html): parameterized values and server-controlled SQL structure.
- [ESLint CLI](https://eslint.org/docs/latest/use/command-line-interface) and [Prettier CLI](https://prettier.io/docs/cli): existing zero-warning lint and scoped formatting checks.

## Captured successful responses

The following are actual HTTP responses captured from the isolated database after seeding the unchanged original eight articles, before the expanded draft import or synthetic publications. They demonstrate all seven endpoints plus Arabic section/detail/search variants. No application/recovery database was queried to produce them. Authentication headers and synthetic account IDs are omitted; the article and section IDs belong to the public starter manifest. All these responses had `Cache-Control: no-store`.

These small examples end with `nextCursor: null`; separate synthetic multi-page tests verify actual opaque non-null cursors. Status 204 has **no response body**, not JSON `null` or `{data: null}`.

### GET /sections?locale=en

Status: `200`.

```json
{
  "data": [
    {
      "sectionId": "ebdc6b0b-8e27-4fbb-bb93-fef4bfcc13d2",
      "slug": "academics",
      "label": "Academics",
      "hasChildren": false
    },
    {
      "sectionId": "9b72a366-7d4d-4afc-ae08-1877a1001499",
      "slug": "student-services",
      "label": "Student Services",
      "hasChildren": false
    },
    {
      "sectionId": "1321750c-7367-4515-89b5-55a9f701691f",
      "slug": "library",
      "label": "Library",
      "hasChildren": true
    }
  ]
}
```

### GET /sections/1321750c-7367-4515-89b5-55a9f701691f?locale=en

Status: `200`.

```json
{
  "data": {
    "section": {
      "sectionId": "1321750c-7367-4515-89b5-55a9f701691f",
      "slug": "library",
      "label": "Library",
      "hasChildren": true
    },
    "breadcrumb": [
      {
        "sectionId": "1321750c-7367-4515-89b5-55a9f701691f",
        "slug": "library",
        "label": "Library",
        "hasChildren": true
      }
    ],
    "subsections": [
      {
        "sectionId": "4b38031e-18bc-4008-bca6-868d22a23d84",
        "slug": "library-services",
        "label": "Library Services",
        "hasChildren": false
      }
    ],
    "articles": {
      "items": [],
      "nextCursor": null
    }
  }
}
```

### GET /sections/4b38031e-18bc-4008-bca6-868d22a23d84?locale=en

Status: `200`.

```json
{
  "data": {
    "section": {
      "sectionId": "4b38031e-18bc-4008-bca6-868d22a23d84",
      "slug": "library-services",
      "label": "Library Services",
      "hasChildren": false
    },
    "breadcrumb": [
      {
        "sectionId": "1321750c-7367-4515-89b5-55a9f701691f",
        "slug": "library",
        "label": "Library",
        "hasChildren": true
      },
      {
        "sectionId": "4b38031e-18bc-4008-bca6-868d22a23d84",
        "slug": "library-services",
        "label": "Library Services",
        "hasChildren": false
      }
    ],
    "subsections": [],
    "articles": {
      "items": [
        {
          "articleId": "3dfd4d3f-91a6-4b73-b42a-87597d3cb580",
          "version": 1,
          "title": "Borrowing and renewing library materials",
          "slug": "library-borrowing",
          "sectionId": "4b38031e-18bc-4008-bca6-868d22a23d84",
          "summary": "Learn where to check out, renew or reserve library materials.",
          "locale": "en",
          "tags": [
            "borrowing",
            "circulation",
            "library",
            "renewal",
            "reservations"
          ],
          "verifiedOn": "2026-11-27"
        },
        {
          "articleId": "a84fbcab-ce7e-47f7-82f8-86624f94c161",
          "version": 1,
          "title": "Finding library opening hours",
          "slug": "library-opening-hours",
          "sectionId": "4b38031e-18bc-4008-bca6-868d22a23d84",
          "summary": "Find the correct library schedule by campus and season.",
          "locale": "en",
          "tags": [
            "campus",
            "circulation",
            "library",
            "opening hours",
            "summer"
          ],
          "verifiedOn": "2026-11-27"
        }
      ],
      "nextCursor": null
    }
  }
}
```

### GET /articles/688cc525-e178-49e7-8bdb-826d272a62ab

Status: `200`.

```json
{
  "data": {
    "articleId": "688cc525-e178-49e7-8bdb-826d272a62ab",
    "version": 1,
    "title": "Finding the academic calendar",
    "slug": "academic-calendar",
    "sectionId": "ebdc6b0b-8e27-4fbb-bb93-fef4bfcc13d2",
    "summary": "Find the official student calendar for the academic year you need.",
    "locale": "en",
    "tags": ["academic year", "calendar", "drop periods", "registration"],
    "verifiedOn": "2026-11-27",
    "markdown": "## Choose the correct academic year\n\nThe university’s Academic Calendar page lists student calendars by academic year, with the most recent year first. Open the student calendar for the year you are attending. Previous calendars remain linked on the same page.\n\n## What the calendar covers\n\nThe Office of the Registrar prepares the academic calendar. It includes dates for registration, course drop periods and university holidays. Consult the official calendar for the exact dates for your year.\n",
    "sources": [
      {
        "key": "uob-calendar",
        "url": "https://www.balamand.edu.lb/CurrentStudents/Pages/AcademicCalendar.aspx",
        "label": "University of Balamand Academic Calendar",
        "locator": null
      },
      {
        "key": "uob-registrar",
        "url": "https://www.balamand.edu.lb/AboutUOB/Pages/Registrar.aspx",
        "label": "Office of the Registrar",
        "locator": null
      }
    ],
    "academicYear": null,
    "validFrom": null,
    "validUntil": null
  }
}
```

### GET /search?q=calendar&locale=en

Status: `200`.

```json
{
  "data": {
    "items": [
      {
        "articleId": "688cc525-e178-49e7-8bdb-826d272a62ab",
        "version": 1,
        "title": "Finding the academic calendar",
        "slug": "academic-calendar",
        "sectionId": "ebdc6b0b-8e27-4fbb-bb93-fef4bfcc13d2",
        "summary": "Find the official student calendar for the academic year you need.",
        "locale": "en",
        "tags": ["academic year", "calendar", "drop periods", "registration"],
        "verifiedOn": "2026-11-27",
        "excerpt": "Choose the correct academic year The university’s Academic Calendar page lists student calendars by academic year, with the most recent year first. Open the student calendar for the year you are attending. Previous calendars remain linked o"
      },
      {
        "articleId": "40b9a8bb-3c1d-46d1-8f56-13869d22bb30",
        "version": 1,
        "title": "Registrar documents and academic services",
        "slug": "registrar-services",
        "sectionId": "9b72a366-7d4d-4afc-ae08-1877a1001499",
        "summary": "Find the university’s route for requesting a transcript or certificate.",
        "locale": "en",
        "tags": ["certificate", "diploma", "registrar", "transcript"],
        "verifiedOn": "2026-11-27",
        "excerpt": "Requesting a transcript or certificate The Office of the Registrar issues certificates and transcripts on request. The Certificates, Diplomas & Transcripts section on its official page links to the online request forms. If someone else will"
      }
    ],
    "nextCursor": null
  }
}
```

### PUT /bookmarks/688cc525-e178-49e7-8bdb-826d272a62ab

```http
HTTP/1.1 204 No Content
Cache-Control: no-store

```

No response body.

### GET /bookmarks

Status: `200`.

```json
{
  "data": {
    "items": [
      {
        "articleId": "688cc525-e178-49e7-8bdb-826d272a62ab",
        "version": 1,
        "title": "Finding the academic calendar",
        "slug": "academic-calendar",
        "sectionId": "ebdc6b0b-8e27-4fbb-bb93-fef4bfcc13d2",
        "summary": "Find the official student calendar for the academic year you need.",
        "locale": "en",
        "tags": ["academic year", "calendar", "drop periods", "registration"],
        "verifiedOn": "2026-11-27"
      }
    ],
    "nextCursor": null
  }
}
```

### DELETE /bookmarks/688cc525-e178-49e7-8bdb-826d272a62ab

```http
HTTP/1.1 204 No Content
Cache-Control: no-store

```

No response body.

### GET /sections?locale=ar

Status: `200`.

```json
{
  "data": [
    {
      "sectionId": "ebdc6b0b-8e27-4fbb-bb93-fef4bfcc13d2",
      "slug": "academics",
      "label": "الشؤون الأكاديمية",
      "hasChildren": false
    },
    {
      "sectionId": "9b72a366-7d4d-4afc-ae08-1877a1001499",
      "slug": "student-services",
      "label": "الخدمات الطلابية",
      "hasChildren": false
    },
    {
      "sectionId": "1321750c-7367-4515-89b5-55a9f701691f",
      "slug": "library",
      "label": "المكتبة",
      "hasChildren": true
    }
  ]
}
```

### GET /articles/5907c792-3c3b-4086-a87c-fa7143be4afd

Status: `200`.

```json
{
  "data": {
    "articleId": "5907c792-3c3b-4086-a87c-fa7143be4afd",
    "version": 1,
    "title": "العثور على التقويم الأكاديمي",
    "slug": "academic-calendar-ar",
    "sectionId": "ebdc6b0b-8e27-4fbb-bb93-fef4bfcc13d2",
    "summary": "أين تجد التقويم الرسمي للطلاب بحسب السنة الأكاديمية.",
    "locale": "ar",
    "tags": ["التسجيل", "التقويم الأكاديمي", "السنة الأكاديمية"],
    "verifiedOn": "2026-11-27",
    "markdown": "## اختر السنة الأكاديمية المناسبة\n\nتعرض صفحة التقويم الأكاديمي في موقع جامعة البلمند روابط تقويم الطلاب بحسب السنة الأكاديمية، بدءًا من أحدث سنة. افتح تقويم السنة التي تدرس فيها. وتضمّ الصفحة أيضًا روابط تقاويم السنوات السابقة.\n\n## ما الذي يتضمّنه التقويم؟\n\nيُعدّ مكتب التسجيل التقويم الأكاديمي. ويتضمّن مواعيد التسجيل وفترات حذف المقرّرات والعطل الجامعية. راجع التقويم الرسمي لمعرفة التواريخ الدقيقة لسنتك الأكاديمية.\n",
    "sources": [
      {
        "key": "uob-calendar",
        "url": "https://www.balamand.edu.lb/CurrentStudents/Pages/AcademicCalendar.aspx",
        "label": "University of Balamand Academic Calendar",
        "locator": null
      },
      {
        "key": "uob-registrar",
        "url": "https://www.balamand.edu.lb/AboutUOB/Pages/Registrar.aspx",
        "label": "Office of the Registrar",
        "locator": null
      }
    ],
    "academicYear": null,
    "validFrom": null,
    "validUntil": null
  }
}
```

### GET /search?q=التقويم&locale=ar

Status: `200`.

```json
{
  "data": {
    "items": [
      {
        "articleId": "5907c792-3c3b-4086-a87c-fa7143be4afd",
        "version": 1,
        "title": "العثور على التقويم الأكاديمي",
        "slug": "academic-calendar-ar",
        "sectionId": "ebdc6b0b-8e27-4fbb-bb93-fef4bfcc13d2",
        "summary": "أين تجد التقويم الرسمي للطلاب بحسب السنة الأكاديمية.",
        "locale": "ar",
        "tags": ["التسجيل", "التقويم الأكاديمي", "السنة الأكاديمية"],
        "verifiedOn": "2026-11-27",
        "excerpt": "اختر السنة الأكاديمية المناسبة تعرض صفحة التقويم الأكاديمي في موقع جامعة البلمند روابط تقويم الطلاب بحسب السنة الأكاديمية، بدءًا من أحدث سنة. افتح تقويم السنة التي تدرس فيها. وتضمّ الصفحة أيضًا روابط تقاويم السنوات السابقة. ما الذي يتضمّنه "
      }
    ],
    "nextCursor": null
  }
}
```

## Phase 5 section-response verification

The previous Library request heading was incorrectly paired with the captured Library Services child response. Both UUIDs were rechecked through the real HTTP API in a fresh isolated PostgreSQL 18 database on port 5432. Library returns itself, the Library Services immediate child and a one-entry breadcrumb. Library Services returns itself, no children and the Library/Library Services breadcrumb. All 13 integration tests passed; the disposable database was removed. The examples above now show both requests with their matching responses. No backend runtime correction, schema or shared-contract change was needed.
