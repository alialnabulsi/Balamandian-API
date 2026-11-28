# University Guide Phase 2 completion report

Developer: Mohammad Hani Abou Naasse. Repository: Balamandian-API. Branch: `feature/guide`. Date: 28 November 2026.

## Repository verification

The branch was `feature/guide` with a clean working tree at the start. HEAD remained `fe967a106c5539353a8b2c129e148e5e0f373281` (Guide/AI collaboration protocol). No fetch, checkout, commit, push, merge or deployment was performed. Final changes are newly created files under `data/guide/production/`; no tracked file was modified.

Applicable API AGENTS instructions, the full shared contract including the collaboration protocol, starter manifest, all eight Markdown articles, seed implementation and relevant foundation migrations were rechecked. Existing read-only test coverage was inspected; the foundation integration suite requires database writes and was deliberately not executed. Official Node.js 24 filesystem and crypto documentation was consulted for the scratch validation. The repository's installed Node.js v24.22.2 and Prettier v3.9.10 were used without changing dependencies.

## Delivered content and hierarchy

The separate version-1-schema production manifest contains 64 draft article records and 64 article files: 56 new identities and eight version-2 drafts retaining starter identities. The editorial register contains all 65 proposals. Wi-Fi remains editorial only; its reserved UUID and translation key are not imported or published.

| Section                       | Planned | Drafts | English | Arabic |
| ----------------------------- | ------- | ------ | ------- | ------ |
| Getting Started               | 5       | 5      | 5       | 0      |
| Academics & Registration      | 15      | 15     | 14      | 1      |
| Registrar & Documents         | 7       | 7      | 7       | 0      |
| Tuition & Financial Support   | 9       | 9      | 9       | 0      |
| Library & Research            | 10      | 10     | 10      | 0      |
| Student Services & Activities | 9       | 9      | 9       | 0      |
| Digital University Services   | 6       | 5      | 5       | 0      |
| Campus Life & Facilities      | 4       | 4      | 4       | 0      |
| Total                         | 65      | 64     | 63      | 1      |

Library & Research retains the existing Library Services child, with all ten library articles beneath it. Existing section UUIDs/slugs are preserved. New root UUIDs and new article UUIDs are fixed in the checked-in content. English display-label/order changes are prepared in the production manifest through existing section fields. Existing Arabic labels remain unchanged; missing labels use the contracted English fallback.

`registrar-services` and `student-forms` relocate only in version-2 drafts. No version-1 records were edited. Because nothing was imported or published, no database section, publication pointer, bookmark or citation changed.

## Publication readiness

41 articles are candidates for review of their limited verified text; 23 drafts are partially verified; one proposal is blocked. All 64 manifest directives remain `draft`. Candidate status is an editorial assessment, not publication approval. Many articles deliberately provide precise official routing rather than reproduce an unsupported complete procedure.

### Candidates for publication review

| No. | Slug                            | Priority |
| --- | ------------------------------- | -------- |
| 1   | `current-students-start`        | P0       |
| 3   | `academic-advising`             | P0       |
| 4   | `international-student-support` | P0       |
| 5   | `university-offices`            | P0       |
| 6   | `academic-calendar`             | P0       |
| 7   | `academic-calendar-ar`          | P0       |
| 8   | `university-catalogue`          | P0       |
| 9   | `course-offering`               | P0       |
| 12  | `undergraduate-credit-load`     | P0       |
| 13  | `undergraduate-grades`          | P0       |
| 15  | `repeating-courses`             | P0       |
| 17  | `change-major`                  | P1       |
| 19  | `academic-integrity-copyright`  | P0       |
| 20  | `responsible-ai-use`            | P0       |
| 21  | `registrar-services`            | P0       |
| 22  | `student-forms`                 | P0       |
| 27  | `academic-petitions`            | P0       |
| 30  | `financial-aid-application`     | P0       |
| 33  | `athletic-scholarships`         | P1       |
| 35  | `graduate-assistantships`       | P1       |
| 36  | `donor-funded-scholarships`     | P1       |
| 37  | `library-borrowing`             | P0       |
| 39  | `library-catalogue-databases`   | P0       |
| 40  | `library-off-campus`            | P0       |
| 41  | `library-course-reserves`       | P1       |
| 42  | `library-ill-intercampus`       | P1       |
| 44  | `library-training-help`         | P1       |
| 45  | `library-study-spaces-conduct`  | P1       |
| 46  | `library-thesis-deposit`        | P1       |
| 47  | `student-affairs`               | P0       |
| 48  | `clubs-societies`               | P1       |
| 49  | `student-committees`            | P1       |
| 50  | `athletics-recreation`          | P1       |
| 51  | `career-support`                | P0       |
| 52  | `counseling-services`           | P0       |
| 54  | `accessibility-inclusion`       | P0       |
| 55  | `sexual-harassment-support`     | P0       |
| 58  | `moodle-access`                 | P0       |
| 61  | `ethical-it-use`                | P0       |
| 62  | `student-housing-application`   | P0       |
| 65  | `campus-facilities-services`    | P1       |

