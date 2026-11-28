# Guide production importer

Developer: Mohammad Hani Abou Naasse. Owner: `feature/guide`. This implements the existing [Guide/AI contract](guide-ai-contract.md); it does not change its dataset format or publication lifecycle.

## Commands

From the Balamandian-API root, compile and validate the explicit production manifest without loading database configuration:

```powershell
npm run build
node dist/scripts/import-guide.js --validate --manifest data/guide/production/manifest.json
```

Validate the original starter independently:

```powershell
node dist/scripts/import-guide.js --validate --manifest data/guide/manifest.json
```

The command requires exactly one mode and an explicit path; there is no default dataset, recursive discovery or automatic publication. `--help` prints usage. Validation reads only that JSON and the article files it explicitly references, without a database connection, source fetch, indexer or OpenAI call.

An import uses the same explicit path and the existing private PostgreSQL configuration. For example, after preparing an authorized target in a private environment file:

```powershell
node --env-file=.env.guide-import dist/scripts/import-guide.js --import --manifest data/guide/production/manifest.json
```

`.env.guide-import` is an example private configuration filename, not a file created by this implementation. It must provide the existing `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER` and `PGPASSWORD` settings. Exported environment variables take precedence. The CLI verifies PostgreSQL major 18 and uses the existing pool configuration. No credentials or raw driver errors are printed. There is no new npm script or dependency change.

The production command above is documented for a later authorized import. In Phase 3 the production manifest was imported only into a newly created disposable test database. Import or publication in the actual application database remains unauthorized.

Exit codes: `0` for successful validation/import/help, `2` for usage, structural input or stored-identity/revision conflicts, and `1` for other import/configuration/database failures. Successful imports emit JSON counts for created, updated and unchanged supplied sections, new article identities, inserted/unchanged revisions and draft/published/unpublished actions. Updated-section counts also include omitted descendants whose derived depth changed. Publication-action counts describe inserted directives, including future or expired publications; they are not counts of currently visible articles. No success counts are returned before commit.

## Responsibilities

| Module                                    | Responsibility                                                                                       |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `src/scripts/import-guide.ts`             | Explicit command parsing, mode selection, private database composition, safe diagnostics and cleanup |
| `src/modules/guide/guide-dataset.ts`      | Strict JSON/field validation, file resolution, normalization, hierarchy checks and canonical hashes  |
| `src/modules/guide/guide-import.types.ts` | Feature-local input/result types and safe validation/conflict diagnostics                            |
| `src/modules/guide/guide-markdown.ts`     | Dependency-free visible-text search projection; original Markdown remains the content authority      |
| `src/modules/guide/guide-importer.ts`     | Database identity/revision preflight and atomic application under the agreed advisory lock           |

`loadGuideDataset(path)` is database-free. `importGuideDataset(pool, path)` loads and validates the complete input before obtaining a transaction connection. The CLI also validates before requiring private configuration, then reloads for the transactional service so a file changed between those steps is validated again. Database-aware identity checks run under the lock.

## Input validation

