# University Guide API

The Guide router implements the Guide portion of [the shared contract](guide-ai-contract.md). It is supplied through `knowledge.guide` in `src/server.ts`; `createApp` applies the existing session authentication. Composition constructs dependencies only: it does not seed, import, publish or index content. Guide requires PostgreSQL, but has no OpenAI or AI Assistant dependency.

See [the Phase 4 implementation report](guide-api-phase4-report.md) for verified responses, test results, file preservation and review limitations. The shared contract remains authoritative.

## Requests and responses

All paths below are relative to `/api/v1/guide`. Send the existing `Authorization: Bearer <application-session-token>` header. Every endpoint requires an active application session, including public university content reads. Do not supply a user identifier.

| Method | Path                    | Supported query parameters                | Success                                                                         |
| ------ | ----------------------- | ----------------------------------------- | ------------------------------------------------------------------------------- |
| GET    | `/sections`             | `locale`                                  | `200 {data: SectionSummary[]}`                                                  |
| GET    | `/sections/:sectionId`  | `locale`, `articleCursor`                 | `200 {data: {section, breadcrumb, subsections, articles: {items, nextCursor}}}` |
| GET    | `/articles/:articleId`  | None                                      | `200 {data: ArticleDetail}`                                                     |
| GET    | `/search`               | Required `q`; optional `locale`, `cursor` | `200 {data: {items, nextCursor}}`                                               |
| GET    | `/bookmarks`            | `cursor`                                  | `200 {data: {items, nextCursor}}`                                               |
| PUT    | `/bookmarks/:articleId` | None                                      | `204`, empty body                                                               |
| DELETE | `/bookmarks/:articleId` | None                                      | `204`, empty body                                                               |

These endpoints have no request bodies. Unknown or repeated query parameters, query arrays, malformed UUIDs, invalid percent/UTF-8 encoding, unsupported locales, bodies and invalid cursors receive `400 INVALID_REQUEST`. UUID input is case-insensitive and normalized to lower case. `locale` defaults to `en`; only `en` and `ar` are supported. English fallback applies to section labels, not to article selection. Bookmarks can contain both locales and do not accept a locale filter.

`q` is trimmed and must contain 1–500 Unicode code points before trimming, with no control characters or ill-formed Unicode. Nonempty punctuation, emoji and stopword-only queries are valid; they can return an empty page. SQL-like input is data. Search uses PostgreSQL web-search query syntax. Trimmed query text and locale bind the cursor, so even a differently spelled equivalent search must start a new page sequence.

`SectionSummary` contains `sectionId`, `slug`, `label`, `hasChildren`. Roots and immediate subsections sort by `(sort_order, id)`; breadcrumbs run from root to the selected section, including that section. Articles on a section page belong directly to that section, not to all descendants.

`ArticleSummary` extends the existing shared `GuideArticleRef` (`articleId`, `version`, `title`) with `slug`, `sectionId`, `summary`, `locale`, `tags`, `verifiedOn`. Search adds a plain-text `excerpt` of at most 240 PostgreSQL characters from the visible search-text projection. It is an introductory excerpt, not a highlighted match window. Browsing, search and bookmarks never return full Markdown, sources, ranks, bookmark timestamps, hashes or editorial metadata.

`ArticleDetail` adds `markdown`, `sources`, `academicYear`, `validFrom`, `validUntil`. Source entries are `{key, url, label, locator}` for the exact visible revision, ordered by source key using the `C` collation. Missing locator and applicability values are `null`. Verification dates use `YYYY-MM-DD`; applicability timestamps use UTC ISO strings. Detail always resolves the current eligible publication. There is no historical-detail or backend `rev` query parameter.

All responses retain `Cache-Control: no-store`; ETags remain disabled. Conditional GET headers do not bypass authentication or visibility checks. Normal envelopes use `{data: ...}`. Errors use `{error: {code, message}}` with safe messages:

| Status/code             | Meaning                                                                                       |
| ----------------------- | --------------------------------------------------------------------------------------------- |
| `400 INVALID_REQUEST`   | Invalid Guide path, query, body or cursor                                                     |
| `401 UNAUTHENTICATED`   | Missing, invalid, expired or revoked existing application session; `WWW-Authenticate: Bearer` |
| `404 ARTICLE_NOT_FOUND` | Unknown or unavailable article detail, or an ineligible bookmark PUT                          |
| `404 SECTION_NOT_FOUND` | Valid UUID identifying no section                                                             |
| `500 INTERNAL_ERROR`    | Unexpected failure; existing handler suppresses driver details and stacks                     |

DELETE is idempotent even for an unknown article UUID or an unavailable article; it removes only the session owner's row. PUT is idempotent while the article is eligible, and preserves the original save time when already saved.