### Partially verified drafts

| No. | Slug                              | Reason                                                                                                                                               |
| --- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2   | `first-registration-checklist`    | Fall 2026 PDF is scanned; its detailed checklist is not verified. No deposit, medical, insurance or clearance requirement is asserted here.          |
| 10  | `course-registration`             | Scanned Fall 2026 instructions not fully read; upcoming-semester procedure not established.                                                          |
| 11  | `drop-add-withdrawal`             | Calendar dates and generic withdrawal-week rule require reconciliation. No disputed deadline reproduced.                                             |
| 14  | `incomplete-makeup`               | Faculty-specific arrangements and current completion dates require confirmation.                                                                     |
| 16  | `academic-standing`               | Faculty progression and probation details are incomplete for unavailable catalogue sections.                                                         |
| 18  | `graduate-study-rules`            | Unavailable faculty sections and degree-specific exceptions prevent a complete procedural summary.                                                   |
| 23  | `transcript-request`              | Live request workflow, fees, delivery options and processing times remain unverified.                                                                |
| 24  | `enrollment-certificates`         | Enrollment-certificate types, wording and submission process need confirmation.                                                                      |
| 25  | `third-party-document-collection` | Scanned form content and current identification/submission requirements not verified.                                                                |
| 26  | `graduation-diploma-clearance`    | Complete current clearance sequence and faculty graduation notices unavailable.                                                                      |
| 28  | `tuition-fees-payments`           | Current account-specific fees, currencies, deadlines and deferral workflow not verified.                                                             |
| 29  | `tuition-refunds`                 | Reconcile financial timeline with academic calendar; no refund percentages or automatic entitlement asserted.                                        |
| 31  | `sibling-grants`                  | Financial Support distinguishes undergraduate/graduate renewal conditions; catalogue sibling wording differs. Thresholds and award amounts excluded. |
| 32  | `merit-scholarships`              | Catalogue and Financial Support differ in renewal interval and strict/inclusive threshold wording; disputed criteria and percentages excluded.       |
| 34  | `student-work-program`            | The 2018-2019 guide is excluded; current application routing, eligibility and operating details need reconciliation.                                 |
| 38  | `library-opening-hours`           | Static and live weekly schedules need reconciliation; no opening-time promise.                                                                       |
| 43  | `library-printing`                | Price changed between Phase 1 and current source retrieval; amounts omitted. Confirm quota and campus scope before procedural publication.           |
| 53  | `health-services-insurance`       | Current physician schedule, insurance form content, coverage and campus availability not verified.                                                   |
| 56  | `sis-access`                      | SIS destination and authenticated workflow not verified; no account activation or recovery procedure asserted.                                       |
| 57  | `university-email`                | Current activation, MFA and recovery procedures unverified; detailed setup deferred.                                                                 |
| 60  | `it-helpdesk`                     | Helpdesk destination and ticket/recovery workflow not verified.                                                                                      |
| 63  | `student-housing-rules`           | Linked general policy is dated July 2020; precedence over residence-specific documents unconfirmed.                                                  |
| 64  | `campus-circulation-transport`    | Current permits, gate rules and operating schedules not verified; old circulation detail excluded.                                                   |

