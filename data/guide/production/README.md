# Production Guide knowledge dataset

Developer: Mohammad Hani Abou Naasse. Branch: `feature/guide`. Research checked: 28 November 2026.

This is an unimported editorial draft dataset. It contains 64 draft revision records and 64 Markdown files. The separate editorial register preserves all 65 approved article proposals; campus Wi-Fi remains blocked and has no article file or manifest entry.

## Foundation isolation

The original `../manifest.json` and `../articles/` remain byte-for-byte unchanged. `src/scripts/seed-guide.ts` reads that exact manifest and the eight explicit Markdown paths; it does not discover this directory. `npm run guide:seed` remains the original eight-article foundation operation. Do not run it to import this dataset.

This manifest uses the existing `schemaVersion: 1` contract. It is a partial production revision set, not a replacement history or a new dataset schema. All eight existing identities have version-2 drafts; the other 56 included identities start at version 1. No historical version is copied into this manifest. The Wi-Fi proposal has a reserved identity only in the editorial register.

## Hierarchy and relocation

The manifest declares the complete desired section graph using existing supported section fields. It preserves the four existing section identities and prepares English root-label and sort-order updates. Existing Arabic labels are retained; new sections use English fallback until reviewed translations are supplied. The `library-services` subsection and its parent remain unchanged.

The `registrar-services` and `student-forms` version-2 drafts reference `registrar-documents`. Their current publications stay in their old section until an approved new publication is imported. Do not alter their version-1 section values. A future importer must apply supported section metadata updates; the foundation seed intentionally preserves existing section edits and is not that importer.

## Review and publication

Use `editorial/register.json` to distinguish candidates, partially verified drafts and the blocked proposal. Candidate means ready for review of the limited text actually written; it does not approve omitted fees, deadlines, thresholds or authenticated workflows. Narrow source-routing articles are deliberate where detailed public evidence is absent or contradictory.

All included records have `publication: draft`. Nothing in this directory has been imported, published or indexed. Importing these drafts later would preserve existing published starter revisions and keep new identities invisible to current-publication retrieval. If a draft revision has already been imported, publishing requires a new higher revision; never change an imported version's directive or hash. Before any first import, recheck links, approve the exact content and follow the agreed lifecycle.

## Identities and translations

Existing UUIDs, slugs, locales and translation keys are preserved. New English identities use their approved slug as translation key, chosen before identity creation. The six null starter translation keys remain null. The existing calendar pair remains the only bilingual pair. A future Arabic translation needs its own unique UUID/slug and the already chosen shared key where supported. No translation backfill or architecture change is included.

## Sources and applicability

Every draft contains eligible official HTTPS source metadata, precise section/page locators and source links in its Markdown. The actual claim-check date is `2026-11-28`. A retrieval date does not make an undated policy current for every student. Academic-year metadata is present only for content tied to the 2026-2027 catalogue or registration directory. No unsupported start/end instant is invented; year-specific content must be reviewed before future-year reuse.

Only public page explanations and university policy text support the articles. No private records, authenticated screens, licensed articles, account data or restrictive IT document content enters the corpus. Linked forms and vendor platforms are destinations, not automatically verified evidence.

## AI and canonical hashing

Only manifest-referenced article Markdown is potential evidence. `editorial/`, this README, raw source pages and validation reports must never be indexed. Ali's indexer continues to read `guide_published_article`, not directories or this manifest. Scope qualifiers are retained in article paragraphs; sources and citations stay attached to exact immutable revisions.

The manifest does not introduce a `recordHash` field. Future imports must derive the contracted digest from actual Markdown content: ordered fields `id`, `slug`, `sectionId`, `locale`, `translationKey`, `version`, `title`, `summary`, `markdown`, `tags`, `sources`, `verifiedOn`, `publication`, `academicYear`, `validFrom`, `validUntil`; LF-normalized Markdown preserving its final newline; trimmed/deduplicated/default-JavaScript-sorted tags; sources sorted by key and serialized as `key`, `url`, `label`, `locator`; absent optionals as null; UTC ISO milliseconds for applicability instants; SHA-256 over UTF-8 `JSON.stringify`. Do not hash file paths instead of content.

## Validation boundary

Focused offline checks and canonical digest calculations are recorded in `editorial/validation-report.md`. No general importer, database validation, seed execution, embedding run or application modification is included. Review `editorial/phase2-report.md` for counts, file inventory and remaining work.
