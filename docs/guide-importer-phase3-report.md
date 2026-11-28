# University Guide Phase 3 implementation report

Developer: Mohammad Hani Abou Naasse. Repository: Balamandian-API. Branch: `feature/guide`. Date: 28 November 2026.

## Repository status and scope

HEAD remains `fe967a106c5539353a8b2c129e148e5e0f373281`. At the start, the only uncommitted work was the approved 71-file Phase 2 dataset under `data/guide/production/`. Those files were preserved byte-for-byte. Phase 3 creates ten additional files; no existing tracked file was modified. No commit, push, merge or deployment was performed.

Applicable AGENTS instructions, the complete Guide/AI contract and collaboration protocol, README, architecture, original manifest/seed, production manifest/validation report, migrations 0018–0021, database config/pool/transaction conventions and existing tests were inspected. Ancestor/nested instruction discovery found no additional applicable API instructions beyond the root AGENTS file.

## Files created

| File                                      | Responsibility                                                                  |
| ----------------------------------------- | ------------------------------------------------------------------------------- |
| `src/scripts/import-guide.ts`             | Explicit validation/import CLI and safe configuration/error handling            |
| `src/modules/guide/guide-import.types.ts` | Feature-local records, counts and diagnostics                                   |
| `src/modules/guide/guide-dataset.ts`      | Complete offline input validation and canonical hashing                         |
| `src/modules/guide/guide-markdown.ts`     | Dependency-free visible-text search projection                                  |
| `src/modules/guide/guide-importer.ts`     | Locked transaction, identity/revision planning and immutable inserts            |
| `test/support/guide-import-fixture.js`    | Synthetic temporary dataset fixtures and bounded cleanup                        |
| `test/guide-import.test.js`               | Database-free validation, hashing, paths, production fingerprints and CLI tests |
| `test/integration/guide-import.test.js`   | Explicit isolated-target PostgreSQL lifecycle tests                             |
| `docs/guide-importer.md`                  | Maintainer commands, validation/transaction semantics and limitations           |
| `docs/guide-importer-phase3-report.md`    | This implementation/verification report                                         |

No original dataset, Phase 2 file, seed, migration, contract, dependency manifest, authentication, composition, HTTP API, Flutter or AI-owned implementation was modified. No new migration or npm script was added. The task-local provisioning and preservation scripts lived outside the repository and are not new production infrastructure.

## Architecture and validation

The filesystem loader works without database configuration. It validates all records and explicitly referenced regular UTF-8 files before the transactional service connects. It rejects unsupported fields/schema, ambiguous duplicate JSON properties, normalized identity collisions, invalid hierarchies/relationships, invalid locale/keys/revisions, unsafe paths, malformed sources, invalid dates and invalid applicability intervals. Unknown editorial/research files are never scanned.

The CLI requires an explicit manifest and mode. Validation-only mode does not read private configuration or connect to a database. Import mode uses the existing configuration and pool helpers, checks PostgreSQL 18 and delegates to the same validated service. No source HTTP requests are made; URL structure is checked without claiming factual, public-access or editorial verification.

The search projection preserves readable text for common Markdown constructs. Full normalized Markdown remains stored and hashed. The projection is not a complete CommonMark renderer or sanitizer; complex extensions/nesting can leave formatting residue. This is documented rather than introducing an unapproved Markdown dependency.

See [maintainer documentation](guide-importer.md) for the full rules and official references consulted. The Node util documentation endpoint was inaccessible through the browsing tool; malformed UTF-8, BOM, Arabic and newline behaviour was verified with automated tests. No claim of accessing that endpoint is made.

## Exact commands

Commands run from the API root:

```powershell
npm run build
node dist/scripts/import-guide.js --validate --manifest data/guide/manifest.json
node dist/scripts/import-guide.js --validate --manifest data/guide/production/manifest.json
node --test test/guide-import.test.js
npm run check
git diff --check
```

The dedicated integration invocation executed by the task-local provisioning harness, with explicit private `GUIDE_IMPORT_TEST_*` variables in the child environment:

```powershell
node --test --test-concurrency=1 test/integration/guide-import.test.js
```

The compiled CLI success path was also exercised in that isolated database using a synthetic draft manifest. Documented future import syntax, not executed against the real application:

```powershell
node --env-file=.env.guide-import dist/scripts/import-guide.js --import --manifest data/guide/production/manifest.json
```

The example private environment file is not created by this change. Production import/publication still needs separate authorization. See the maintainer documentation for guarded test-target provisioning and configuration; never run the broad existing integration command against the normal application configuration for this phase.