### Blocked proposal

| No. | Slug          | Reason                                                                                                    |
| --- | ------------- | --------------------------------------------------------------------------------------------------------- |
| 59  | `campus-wifi` | No reliable eligible public evidence for actionable Wi-Fi setup. No article or importable record created. |

## Source verification and unresolved information

The source register records 39 eligible official public resources, source editions, actual check dates, methods and direct HTTP status/hash observations where available. Thirty public HTML pages were retrieved successfully for this phase. Relevant public PDF sections were checked with the web tool. Phase 1 research was reused, with targeted source rechecks rather than another broad investigation. The register records which claims are supported and which details remain unresolved for every proposal.

- Several 2026-2027 faculty catalogue sections remain In Progress. Faculty-specific load, standing and programme requirements are not inferred from general rules.
- Financial Support and catalogue scholarship descriptions differ in renewal wording and timing. Disputed sibling/merit thresholds, percentages and renewal rules are omitted.
- The calendar and generic withdrawal-period rule need authoritative reconciliation. No computed cutoff is published in the drafts.
- Student Work Guide is explicitly 2018-2019. Current application routing needs confirmation; archived operational rules are excluded.
- The general housing policy states a July 2020 update, alongside residence-specific documents. Current precedence, curfews, deposits and penalties remain unverified.
- The publicly linked IT Procedures PDF carries a restrictive notice and 2020 pandemic context. It is excluded, leaving Wi-Fi setup blocked.
- International-student support routing is verified; pandemic-era travel and unverified immigration instructions are excluded.
- The current printing PDF differs from the Phase 1 retrieval in its stated price. No price is transcribed; current fees and quotas need confirmation.
- Static library hours and the live weekly destination need reconciliation. Articles identify the branch/season and confirmation route rather than guarantee hours.
- Scanned registration and document-release PDFs, authenticated SIS functions and several form/helpdesk destinations have not been fully verified. No authenticated-only evidence is included.
- Counseling page wording mixes walk-in and remote appointment language. The draft gives the verified support route without promising availability.
- Campus/contact inconsistencies remain outside article claims; no contact numbers, personal staff details or office-hour promises were fabricated.

## Representative completed drafts

- [Responsible AI use](../articles/responsible-ai-use.md): university policy scope, course-level instructions and information handling, with PDF locators.
- [Interlibrary and inter-campus loans](../articles/library-ill-intercampus.md): distinct request purposes and the supported inter-campus hold steps.
- [Library borrowing](../articles/library-borrowing.md): ID, circulation, renewal and reservation guidance without volatile charges.
- [Career support](../articles/career-support.md): substantive current service page, with faculty internship-credit limits distinguished.
- [Registrar overview](../articles/registrar-services.md): existing immutable identity, new draft revision and prepared section relocation.
- [Arabic calendar](../articles/academic-calendar-ar.md): preserved calendar translation identity with an independently readable Arabic draft.

## Validation and foundation preservation

See [validation-report.md](validation-report.md) for checks, original byte hashes and all canonical draft fingerprints. Strict offline validation passed for schema shape, uniqueness, hierarchy, paths, UTF-8, sources, draft directives, applicability, editorial alignment and canonical hashing. The new directory passed the focused Prettier check.

All 35 protected files matched the hashes captured before content creation, including the original manifest and eight Markdown files, seed implementation, all 21 SQL migrations, technical contract and dependency manifests. `git diff --name-only HEAD` remained empty. The unchanged seed explicitly reads only the original eight-article dataset; the production directory cannot be discovered by that code path.

## Ali's indexing and citation compatibility

No AI module, indexer, embedding profile, schema, shared contract, composition, dependency, authentication or navigation file changed. No current AI evidence changed because no dataset record was imported or published. The Guide remains independent of OpenAI.

Future indexing continues through `guide_published_article` and `ai_current_article_chunk`. All article sources have stable keys and locators; exact immutable revision/source tuples remain the citation anchor. Essential qualifications occur in article paragraphs, not only metadata. Editorial files and this report must never become retrieval evidence.

