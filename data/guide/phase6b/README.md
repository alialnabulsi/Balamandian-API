# University Guide Phase 6B release proposal

Prepared for Mohammad Hani Abou Naasse on `feature/guide`, reviewed 28 November 2026. Publication approval is pending. Nothing in this directory has been imported or published.

## Explicit datasets

- `draft-manifest.json` describes all 100 reviewed records as drafts, including 13 remaining partial drafts.
- `publication-manifest.json` describes only the 87 individually reviewed publication candidates. This is the proposed release input, subject to explicit approval and target-database preflight.
- Both manifests reference the same UTF-8 Markdown files in `articles/`. The importer reads the explicitly selected manifest; it does not discover articles recursively. The 13 files omitted from the publication manifest are not release input.
- `editorial/` contains review decisions, source receipts, limitations, integrity evidence and the AI handoff. It is not student content, an importer manifest or AI retrieval evidence.

The original `data/guide/manifest.json`, starter Markdown and seed remain unchanged. The previous `data/guide/production/` snapshot is also preserved byte for byte. All eight root sections and the existing Library Services child retain their identities, parent relationships and order. Missing Arabic section labels are supplied in this proposal.

## Revision lifecycle

Every existing article preserves its UUID, slug, locale and translation key. This review reserves a higher draft version than the previous production draft; a proposed publication reserves another higher version because the publication directive is part of the canonical hash. New identities use draft version 1 and proposed publication version 2. Gaps in revision numbers are permitted; intermediate drafts need not be imported.

Do not change a previously imported version's content, sources, applicability or publication directive. Do not change this proposal after approval without regenerating its hashes and obtaining approval for the changed proposal. Local history was checked, but actual database revision compatibility remains a later preflight because this phase makes no database connection.

## Evidence and applicability

Sources are official public University of Balamand HTTPS resources. Verification dates reflect actual research on 28 November 2026. Source hashes record fetched bytes; they do not establish that an undated page is current or that a conflicting rule has been resolved. Relevant sections were reviewed, rather than every page of every document.

Articles distinguish university-wide, faculty, campus and student-level scope. Catalogue references use 2026–2027. No unsupported activation or expiry timestamp is invented: `academicYear` is descriptive metadata, not an automatic expiry rule. Recheck mutable information before release. The 2027–2028 Admission Guide and archived setup/work documents do not establish current 2026–2027 requirements.

Arabic records are editorial translations based on the same sources as their English partners; they are not official university translations. Existing null translation keys remain null. The six deferred pairing decisions are recorded in `editorial/register.json`.

## Review artifacts

- [Final report](editorial/phase6b-report.md): counts, complete candidate/held lists, source issues, implementation sequence and protection evidence.
- [Article register](editorial/register.json): all 100 individual decisions, scopes and remaining limits; blocked Wi-Fi proposal and translation decisions.
- [Official source register](editorial/sources.json): URLs, precise cited locators, fetch receipts and exclusions.
- [Validation](editorial/validation.json) and [canonical hashes](editorial/canonical-hashes.json): offline checks and immutable revision tuples.
- [Release approval record](editorial/release-approval.json): exact publication manifest and bundle digests; pending approval.
- [AI handoff](editorial/ai-handoff.json): exact 87 article identities, proposed versions, hashes and incremental workload for Ali.

## Database-free validation

Use the existing built importer; no dependency or build change is needed:

```powershell
node dist/scripts/import-guide.js --validate --manifest data/guide/phase6b/draft-manifest.json
node dist/scripts/import-guide.js --validate --manifest data/guide/phase6b/publication-manifest.json
```

Validation checks structure and canonical input, not source truth or actual database state. See the final report for the proposed post-approval procedure. Do not import the draft manifest, execute the indexer, or connect to the recovery database as part of this preparation.