## Visibility, search and pagination

All content reads and bookmark eligibility use `guide_published_article`. Draft-only identities, withdrawals, future windows and expired windows cannot appear. A newer draft leaves the last effective publication visible. A new withdrawal, future publication or expired publication cannot revive an older publication. Section metadata is independent of article visibility, so an empty section can be returned.

Search uses the existing generated `search_vector` and GIN foundation, `guide_search_config(locale)`, `guide_normalize_search(text)`, `websearch_to_tsquery` and `ts_rank_cd`. Query and indexing normalization match. Arabic diacritics and tatweel normalize away for searching; display text stays unchanged. The importer remains responsible for projecting visible Markdown text. Guide neither reads editorial files nor uses embeddings, AI chunks or external services.

Pagination is SQL keyset pagination with 21-row lookahead and at most 20 returned items. The contract defines a default of 20 and cap of 50 but names no page-size query parameter; this implementation fixes pages at 20 and rejects `limit`/`pageSize`. `nextCursor` is `null` when no further row was observed.

| List             | Ordering / cursor position                                                                                        |
| ---------------- | ----------------------------------------------------------------------------------------------------------------- |
| Section articles | Title ascending, UUID ascending; cursor references an immutable revision's title through `(articleId, version)`   |
| Search           | Rank descending, UUID ascending; cursor preserves the PostgreSQL rank converted losslessly to a JavaScript number |
| Bookmarks        | Save time descending, UUID ascending; cursor preserves all six PostgreSQL fractional timestamp digits             |

Cursors use AES-256-GCM with a randomly generated 32-byte key per Guide composition, a random 12-byte IV and authenticated endpoint/owner/filter context. They are opaque, tamper-evident and bounded to 2,048 characters. A cursor from a different account, endpoint, section, locale or query is rejected. No signing secret or new environment variable is introduced.

Cursors intentionally last only for the current composition/process lifetime. After a restart, reconstruct the list without a cursor when it returns `400 INVALID_REQUEST`. Multiple independent API processes would need coordinated cursor-key handling or routing affinity before deployment; that shared configuration is outside this phase. Pagination is deterministic for an unchanged result set. Publication or bookmark changes between requests are live changes, not a retained multi-request snapshot. A section response reads its metadata and article page within one read-only repeatable-read transaction.

Bookmark rows reference stable article UUIDs. Listings resolve current eligible summaries and preserve bookmarks across revisions. Hidden bookmarks remain stored and can be deleted. Every bookmark query includes the authenticated internal `app_user.id`; no request field selects an owner. Save eligibility and the idempotent insert occur in a single parameterized SQL statement.

## Run and verify

From the API repository root, using the existing private local configuration and already migrated/seeded application database:

```powershell
npm run build
npm start
```

The normal server retains its existing non-Guide configuration requirements. Guide adds no AI credential requirement. There is no automatic import or seed. Do not run production imports or publication commands as part of starting this API.

With an existing session token held privately in `BALAMANDIAN_SESSION_TOKEN`:

```powershell
curl.exe -sS 'http://127.0.0.1:3000/api/v1/guide/sections?locale=en' -H "Authorization: Bearer $env:BALAMANDIAN_SESSION_TOKEN"
curl.exe -sS --get 'http://127.0.0.1:3000/api/v1/guide/search' --data-urlencode 'q=التقويم' --data-urlencode 'locale=ar' -H "Authorization: Bearer $env:BALAMANDIAN_SESSION_TOKEN"
```

Read-only verification commands (unit tests create temporary files and in-memory HTTP servers, not database records):

```powershell
npm run build
node --test test/guide-api.test.js test/guide-ai-composition.test.js test/guide-import.test.js
npm run check
git diff --check
```

`npm run check` has the accepted pre-existing formatting failure in `docs/guide-ai-contract.md`. Keep that shared file unchanged. Check this phase's files separately:

```powershell
node node_modules/prettier/bin/prettier.cjs --check src/modules/guide/guide.composition.ts src/modules/guide/guide.controller.ts src/modules/guide/guide.cursors.ts src/modules/guide/guide.repository.ts src/modules/guide/guide.routes.ts src/modules/guide/guide.service.ts src/modules/guide/guide.types.ts src/modules/guide/guide.validators.ts test/guide-api.test.js test/integration/guide-api.test.js docs/guide-api.md docs/guide-api-phase4-report.md
```

The PostgreSQL integration file requires an explicitly provisioned **empty disposable database**, with these dedicated environment variables:

| Variable                  | Required value                                                                 |
| ------------------------- | ------------------------------------------------------------------------------ |
| `GUIDE_API_TEST_DATABASE` | `balamandian_guide_api_test_` followed by 32 lower-case hexadecimal characters |
| `GUIDE_API_TEST_HOST`     | `127.0.0.1`                                                                    |
| `GUIDE_API_TEST_PORT`     | `5432`                                                                         |
| `GUIDE_API_TEST_USER`     | Private local test/migration role                                              |
| `GUIDE_API_TEST_PASSWORD` | Private password, if the role needs one                                        |

It does not fall back to `PGDATABASE`. Before migrations, seed or fixtures, it checks actual database name, server address, port, PostgreSQL major 18 and zero public tables. It then applies all 21 migrations and creates only synthetic accounts. It skips when the dedicated database name is absent; skipped execution is not integration acceptance.

To reproduce provisioning and cleanup in a private PowerShell session, first supply `GUIDE_API_TEST_USER` and `GUIDE_API_TEST_PASSWORD` privately. The following uses the installed PostgreSQL 18 client, validates the server before creation, and drops only the fresh random database it created. It never selects the application or recovery database:

```powershell
$guidePsql = 'C:\Program Files\PostgreSQL\18\bin\psql.exe'
if (-not $env:GUIDE_API_TEST_USER) { throw 'Set the private test role first.' }
$guidePreviousPassword = $env:PGPASSWORD
$env:PGPASSWORD = $env:GUIDE_API_TEST_PASSWORD
$guideCreated = $false
$guideDb = 'balamandian_guide_api_test_' + [guid]::NewGuid().ToString('N')
try {
  $guideTarget = & $guidePsql -X -w -A -t -h 127.0.0.1 -p 5432 -U $env:GUIDE_API_TEST_USER -d postgres -v ON_ERROR_STOP=1 -c "SELECT current_database(),host(inet_server_addr()),inet_server_port(),current_setting('server_version_num');"
  if ($LASTEXITCODE -ne 0 -or $guideTarget -notmatch '^postgres\|127\.0\.0\.1\|5432\|18[0-9]{4}$') { throw 'Expected local PostgreSQL 18 maintenance connection.' }
  if ($guideDb -notmatch '^balamandian_guide_api_test_[0-9a-f]{32}$') { throw 'Unsafe test name.' }
  & $guidePsql -X -w -h 127.0.0.1 -p 5432 -U $env:GUIDE_API_TEST_USER -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE $guideDb WITH TEMPLATE template0;"
  if ($LASTEXITCODE -ne 0) { throw 'Disposable database creation failed.' }
  $guideCreated = $true
  $env:GUIDE_API_TEST_DATABASE = $guideDb
  $env:GUIDE_API_TEST_HOST = '127.0.0.1'
  $env:GUIDE_API_TEST_PORT = '5432'
  node --test --test-concurrency=1 test/integration/guide-api.test.js
  if ($LASTEXITCODE -ne 0) { throw 'Guide integration tests failed.' }
} finally {
  if ($guideCreated -and $guideDb -match '^balamandian_guide_api_test_[0-9a-f]{32}$') {
    & $guidePsql -X -w -h 127.0.0.1 -p 5432 -U $env:GUIDE_API_TEST_USER -d postgres -v ON_ERROR_STOP=1 -c "DROP DATABASE $guideDb WITH (FORCE);"
    if ($LASTEXITCODE -ne 0) { Write-Error "Remove the retained disposable test database: $guideDb" }
  }
  $env:PGPASSWORD = $guidePreviousPassword
  Remove-Item Env:GUIDE_API_TEST_DATABASE -ErrorAction SilentlyContinue
}
```

Build before that integration command. Do not run the broad `test:integration` script with application configuration for this phase. `GUIDE_API_TEST_REPORTS=1` optionally writes safe starter response examples and synthetic query plans to the OS temporary directory; tokens and credentials are not included. This option does not enable database access by itself.

## Phase 5 client handoff

Use existing session-bound HTTP services, repositories, MVVM and configurable widget components. Consult the current official Flutter/Dart documentation before implementing the client. Model the exact summary/detail/source fields above and nullable applicability metadata. Fetch detail only on explicit article opening. Support English/Arabic directionality and section-label fallback, render Markdown with raw HTML disabled, and use the existing external URL service for sources.

Keep opaque cursors tied to the active account and exact filter set. Reset lists on account/filter changes, reset after invalidated cursors, and stop at `nextCursor: null`. Use `articleCursor` only on section requests; use `cursor` for search and bookmarks. Treat 204 as successful with no JSON decoding. Handle 401 through the existing session flow and article 404 as unavailable content.

The client citation route can contain `?rev=<version>`; fetch `/articles/<articleId>` without that backend query and compare the current `version` to show an update notice. Coordinate Guide/AI navigation actions with Ali and show them only when both real routes are wired. This phase does not implement Flutter routes/screens or enable AI actions.