- Only `schemaVersion: 1` and contracted fields are accepted. Duplicate JSON member names, including escaped-equivalent names, are rejected rather than silently taking the last value.
- Hyphenated hexadecimal UUIDs normalize to lowercase. Slugs remain lowercase hyphenated strings. Duplicate IDs/slugs and translation-key/locale collisions are rejected after normalization.
- Section labels require nonempty English and optionally Arabic; sort order and revision values must fit PostgreSQL integers. Every supplied parent chain and article section must be present in the manifest. Empty section/article arrays are allowed for partial metadata operations or no-op datasets.
- Article locale is English or Arabic. Translation keys are optional/null; existing keys cannot be backfilled or changed.
- Text must be valid Unicode without NUL or unpaired surrogates. Files are regular files decoded as strict UTF-8. Markdown line endings normalize to LF; other content, including a BOM or final newline, is preserved.
- Markdown paths are relative to the real manifest's directory. Traversal, absolute/drive paths, alternate-stream syntax and resolved symlink escapes are rejected. Only referenced files are opened. Editorial material is never discovered by scanning.
- Tags are trimmed, deduplicated and sorted by JavaScript default string order. Source keys are unique lowercase slugs; labels and supplied locators are nonempty.
- Sources must be syntactically absolute HTTPS URLs without credentials, control characters, whitespace, backslashes or malformed percent escapes. URLs are not rewritten during canonicalization. No source URL is fetched. This is structural checking, not factual review or proof of public access. The curator remains responsible for official source authority, review, licensing and content eligibility; the shared contract does not introduce a new domain allowlist.
- All three contracted publication directives are supported. Published revisions require a real verification date and at least one source. Draft/unpublished optional verification values may be absent/null.
- Dates are checked against the Gregorian calendar. Academic years use the contracted `YYYY-YYYY` shape. Applicability timestamps require an explicit offset, valid date/time and no more than millisecond precision. Instants normalize to UTC milliseconds; an end must be strictly later than a supplied start.

Validation reports the offending field/index and stops on the first error. No writes start until every referenced file and every input record has passed validation.

## Canonical revisions

The SHA-256 input is UTF-8 `JSON.stringify` of the ordered fields:

`id`, `slug`, `sectionId`, `locale`, `translationKey`, `version`, `title`, `summary`, `markdown`, `tags`, `sources`, `verifiedOn`, `publication`, `academicYear`, `validFrom`, `validUntil`.

UUIDs are lowercase; Markdown CRLF/CR becomes LF without trimming; tags normalize as above; sources sort by key and serialize as `key`, `url`, `label`, `locator`; missing optionals become JSON null; applicability instants use UTC ISO milliseconds. Hashing uses Markdown contents rather than paths. Source/Markdown display content is otherwise unchanged. Search projection and editorial files are outside the digest.

Tests compare an independently generated pinned Arabic vector, equivalent normalized inputs, all 64 Phase 2 fingerprints, and all eight hashes written by the unchanged starter seed. Meaningful text, locator or publication-directive changes alter the hash.

## Transaction and partial imports

Each import uses one checked-out client and one transaction, taking `pg_advisory_xact_lock(18022026, 2)` before database-aware planning. Article identity/version/hash checks and the merged section graph are checked under this lock. The importer uses parameterized values and the existing deferred constraints; it does not disable or bypass triggers.

Section metadata is applied using the existing section fields. UUIDs/slugs cannot change. A section move recomputes depths for the merged graph, including omitted descendants, while preserving omitted metadata and parent relationships. Complete supplied parent chains are still required for offline validation. No sections are deleted.

For articles:

| Input                                       | Behaviour                                                         |
| ------------------------------------------- | ----------------------------------------------------------------- |
| New identity                                | Create immutable identity and supplied positive revision          |
| Same revision/hash                          | Skip; retain current pointers even for an exact historical replay |
| Same revision/different hash                | Reject; append a new revision instead                             |
| Missing older revision below current latest | Reject                                                            |
| Higher draft                                | Advance latest; preserve the last publication directive           |
| Higher published                            | Advance latest and publication pointer                            |
| Higher unpublished                          | Advance latest and clear publication pointer                      |
| Omitted identity                            | Leave unchanged                                                   |

An explicit section metadata declaration can update section labels even when article revisions replay unchanged. This differs intentionally from the foundation seed, which preserves curated section metadata.

Future and expired publications remain governed by `guide_published_article`; an older publication is not revived. Start is inclusive and end exclusive. Academic-year labels alone do not expire content. Bookmarks, historical revisions/sources, citations, index rows, chunks and vectors are never deleted or rewritten by the importer. Any failure rolls back the transaction; a failed connection is discarded. As with any database client, loss of the commit acknowledgement can require an exact replay to determine the outcome safely.