Existing translation keys are untouched, including all six null keys. New English keys are chosen as the approved slug before identity establishment. No new translation architecture is proposed.

Before publication, coordinate the approved revision list and reindexing expectations with Ali. A new published revision or withdrawal requires current-evidence revalidation. Academic-year metadata alone does not expire an article: the contracted current-publication view uses explicit validity instants. No unsupported year-boundary timestamp was invented. If drafts are imported before approval, subsequent publication requires higher revisions rather than editing imported rows.

## Limitations and next steps

1. Review the 41 candidates against their deliberately bounded scope; complete Arabic review for the existing Arabic identity.
2. Resolve the 23 partial-verification cases and obtain a suitable public Wi-Fi guide. Improve procedural coverage only when evidence supports it.
3. Recheck mutable links, source editions, numerical rules and applicability immediately before publication.
4. Implement the production importer only in the separately authorized phase. Verify section metadata updates, source validation and canonical replay/conflict behaviour in isolation.
5. Approve publication directives and temporal windows, then validate publication, indexing, retrieval and historical citations together. Merge Guide first under the existing collaboration protocol.

No application database was queried or modified. No seed, migration, production importer, Guide API, Flutter screen, OpenAI request or indexer was run. The Scheduler issue and Ali's work were untouched. No shared change requires approval for the content already prepared; future shared changes remain subject to the contract.

## Complete created-file inventory

All paths below are relative to `data/guide/production/`. No existing files were modified.

- `README.md`
- `articles/academic-advising.md`
- `articles/academic-calendar-ar.md`
- `articles/academic-calendar.md`
- `articles/academic-integrity-copyright.md`
- `articles/academic-petitions.md`
- `articles/academic-standing.md`
- `articles/accessibility-inclusion.md`
- `articles/athletic-scholarships.md`
- `articles/athletics-recreation.md`
- `articles/campus-circulation-transport.md`
- `articles/campus-facilities-services.md`
- `articles/career-support.md`
- `articles/change-major.md`
- `articles/clubs-societies.md`
- `articles/counseling-services.md`
- `articles/course-offering.md`
- `articles/course-registration.md`
- `articles/current-students-start.md`
- `articles/donor-funded-scholarships.md`
- `articles/drop-add-withdrawal.md`
- `articles/enrollment-certificates.md`
- `articles/ethical-it-use.md`
- `articles/financial-aid-application.md`
- `articles/first-registration-checklist.md`
- `articles/graduate-assistantships.md`
- `articles/graduate-study-rules.md`
- `articles/graduation-diploma-clearance.md`
- `articles/health-services-insurance.md`
- `articles/incomplete-makeup.md`
- `articles/international-student-support.md`
- `articles/it-helpdesk.md`
- `articles/library-borrowing.md`
- `articles/library-catalogue-databases.md`
- `articles/library-course-reserves.md`
- `articles/library-ill-intercampus.md`
- `articles/library-off-campus.md`
- `articles/library-opening-hours.md`
- `articles/library-printing.md`
- `articles/library-study-spaces-conduct.md`
- `articles/library-thesis-deposit.md`
- `articles/library-training-help.md`
- `articles/merit-scholarships.md`
- `articles/moodle-access.md`
- `articles/registrar-services.md`
- `articles/repeating-courses.md`
- `articles/responsible-ai-use.md`
- `articles/sexual-harassment-support.md`
- `articles/sibling-grants.md`
- `articles/sis-access.md`
- `articles/student-affairs.md`
- `articles/student-committees.md`
- `articles/student-forms.md`
- `articles/student-housing-application.md`
- `articles/student-housing-rules.md`
- `articles/student-work-program.md`
- `articles/third-party-document-collection.md`
- `articles/transcript-request.md`
- `articles/tuition-fees-payments.md`
- `articles/tuition-refunds.md`
- `articles/undergraduate-credit-load.md`
- `articles/undergraduate-grades.md`
- `articles/university-catalogue.md`
- `articles/university-email.md`
- `articles/university-offices.md`
- `editorial/README.md`
- `editorial/phase2-report.md`
- `editorial/register.json`
- `editorial/sources.json`
- `editorial/validation-report.md`
- `manifest.json`