## Canonical hashing

The implementation follows the contracted object field order and UTF-8 JSON serialization, lowercase UUIDs, LF-only newline normalization, sorted/deduplicated trimmed tags, source-key ordering, ordered source fields, null optionals and UTC millisecond instants. Markdown contents replace paths in the digest.

Verification passed for:

- All 64 existing Phase 2 canonical fingerprints.
- All eight hashes actually inserted by the unchanged starter seed in the isolated database.
- An independent Python-generated Arabic/UTF-8 golden vector: `b2f17bb3321e4956ca278adacc3e32bd9880f99d34d89a942c661af112c0485a`.
- Equivalent UUID case, line endings, tags, source order and offset timestamps.
- Meaningful changes to Markdown/final newline, summary, source locator and publication directive.

The initial golden-vector generation through a Windows shell pipe lost literal Arabic characters; it was corrected using explicit Unicode escapes in the independent generator. The final pinned test compares the intended UTF-8 bytes, and all golden/fingerprint checks pass.

## Transactional and revision behaviour

The importer uses one transaction/client with `pg_advisory_xact_lock(18022026, 2)`. Database identity and revision checks occur under that lock. Section metadata updates use existing fields; merged graph depths include omitted descendants. Omitted parent relationships/labels and omitted articles are retained.

Exact version/hash replay skips immutable rows, including historical exact replay after a later publication. Same-version changed content and missing older revisions are rejected. Existing slug, locale, translation key and section identities cannot change. Drafts advance latest while retaining the previous publication; publication updates the publication pointer; withdrawal clears it through a new revision.

The existing deferred constraints remain enabled. A synthetic deferred constraint failure at COMMIT demonstrated rollback of all section, identity, revision, source and pointer changes. Concurrent imports were observed waiting on the agreed lock and produced exactly one inserted revision plus one replay. No historical row, bookmark, citation, index row, chunk or embedding is deleted or rewritten.

Future and expired publications correctly disappear from the current views without reviving an earlier publication. As with any client, a lost commit acknowledgement can leave an uncertain outcome; exact replay is the safe recovery mechanism.

## Test database isolation evidence

The contract's local setup note names port 5433, but it was not listening. Read-only maintenance inspection found the installed local `postgresql-x64-18` service on port 5432, reporting `server_version_num=180000` and available pgvector `0.8.7`. Neither service configuration nor application `.env` was changed. The tests used that positively verified PostgreSQL 18 server, not a presumed PostgreSQL version based on the port number.

Final test target:

| Check                          | Observed result                                                                                                 |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| Database                       | `balamandian_guide_import_test_7438072169af4ab7ab53e1f4d24ee5b8`                                                |
| Host / actual server address   | `127.0.0.1`                                                                                                     |
| Port                           | `5432`                                                                                                          |
| Server major                   | PostgreSQL 18                                                                                                   |
| Creation                       | Newly generated name, absent before creation; cloned from `template0` through `postgres` maintenance connection |
| Pre-write test checks          | Exact connected database, loopback address, explicit port, PostgreSQL 18 and zero public application tables     |
| Test exit code                 | `0`                                                                                                             |
| Cleanup                        | Test database removed after the run                                                                             |
| Application database connected | No                                                                                                              |
| Recovery database connected    | No                                                                                                              |

All database-writing verification used a newly created target matching the dedicated random-name pattern. The test suite never falls back to application PG variables or the normal `.env`. The task-local harness read credentials privately but connected only to the maintenance database and its own disposable target. Failed preflight attempts at 5433 performed no database writes.

## Automated test results

The database-free suite passed **11/11 tests**. The database suite passed **12/12 scenario subtests**, with its parent test also passing: Node reports **13/13**, for **24 passing Node tests across the two commands**, with zero skips or failures in the final focused run.