## Search text

The dependency-free projection handles common headings, lists, quotes, code, links, reference definitions and common entities. It keeps readable labels and excludes link destinations from ordinary links. It is a conservative search projection, not a complete CommonMark renderer, HTML sanitizer, chunker or citation extractor. Exotic Markdown extensions and complex inline nesting can leave formatting residue. Stored Markdown and its immutable source rows remain authoritative; this limitation does not change canonical hashes. A future renderer/parser dependency must follow the shared coordination rules.

## Focused tests and database isolation

Compile and run the database-free suite:

```powershell
npm run build
node --test test/guide-import.test.js
```

The integration file is deliberately skipped unless `GUIDE_IMPORT_TEST_DATABASE` is explicitly supplied. It never falls back to `PGDATABASE`, `DATABASE_URL` or the normal application `.env`. Use a newly created empty disposable database with a name matching `balamandian_guide_import_test_` followed by exactly 32 lowercase hexadecimal characters.

Supply private `GUIDE_IMPORT_TEST_DATABASE`, `GUIDE_IMPORT_TEST_HOST`, `GUIDE_IMPORT_TEST_PORT`, `GUIDE_IMPORT_TEST_USER` and `GUIDE_IMPORT_TEST_PASSWORD` variables through a dedicated test environment file. The host must be `127.0.0.1`; the port must be explicit and valid. Before any migration/write, the test verifies the connected database identity, loopback server address, actual port, PostgreSQL major 18 and absence of public application tables. Provision and remove only that newly created database through a maintenance connection.

```powershell
node --env-file=.env.guide-import-test --test --test-concurrency=1 test/integration/guide-import.test.js
```

The private example file is not provided or generated here. Do not use the broad existing `npm run test:integration` command for this phase: other integration files have separate database-setup conventions. The dedicated suite runs existing migrations only in its verified empty target and uses synthetic publication/citation/vector fixtures; its production-draft test checks that the eight original publications remain effective.

Repository checks:

```powershell
npm run check
git diff --check
```

`git diff --check` ignores untracked files. The Phase 3 work also checked new files for whitespace errors and applied the installed formatter only to newly created implementation/test/documentation files.

## Official references and decisions

- [Node.js 24 filesystem API](https://nodejs.org/docs/latest-v24.x/api/fs.html): explicit reads, realpath resolution and regular-file checks.
- [Node.js 24 crypto API](https://nodejs.org/docs/latest-v24.x/api/crypto.html): SHA-256 over the exact canonical UTF-8 input.
- [TypeScript narrowing](https://www.typescriptlang.org/docs/handbook/2/narrowing.html): narrow unknown JSON before using typed fields.
- [node-postgres transactions](https://node-postgres.com/features/transactions): use one client for all transactional statements.
- [PostgreSQL 18 advisory locks](https://www.postgresql.org/docs/18/explicit-locking.html#ADVISORY-LOCKS) and [deferred constraints](https://www.postgresql.org/docs/18/sql-set-constraints.html): serialize imports and leave final constraint checking to the transaction.
- [PostgreSQL 18 CREATE DATABASE](https://www.postgresql.org/docs/18/sql-createdatabase.html): isolated tests were provisioned from `template0` through a maintenance connection.
- [Node.js test runner](https://nodejs.org/docs/latest-v24.x/api/test.html), [Prettier CLI](https://prettier.io/docs/cli) and [ESLint CLI](https://eslint.org/docs/latest/use/command-line-interface): existing tools, without dependency changes.
- [CommonMark 0.31.2](https://spec.commonmark.org/0.31.2/): reference for common Markdown constructs; the search projection does not claim full parser conformance.

The Node util documentation endpoint was inaccessible through the browsing tool during this cycle; no claim of checking that endpoint is made. UTF-8 decoding behaviour was additionally exercised by malformed-byte, BOM, Arabic and line-ending tests.