| Required scenario                   | Result / evidence                                                                                   |
| ----------------------------------- | --------------------------------------------------------------------------------------------------- |
| 1. Valid new dataset                | Passed: identity, section, revision/source inserts and counts                                       |
| 2. Identical replay                 | Passed: no duplicate revisions, unchanged counts                                                    |
| 3. Same-version conflict            | Passed: changed hash rejected                                                                       |
| 4. Invalid identities/relationships | Passed: field matrix, cycles, parents, stored identity collisions                                   |
| 5. Atomic rollback                  | Passed: deferred synthetic failure at COMMIT leaves counts and current publication unchanged        |
| 6. Draft preserves publication      | Passed: version 1 remains current after version-2 draft                                             |
| 7. Higher publication               | Passed: higher published version becomes current                                                    |
| 8. Withdrawal                       | Passed: new unpublished directive clears pointer/current view                                       |
| 9. Future/expired applicability     | Passed: no current result and no fallback                                                           |
| 10. Historical revisions/sources    | Passed: exact source version/URL/locator remains joined to citation                                 |
| 11. Relocation/hierarchy            | Passed: Registrar draft relocation plus reparented ancestor and omitted descendant depths           |
| 12. Partial imports                 | Passed: omitted articles and section labels/parents preserved                                       |
| 13. Arabic/UTF-8                    | Passed: stored Arabic text and hashes, independent Unicode vector                                   |
| 14. Concurrent imports              | Passed: two waiters observed on the agreed advisory lock; one insert and one replay                 |
| 15. Unsafe paths                    | Passed: traversal, absolute paths, alternate streams, malformed UTF-8 and symlink/junction escapes  |
| 16. Starter compatibility           | Passed: seed hashes match, importer replay succeeds and seed replay remains zero inserts            |
| 17. Bookmarks/historical citations  | Passed: bookmarks and exact citations survive publication changes; index/chunk/vector rows retained |
| Additional: CLI success             | Passed: compiled import command against isolated target reports inserted draft counts               |
| Additional: CLI safety              | Passed: validate without config, nonzero invalid input, no private error echo                       |

Compilation and typechecking passed. Repository lint passed. Focused formatting of every new file passed, and whitespace checks passed for the new files as well as `git diff --check`.

`npm run check` exits nonzero solely because the pre-existing `docs/guide-ai-contract.md` fails the repository formatter. Its bytes/hash match the pre-work baseline exactly. The protected shared contract was not reformatted. No unrelated issue was repaired to make the global check green.

## Production dataset validation/import evidence

| Dataset          | Sections | Articles | Source references | Directives  |
| ---------------- | -------- | -------- | ----------------- | ----------- |
| Original starter | 4        | 8        | 10                | 8 published |
| Production       | 9        | 64       | 103               | 64 drafts   |

In the isolated database, seeding inserted eight starter revisions. Production import then inserted 64 draft revisions, including 56 new identities and eight starter updates, created five sections and updated three section labels/orderings. There were 72 total revisions, and the exact eight starter publication identities/versions/hashes remained unchanged. Replaying the production set reported 64 unchanged revisions. Re-running the seed inserted zero rows and preserved curated section metadata. Wi-Fi and editorial files were not ingested.

The production dataset was never imported into the application database, and no production publication directive was edited.

## Preservation evidence

All **271 pre-existing file hashes** matched before and after this phase, including all **71 Phase 2 files**, original starter files, seed, migrations 0001–0021, contract and dependency manifests. All original identity/translation decisions remain intact.

| Protected item            | SHA-256                                                            |
| ------------------------- | ------------------------------------------------------------------ |
| Original starter manifest | `65a1143a7fe935073401ea107762b895805214ff1e9250ad40ac67ee5138447b` |
| Original starter seed     | `d8db5c16e701172e370ca11d3b16a6bf820bc226a5d124848364406291b7f802` |
| Shared contract           | `ddb53d2b710a07f7cafff5c931cad7ee97a89901645f0854c60a04dcd2b723ec` |
| Phase 2 71-file aggregate | `65e24493e505b259f316f5029148d4d3e98381276c6ea5ad471121e5b58a41dc` |

The aggregate hashes the sorted UTF-8 lines `relativePath + " " + fileSha256 + "\n"`. `git diff --name-only HEAD` remained empty because all changes in this phase are newly created files. Original `.env` was read privately for isolated-test credentials and never written. No SQL was issued to either the application database or recovery database, so this work made no changes to their records.

## Ali compatibility and next steps

`guide_published_article` and `ai_current_article_chunk` semantics are unchanged. Exact article/revision/source citation references remain intact; tests demonstrate retained bookmarks, citations and synthetic index/chunk/vector rows through update and withdrawal operations. No indexer, embedding, provider, retrieval, API or Flutter work was added, and the importer never invokes indexing. No current application evidence changed.

The remaining limits are the documented conservative Markdown search projection, the existing global contract formatting failure, the local port note discrepancy and Phase 2 editorial/source gaps. Structural import validation cannot resolve factual university-policy conflicts or authorize publication.

Review this importer architecture and results before Guide API work. Coordinate any shared contract/configuration documentation correction separately. For a later authorized content import, recheck sources, approve the exact directives and applicability, verify an explicitly selected target, and exercise the agreed publication/index/citation lifecycle with Ali. No production import, article publication, Guide API or deployment is implied by this completed phase.
