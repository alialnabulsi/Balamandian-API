# University Guide — Phase 6B review and proposed release

Developer: Mohammad Hani Abou Naasse. Prepared 28 November 2026. **Status: ready for architectural/content review; publication approval pending. No database connection, import, publication or AI indexing was performed.**

## Repository and scope

`Balamandian-API`, branch `feature/guide`, HEAD `fe967a106c5539353a8b2c129e148e5e0f373281`. Sibling Flutter repository remains on `feature/guide`, HEAD `55cd2a16d94b3fe98e496b62baa282546b683184`.

Applicable instructions, the full Guide/AI contract including the Parallel Development and Collaboration Protocol, previous research/editorial reports, all 64 previous article bodies, source registers, manifests, seed/importer and relevant immutable foundation lifecycle were inspected. The initial working tree already contained Guide implementation and dataset work. This phase preserves that work and adds only `data/guide/phase6b/`.

## 1. Final counts and section hierarchy

100 reviewed records: **78 English and 22 Arabic**. Proposed publication: **87 records, 65 English and 22 Arabic**. Thirteen English records remain partial drafts. Campus Wi-Fi is a separately blocked proposal, outside both manifests and the 100-record total.

The approved eight roots and existing Library Services child retain UUIDs, slugs, parents, English labels and ordering. Missing Arabic section labels are added without changing existing labels. Library child records are included in the root totals below. All release roots contain content. The targets are flexible; unsupported digital/campus details were not invented to fill quotas.

| Section                       | Draft EN | Draft AR | Total reviewed | Release EN | Release AR | Release total |
| ----------------------------- | -------- | -------- | -------------- | ---------- | ---------- | ------------- |
| Getting Started               | 9        | 2        | 11             | 9          | 2          | 11            |
| Academics & Registration      | 18       | 2        | 20             | 14         | 2          | 16            |
| Registrar & Documents         | 7        | 3        | 10             | 5          | 3          | 8             |
| Tuition & Financial Support   | 10       | 2        | 12             | 5          | 2          | 7             |
| Library & Research            | 10       | 3        | 13             | 10         | 3          | 13            |
| Student Services & Activities | 12       | 4        | 16             | 11         | 4          | 15            |
| Digital University Services   | 5        | 3        | 8              | 5          | 3          | 8             |
| Campus Life & Facilities      | 7        | 3        | 10             | 6          | 3          | 9             |

## 2. Newly created article identities

36 new records: 15 new English topics and 21 Arabic translations. These have draft version 1 and proposed publication version 2. English/Arabic records are separate identities; language pairs are not counted as one article.

| Title                                                            | Slug                                  | Locale | Section                       |
| ---------------------------------------------------------------- | ------------------------------------- | ------ | ----------------------------- |
| Find your faculty, institute and department                      | university-faculties                  | en     | Getting Started               |
| Find an undergraduate programme and its campus                   | undergraduate-programmes              | en     | Getting Started               |
| Find graduate and professional programme information             | graduate-programmes                   | en     | Getting Started               |
| Check whether Freshman admission applies to you                  | freshman-admission-guidance           | en     | Getting Started               |
| Check prerequisites, co-requisites and registration restrictions | course-prerequisites                  | en     | Academics & Registration      |
| Understand undergraduate attendance responsibilities             | undergraduate-attendance              | en     | Academics & Registration      |
| Read the final examination schedule correctly                    | final-examination-guidance            | en     | Academics & Registration      |
| Check undergraduate graduation requirements                      | undergraduate-graduation-requirements | en     | Academics & Registration      |
| Prepare supporting documents for financial aid                   | financial-aid-documents               | en     | Tuition & Financial Support   |
| Choose the correct complaint or support route                    | student-complaint-channels            | en     | Student Services & Activities |
| Ask about exchange and international study opportunities         | exchange-study-opportunities          | en     | Student Services & Activities |
| Find volunteering and internship opportunities                   | volunteering-internship-opportunities | en     | Student Services & Activities |
| Identify the campus for your university visit                    | university-campuses                   | en     | Campus Life & Facilities      |
| Find an official campus contact                                  | campus-contact-directory              | en     | Campus Life & Facilities      |
| Find campus dining information                                   | campus-dining                         | en     | Campus Life & Facilities      |
| ابدأ من صفحة الطلاب الحاليين                                     | current-students-start-ar             | ar     | Getting Started               |
| التحضير للقاء المرشد الأكاديمي                                   | academic-advising-ar                  | ar     | Getting Started               |
| العثور على تعليمات التسجيل للفصل المناسب                         | course-registration-ar                | ar     | Academics & Registration      |
| طلب كشف العلامات الرسمي                                          | transcript-request-ar                 | ar     | Registrar & Documents         |
| تقديم طلب أكاديمي عبر نموذج الالتماس                             | academic-petitions-ar                 | ar     | Registrar & Documents         |
| تفويض شخص آخر باستلام وثائق جامعية                               | third-party-document-collection-ar    | ar     | Registrar & Documents         |
| البدء بطلب المساعدة المالية                                      | financial-aid-application-ar          | ar     | Tuition & Financial Support   |
| تحضير مستندات طلب المساعدة المالية                               | financial-aid-documents-ar            | ar     | Tuition & Financial Support   |
| اختيار أداة البحث في المكتبة                                     | library-catalogue-databases-ar        | ar     | Library & Research            |
| الوصول إلى موارد المكتبة من خارج الحرم                           | library-off-campus-ar                 | ar     | Library & Research            |
| طلب مساعدة أو تدريب على البحث في المكتبة                         | library-training-help-ar              | ar     | Library & Research            |
| التواصل مع مركز الإرشاد النفسي                                   | counseling-services-ar                | ar     | Student Services & Activities |
| الاستفادة من خدمات التوجيه المهني                                | career-support-ar                     | ar     | Student Services & Activities |
| طلب تيسيرات جامعية والإبلاغ عن التمييز                           | accessibility-inclusion-ar            | ar     | Student Services & Activities |
| الانضمام إلى الأندية والجمعيات الطلابية                          | clubs-societies-ar                    | ar     | Student Services & Activities |
| العثور على منصة Moodle المناسبة                                  | moodle-access-ar                      | ar     | Digital University Services   |
| الوصول إلى نظام معلومات الطلاب SIS                               | sis-access-ar                         | ar     | Digital University Services   |
| الاستخدام المسؤول لتقنية المعلومات                               | ethical-it-use-ar                     | ar     | Digital University Services   |
| الاستفسار عن السكن الجامعي والتقدّم إليه                         | student-housing-application-ar        | ar     | Campus Life & Facilities      |
| تحديد جهة الاستفسار عن خدمات الحرم والمرافق                      | campus-facilities-services-ar         | ar     | Campus Life & Facilities      |
| الاستفسار عن التنقّل والوصول إلى الحرم                           | campus-circulation-transport-ar       | ar     | Campus Life & Facilities      |

## 3. Existing articles reviewed or improved

All 64 previous production identities have an individual entry in [register.json](register.json), with scope, student purpose, review decision, sources, remaining limitations and proposed versions. All receive a higher draft revision with the actual review date and explicit scope. Existing UUIDs, slugs, locales and translation keys are preserved. The previous 41 publication candidates remain supported within their stated scopes. Ten of the previous 23 partial drafts become candidates only for the bounded purposes below; thirteen remain partial.

| Previously partial article      | Supported release scope                                                                                                                               |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| first-registration-checklist    | Narrowed to admission-category preparation; no expired Fall payment or future-semester checklist is asserted.                                         |
| course-registration             | Narrowed to semester-directory and advisor guidance; scanned Fall 2026 sheet visually reviewed as a dated reference, not current Spring instructions. |
| transcript-request              | Reviewed Registrar request service and routing; fees, delivery and turnaround remain excluded.                                                        |
| third-party-document-collection | Visually reviewed the live-linked public form; identity copies/signatures and the stated submission route are supported.                              |
| library-opening-hours           | Verified schedule navigation and branch/season distinctions; no actual opening-time promise or reconciliation of changing live hours.                 |
| library-printing                | Visually reviewed current public Main Campus policy; practical failure handling retained, mutable prices/quotas not promised.                         |
| sis-access                      | Verified the official public portal entry; no authenticated walkthrough, activation or recovery claim.                                                |
| university-email                | Verified public email routing and IT support contact; activation/MFA/recovery remain outside this entry guide.                                        |
| it-helpdesk                     | Verified portal routing and administrative IT service description; no private ticket workflow or SLA.                                                 |
| campus-circulation-transport    | Reviewed current catalogue Koura shuttle reference and responsible office; permits, timetables and parking rights remain excluded.                    |

Additional substantive revisions clarify undergraduate minimum/maximum credit-load distinctions, numerical grading versus transcript codes, library off-campus support contacts, course-reserve lending, and library training notice. Source locators for responsible AI use now include the actual student responsibilities and AI Use Statement pages. Existing Arabic calendar wording was checked. No disputed financial, calendar, incomplete-grade or faculty progression rule was promoted into publication.

The original eight starter identities are all present in the proposed publication manifest at version 4; their original seed files and historical version-1 content remain unchanged. The other 43 retained English production identities publish at version 3. The 36 newly created identities publish at version 2. Intermediate drafts need not be imported, and no previously imported version/directive is rewritten.

## 4. Complete proposed publication list

These 87 entries are candidates for approval, not current publications. UUIDs, canonical hashes and source keys for every row are in [ai-handoff.json](ai-handoff.json) and [canonical-hashes.json](canonical-hashes.json).

| Title                                                            | Slug                                  | Locale | Version | Section                       |
| ---------------------------------------------------------------- | ------------------------------------- | ------ | ------- | ----------------------------- |
| Start here: university student resources                         | current-students-start                | en     | 3       | Getting Started               |
| Prepare for your first university registration                   | first-registration-checklist          | en     | 3       | Getting Started               |
| Working with your academic advisor                               | academic-advising                     | en     | 3       | Getting Started               |
| International student support                                    | international-student-support         | en     | 3       | Getting Started               |
| Finding the right university office                              | university-offices                    | en     | 3       | Getting Started               |
| Finding the academic calendar                                    | academic-calendar                     | en     | 4       | Academics & Registration      |
| العثور على التقويم الأكاديمي                                     | academic-calendar-ar                  | ar     | 4       | Academics & Registration      |
| Finding the university catalogue                                 | university-catalogue                  | en     | 4       | Academics & Registration      |
| Finding semester course offerings                                | course-offering                       | en     | 3       | Academics & Registration      |
| Find the correct semester registration procedure                 | course-registration                   | en     | 3       | Academics & Registration      |
| Plan an undergraduate credit load                                | undergraduate-credit-load             | en     | 3       | Academics & Registration      |
| Interpret undergraduate grades and transcript codes              | undergraduate-grades                  | en     | 3       | Academics & Registration      |
| Repeating undergraduate courses                                  | repeating-courses                     | en     | 3       | Academics & Registration      |
| Changing your major                                              | change-major                          | en     | 3       | Academics & Registration      |
| Academic integrity and copyright                                 | academic-integrity-copyright          | en     | 3       | Academics & Registration      |
| Responsible use of AI in coursework and research                 | responsible-ai-use                    | en     | 3       | Academics & Registration      |
| Registrar documents and academic services                        | registrar-services                    | en     | 4       | Registrar & Documents         |
| Where to find student forms                                      | student-forms                         | en     | 4       | Registrar & Documents         |
| Requesting an official transcript                                | transcript-request                    | en     | 3       | Registrar & Documents         |
| Authorise another person to collect university documents         | third-party-document-collection       | en     | 3       | Registrar & Documents         |
| Submitting an academic petition                                  | academic-petitions                    | en     | 3       | Registrar & Documents         |
| Applying for and renewing financial aid                          | financial-aid-application             | en     | 3       | Tuition & Financial Support   |
| Athletic scholarships                                            | athletic-scholarships                 | en     | 3       | Tuition & Financial Support   |
| Graduate assistantships                                          | graduate-assistantships               | en     | 3       | Tuition & Financial Support   |
| Finding donor-funded scholarships                                | donor-funded-scholarships             | en     | 3       | Tuition & Financial Support   |
| Borrowing and renewing library materials                         | library-borrowing                     | en     | 4       | Library & Research            |
| Find the applicable library opening schedule                     | library-opening-hours                 | en     | 4       | Library & Research            |
| Finding books, journals and databases                            | library-catalogue-databases           | en     | 3       | Library & Research            |
| Access library resources from outside campus                     | library-off-campus                    | en     | 3       | Library & Research            |
| Find and use course-reserve materials                            | library-course-reserves               | en     | 3       | Library & Research            |
| Interlibrary and inter-campus loans                              | library-ill-intercampus               | en     | 3       | Library & Research            |
| Use Main Campus library printing and report problems             | library-printing                      | en     | 3       | Library & Research            |
| Arrange research help or library training                        | library-training-help                 | en     | 3       | Library & Research            |
| Study spaces, room reservations and library conduct              | library-study-spaces-conduct          | en     | 3       | Library & Research            |
| Preparing and depositing a thesis or project                     | library-thesis-deposit                | en     | 3       | Library & Research            |
| Finding Office of Student Affairs services                       | student-affairs                       | en     | 4       | Student Services & Activities |
| Joining clubs and organizing activities                          | clubs-societies                       | en     | 3       | Student Services & Activities |
| Participating in student committees                              | student-committees                    | en     | 3       | Student Services & Activities |
| Athletics, wellness and recreation                               | athletics-recreation                  | en     | 3       | Student Services & Activities |
| Career guidance, internships and employment resources            | career-support                        | en     | 3       | Student Services & Activities |
| Accessing counseling services                                    | counseling-services                   | en     | 3       | Student Services & Activities |
| Accessibility, accommodations and inclusion                      | accessibility-inclusion               | en     | 3       | Student Services & Activities |
| Reporting sexual harassment and finding support                  | sexual-harassment-support             | en     | 3       | Student Services & Activities |
| Accessing the Student Information System                         | sis-access                            | en     | 3       | Digital University Services   |
| Accessing university email                                       | university-email                      | en     | 3       | Digital University Services   |
| Accessing Moodle                                                 | moodle-access                         | en     | 3       | Digital University Services   |
| Getting IT help and account support                              | it-helpdesk                           | en     | 3       | Digital University Services   |
| Responsible use of university IT                                 | ethical-it-use                        | en     | 3       | Digital University Services   |
| Applying for student housing                                     | student-housing-application           | en     | 3       | Campus Life & Facilities      |
| Campus access, parking and transport                             | campus-circulation-transport          | en     | 3       | Campus Life & Facilities      |
| Campus facilities, food and maintenance support                  | campus-facilities-services            | en     | 3       | Campus Life & Facilities      |
| Find your faculty, institute and department                      | university-faculties                  | en     | 2       | Getting Started               |
| Find an undergraduate programme and its campus                   | undergraduate-programmes              | en     | 2       | Getting Started               |
| Find graduate and professional programme information             | graduate-programmes                   | en     | 2       | Getting Started               |
| Check whether Freshman admission applies to you                  | freshman-admission-guidance           | en     | 2       | Getting Started               |
| Check prerequisites, co-requisites and registration restrictions | course-prerequisites                  | en     | 2       | Academics & Registration      |
| Understand undergraduate attendance responsibilities             | undergraduate-attendance              | en     | 2       | Academics & Registration      |
| Read the final examination schedule correctly                    | final-examination-guidance            | en     | 2       | Academics & Registration      |
| Check undergraduate graduation requirements                      | undergraduate-graduation-requirements | en     | 2       | Academics & Registration      |
| Prepare supporting documents for financial aid                   | financial-aid-documents               | en     | 2       | Tuition & Financial Support   |
| Choose the correct complaint or support route                    | student-complaint-channels            | en     | 2       | Student Services & Activities |
| Ask about exchange and international study opportunities         | exchange-study-opportunities          | en     | 2       | Student Services & Activities |
| Find volunteering and internship opportunities                   | volunteering-internship-opportunities | en     | 2       | Student Services & Activities |
| Identify the campus for your university visit                    | university-campuses                   | en     | 2       | Campus Life & Facilities      |
| Find an official campus contact                                  | campus-contact-directory              | en     | 2       | Campus Life & Facilities      |
| Find campus dining information                                   | campus-dining                         | en     | 2       | Campus Life & Facilities      |
| ابدأ من صفحة الطلاب الحاليين                                     | current-students-start-ar             | ar     | 2       | Getting Started               |
| التحضير للقاء المرشد الأكاديمي                                   | academic-advising-ar                  | ar     | 2       | Getting Started               |
| العثور على تعليمات التسجيل للفصل المناسب                         | course-registration-ar                | ar     | 2       | Academics & Registration      |
| طلب كشف العلامات الرسمي                                          | transcript-request-ar                 | ar     | 2       | Registrar & Documents         |
| تقديم طلب أكاديمي عبر نموذج الالتماس                             | academic-petitions-ar                 | ar     | 2       | Registrar & Documents         |
| تفويض شخص آخر باستلام وثائق جامعية                               | third-party-document-collection-ar    | ar     | 2       | Registrar & Documents         |
| البدء بطلب المساعدة المالية                                      | financial-aid-application-ar          | ar     | 2       | Tuition & Financial Support   |
| تحضير مستندات طلب المساعدة المالية                               | financial-aid-documents-ar            | ar     | 2       | Tuition & Financial Support   |
| اختيار أداة البحث في المكتبة                                     | library-catalogue-databases-ar        | ar     | 2       | Library & Research            |
| الوصول إلى موارد المكتبة من خارج الحرم                           | library-off-campus-ar                 | ar     | 2       | Library & Research            |
| طلب مساعدة أو تدريب على البحث في المكتبة                         | library-training-help-ar              | ar     | 2       | Library & Research            |
| التواصل مع مركز الإرشاد النفسي                                   | counseling-services-ar                | ar     | 2       | Student Services & Activities |
| الاستفادة من خدمات التوجيه المهني                                | career-support-ar                     | ar     | 2       | Student Services & Activities |
| طلب تيسيرات جامعية والإبلاغ عن التمييز                           | accessibility-inclusion-ar            | ar     | 2       | Student Services & Activities |
| الانضمام إلى الأندية والجمعيات الطلابية                          | clubs-societies-ar                    | ar     | 2       | Student Services & Activities |
| العثور على منصة Moodle المناسبة                                  | moodle-access-ar                      | ar     | 2       | Digital University Services   |
| الوصول إلى نظام معلومات الطلاب SIS                               | sis-access-ar                         | ar     | 2       | Digital University Services   |
| الاستخدام المسؤول لتقنية المعلومات                               | ethical-it-use-ar                     | ar     | 2       | Digital University Services   |
| الاستفسار عن السكن الجامعي والتقدّم إليه                         | student-housing-application-ar        | ar     | 2       | Campus Life & Facilities      |
| تحديد جهة الاستفسار عن خدمات الحرم والمرافق                      | campus-facilities-services-ar         | ar     | 2       | Campus Life & Facilities      |
| الاستفسار عن التنقّل والوصول إلى الحرم                           | campus-circulation-transport-ar       | ar     | 2       | Campus Life & Facilities      |

Relative to the authorized eight published starters, this proposes **8 updated publications and 79 newly published identities**. Of those 79, 43 already existed as production drafts and 36 were created in Phase 6B. Total proposed current publications would be 87 only if the target still has the reported starter-only state; omitted target identities are not deleted or unpublished by this manifest.

## 5. Partial drafts and blocked proposals

The following 13 records occur only in the draft manifest. Their previous stable identities remain intact.

| Held slug                    | Unresolved information                                                                                                                               |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| drop-add-withdrawal          | Calendar dates and generic withdrawal-week rule require reconciliation. No disputed deadline reproduced.                                             |
| incomplete-makeup            | Faculty-specific arrangements and current completion dates require confirmation.                                                                     |
| academic-standing            | Faculty progression and probation details are incomplete for unavailable catalogue sections.                                                         |
| graduate-study-rules         | Unavailable faculty sections and degree-specific exceptions prevent a complete procedural summary.                                                   |
| enrollment-certificates      | Enrollment-certificate types, wording and submission process need confirmation.                                                                      |
| graduation-diploma-clearance | Complete current clearance sequence and faculty graduation notices unavailable.                                                                      |
| tuition-fees-payments        | Current account-specific fees, currencies, deadlines and deferral workflow not verified.                                                             |
| tuition-refunds              | Reconcile financial timeline with academic calendar; no refund percentages or automatic entitlement asserted.                                        |
| sibling-grants               | Financial Support distinguishes undergraduate/graduate renewal conditions; catalogue sibling wording differs. Thresholds and award amounts excluded. |
| merit-scholarships           | Catalogue and Financial Support differ in renewal interval and strict/inclusive threshold wording; disputed criteria and percentages excluded.       |
| student-work-program         | The 2018-2019 guide is excluded; current application routing, eligibility and operating details need reconciliation.                                 |
| health-services-insurance    | Current physician schedule, insurance form content, coverage and campus availability not verified.                                                   |
| student-housing-rules        | Linked general policy is dated July 2020; precedence over residence-specific documents unconfirmed.                                                  |

**Campus Wi-Fi remains blocked**, with its reserved prior editorial identity preserved. There is no Markdown payload or manifest article for it. No current eligible public configuration instructions were established. An amenity mention in a future admissions brochure does not verify login, network names, device setup or support procedures.

## 6. Official source verification

49 official public university resources were completely retrieved over HTTPS and their relevant visible sections or PDF pages reviewed on 28 November 2026. Each has a successful HTTP 200 receipt and a SHA-256 of the fetched body in [sources.json](sources.json), together with precise article locators, edition notes, final URL and exclusions. This is not a claim that all 49 are current release evidence: 46 are cited somewhere in the 100-record review (including held drafts), one is cited only as past-semester context, one conflicting graduate Admissions page is editorial comparison only, and the future admissions brochure is excluded. The status table is authoritative if interpreting the categories.

Native Windows PDF rendering was used for scanned/poorly extracted documents, including the Document Release Form, Fall registration sheet and future Admission Guide cover. Relevant FAS pages and financial/library sheets were visually inspected. The web extractor timed out for two PDFs; direct official downloads and visual inspection succeeded. One incomplete body transfer was retried successfully; headers alone were not counted as content verification. No dependency was installed.

| Official source                                                                                                                        | Edition / applicability                                                   | Review status                     |
| -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | --------------------------------- |
| [uob-administrative-offices](https://www.balamand.edu.lb/AboutUOB/Pages/AdministrativeOffices.aspx)                                    | Undated live public page                                                  | reviewed-cited-scope              |
| [uob-admission-guide](https://www.balamand.edu.lb/Style%20Library/PDFs/ProspectiveStudents/AdmissionGuide.pdf?pdf=Admission-Guide)     | 2027-2028, confirmed on cover                                             | excluded-from-current-release     |
| [uob-ai-policy](https://www.balamand.edu.lb/AboutUOB/Documents/AIintegration.pdf)                                                      | Public policy; effective Fall 2025                                        | reviewed-cited-scope              |
| [uob-athletics](https://www.balamand.edu.lb/CurrentStudents/CampusLife/Pages/Athletics.aspx)                                           | Undated live public page                                                  | reviewed-cited-scope              |
| [uob-calendar](https://www.balamand.edu.lb/CurrentStudents/Pages/AcademicCalendar.aspx)                                                | Directory includes student calendar 2026-2027                             | reviewed-cited-scope              |
| [uob-campuses-contacts](https://www.balamand.edu.lb/ContactUs/)                                                                        | Undated live public page                                                  | reviewed-cited-scope              |
| [uob-career-services](https://www.balamand.edu.lb/CurrentStudents/StudentServices/CareerServices/Pages/default.aspx)                   | Undated live public page                                                  | reviewed-cited-scope              |
| [uob-catalogue](https://www.balamand.edu.lb/CurrentStudents/Pages/Catalogue.aspx)                                                      | Catalogue 2026-2027; General Section updated 2 November 2026              | reviewed-cited-scope              |
| [uob-catalogue-graduate](https://www.balamand.edu.lb/Style%20Library/PDFs/Catalogue/General-Section-Graduate.pdf)                      | 2026-2027; linked General Section updated 2 November 2026                 | reviewed-cited-scope              |
| [uob-catalogue-undergraduate](https://www.balamand.edu.lb/Style%20Library/PDFs/Catalogue/General-Section-Undergraduate.pdf)            | 2026-2027; linked General Section updated 2 November 2026                 | reviewed-cited-scope              |
| [uob-clubs](https://www.balamand.edu.lb/CurrentStudents/CampusLife/Pages/ClubsSocieties.aspx)                                          | Undated live public page                                                  | reviewed-cited-scope              |
| [uob-counseling](https://www.balamand.edu.lb/CurrentStudents/StudentServices/Pages/CounselingCenter.aspx)                              | Undated live public page                                                  | reviewed-cited-scope              |
| [uob-course-offering](https://www.balamand.edu.lb/CurrentStudents/Pages/CourseOffering.aspx)                                           | Directory includes Spring and Fall 2026-2027                              | reviewed-cited-scope              |
| [uob-current-students](https://www.balamand.edu.lb/CurrentStudents/Pages/Home.aspx)                                                    | Undated live public page                                                  | reviewed-cited-scope              |
| [uob-disability-policy](https://www.balamand.edu.lb/AboutUOB/Documents/Admission%20of%20Students%20with%20Disability%20-%20Policy.pdf) | Public policy; effective 18 April 2023                                    | reviewed-cited-scope              |
| [uob-document-release-form](https://www.balamand.edu.lb/CurrentStudents/StudentServices/Documents/DocumentReleaseForm.pdf)             | Undated public form                                                       | reviewed-cited-scope              |
| [uob-donor-scholarships](https://www.balamand.edu.lb/AboutUOB/Advancement/Pages/DonorFundedScholarships.aspx)                          | Undated live public page                                                  | reviewed-cited-scope              |
| [uob-exam-schedule](https://www.balamand.edu.lb/CurrentStudents/Pages/FinalExamsSchedule.aspx)                                         | Live semester directory                                                   | reviewed-cited-scope              |
| [uob-fall-registration-2026](https://www.balamand.edu.lb/Style%20Library/PDFs/CurrentStudents/RPFall2026.pdf)                          | Fall 2026                                                                 | reviewed-past-semester-context    |
| [uob-fas-undergraduate](https://www.balamand.edu.lb/Style%20Library/PDFs/Catalogue/FASUndergrad.pdf)                                   | 2026-2027; linked catalogue updated 2 November 2026                       | reviewed-cited-scope              |
| [uob-financial-aid-documents](https://www.balamand.edu.lb/Style%20Library/PDFs/CurrentStudents/FinancialAidRequiredDocuments.pdf)      | Undated public checklist linked from Financial Support                    | reviewed-cited-scope              |
| [uob-financial-support](https://www.balamand.edu.lb/CurrentStudents/FinancialSupport/Pages/FinancialSupport.aspx)                      | Undated live public page                                                  | reviewed-cited-scope              |
| [uob-forms](https://www.balamand.edu.lb/CurrentStudents/Pages/Forms.aspx)                                                              | Undated live public page                                                  | reviewed-cited-scope              |
| [uob-graduate-admissions](https://www.balamand.edu.lb/ProspectiveStudents/Pages/GraduateAdmissions.aspx)                               | Undated live public page                                                  | reviewed-editorial-reference-only |
| [uob-harassment-policy](https://www.balamand.edu.lb/AboutUOB/Documents/SexualHarassmentPolicy.pdf)                                     | Public policy; effective date stated as Immediately                       | reviewed-cited-scope              |
| [uob-health-center](https://www.balamand.edu.lb/CurrentStudents/StudentServices/Pages/UniversityHealthCentre.aspx)                     | Undated live public page                                                  | reviewed-cited-scope              |
| [uob-inclusion-policy](https://www.balamand.edu.lb/AboutUOB/Documents/Equity-Diversity%20and%20Inclusion%20-%20Policy.pdf)             | Public policy; effective 18 April 2023                                    | reviewed-cited-scope              |
| [uob-international-relations](https://www.balamand.edu.lb/Academics/Pages/EducationalRelations.aspx)                                   | Undated live public page                                                  | reviewed-cited-scope              |
| [uob-international-students](https://www.balamand.edu.lb/CurrentStudents/StudentServices/Pages/InternationalStdsOffice.aspx)           | Undated; pandemic-era travel material excluded                            | reviewed-cited-scope              |
| [uob-it-policy](https://www.balamand.edu.lb/AboutUOB/Documents/ITPolicy.pdf)                                                           | Public policy; effective date stated as Immediately                       | reviewed-cited-scope              |
| [uob-library](https://www.balamand.edu.lb/Library/Main/Pages/default.aspx)                                                             | Undated live public page                                                  | reviewed-cited-scope              |
| [uob-library-borrowing](https://www.balamand.edu.lb/Library/Services/Pages/BorrowingServices.aspx)                                     | Undated live public page                                                  | reviewed-cited-scope              |
| [uob-library-conduct](https://www.balamand.edu.lb/Library/AboutUs/Pages/CodeOfConduct.aspx)                                            | Undated live public page                                                  | reviewed-cited-scope              |
| [uob-library-course-reserve](https://www.balamand.edu.lb/Library/Services/Pages/CourseReserve.aspx)                                    | Undated live public page                                                  | reviewed-cited-scope              |
| [uob-library-graduate-services](https://www.balamand.edu.lb/Library/Services/Pages/GraduateServices.aspx)                              | Undated live public page                                                  | reviewed-cited-scope              |
| [uob-library-hours](https://www.balamand.edu.lb/Library/AboutUs/Pages/OpeningHours.aspx)                                               | Undated live public page                                                  | reviewed-cited-scope              |
| [uob-library-ill](https://www.balamand.edu.lb/Library/Services/Pages/ILLDDS.aspx)                                                      | Undated live public page                                                  | reviewed-cited-scope              |
| [uob-library-off-campus](https://www.balamand.edu.lb/Library/Services/Pages/OffCampus.aspx)                                            | Undated live public page                                                  | reviewed-cited-scope              |
| [uob-library-printing](https://www.balamand.edu.lb/Library/Services/Documents/PrintingServices.pdf)                                    | Undated public Print/Scan/Photocopy Policy                                | reviewed-cited-scope              |
| [uob-library-training](https://www.balamand.edu.lb/Library/Services/Pages/WOT.aspx)                                                    | Undated live public page                                                  | reviewed-cited-scope              |
| [uob-majors-programmes](https://www.balamand.edu.lb/Style%20Library/PDFs/CurrentStudents/MajorsPrograms.pdf)                           | Undated public programme directory; cross-check against current catalogue | reviewed-cited-scope              |
| [uob-registrar](https://www.balamand.edu.lb/AboutUOB/Pages/Registrar.aspx)                                                             | Undated live public page                                                  | reviewed-cited-scope              |
| [uob-registration-procedure](https://www.balamand.edu.lb/CurrentStudents/Pages/RegistrationProcedure.aspx)                             | Directory lists Fall 2026 and Summer 2026                                 | reviewed-cited-scope              |
| [uob-student-affairs](https://www.balamand.edu.lb/AboutUOB/Pages/StudentAffairs.aspx)                                                  | Undated live public page                                                  | reviewed-cited-scope              |
| [uob-student-committees](https://www.balamand.edu.lb/CurrentStudents/CampusLife/Pages/StudentCommittees.aspx)                          | Undated live public page                                                  | reviewed-cited-scope              |
| [uob-student-housing](https://www.balamand.edu.lb/CurrentStudents/CampusLife/Pages/StudentHousing.aspx)                                | Undated live public page                                                  | reviewed-cited-scope              |
| [uob-student-policies](https://www.balamand.edu.lb/CurrentStudents/Pages/Policies.aspx)                                                | Undated live public page                                                  | reviewed-cited-scope              |
| [uob-undergraduate-admissions](https://www.balamand.edu.lb/ProspectiveStudents/Pages/UndergraduateAdmissions.aspx)                     | Undated live public page                                                  | reviewed-cited-scope              |
| [uob-university-policies](https://www.balamand.edu.lb/AboutUOB/Pages/University-Policies.aspx)                                         | Undated live public page                                                  | reviewed-cited-scope              |

Source conflicts and limits that affect publication:

- The [2026–2027 catalogue directory](https://www.balamand.edu.lb/CurrentStudents/Pages/Catalogue.aspx) still marks Business, Engineering, Health Sciences, Medicine and Postgraduate Medical Education entries In Progress. FAS examples are explicitly faculty-specific; missing faculty rules are not inferred from another faculty.
- The [graduate Admissions page](https://www.balamand.edu.lb/ProspectiveStudents/Pages/GraduateAdmissions.aspx) gives English-test thresholds different from the [current graduate catalogue](https://www.balamand.edu.lb/Style%20Library/PDFs/Catalogue/General-Section-Graduate.pdf), PDF p. 14. No selected threshold is published.
- [Financial Support](https://www.balamand.edu.lb/CurrentStudents/FinancialSupport/Pages/FinancialSupport.aspx) and catalogue text differ on sibling graduate averages, merit renewal interval and strict/inclusive threshold wording. Award amounts, disputed renewal thresholds and percentages remain excluded.
- The [undergraduate catalogue](https://www.balamand.edu.lb/Style%20Library/PDFs/Catalogue/General-Section-Undergraduate.pdf), PDF p. 26, uses differing attendance threshold language and contains withdrawal/incomplete provisions that need reconciliation with calendar/failure rules. No individual absence allowance, withdrawal deadline or incomplete-to-failure conversion is published. PDF p. 23 also juxtaposes older and revised second-degree residency wording; the release graduation article does not universalize those percentages.
- [Registration Procedure](https://www.balamand.edu.lb/CurrentStudents/Pages/RegistrationProcedure.aspx) lists Fall 2026 and Summer 2026. Its dated Fall sheet is past context; it does not establish Spring 2027 payment amounts, deadlines or authenticated SIS steps.
- [Contact Us](https://www.balamand.edu.lb/ContactUs/) has a campus-count heading that does not match its listed location headings, while service listings use other branch descriptions. The release identifies named locations without asserting an exhaustive campus count; inconsistent phone formatting is not reproduced.
- Library schedule navigation is verified, but live branch/season hours are not frozen into promises. Catalogue transport/cafeteria references do not establish timetables, operating hours or universal campus availability. Housing rules dated July 2020 and current insurance arrangements remain unresolved.
- The Admission Guide cover explicitly says 2027–2028. It is excluded as evidence for current 2026–2027 requirements. The 2018–2019 work/OSA guides, old registration procedures, legacy/pandemic handbook setup and restricted IT procedure documents are excluded; their existence does not establish currency or permission to reuse.

Only public source pages and their relevant official PDF text were used. No private institutional records, authenticated-only pages, restricted setup text or licensed library full text were collected. No student records were created or exposed.

## 7. Arabic coverage and immutable pairing

Arabic expands from 1 to **22 articles**, with 21 new translations. There are 22 complete English/Arabic pairs sharing existing translation keys and identical evidence/source metadata. Coverage includes current-student orientation and calendar, advising and registration, transcripts/petitions/document collection, financial aid and document preparation, library search/off-campus/training, counseling/career/accessibility/clubs, Moodle/SIS/ethical IT, housing applications/facilities/transport.

Arabic wording was reviewed for meaning, scope and practical readability. These are editorial translations, not university-issued or certified translations; no independent native reviewer or university endorsement is claimed. English official service names and exact source links remain available where useful.

Six established null keys remain unchanged, with paired translation deferred: `university-catalogue`, `registrar-services`, `student-forms`, `library-borrowing`, `library-opening-hours`, `student-affairs`. Retrofitting these identities requires a coordinated architectural decision under the shared contract. No incompatible pairing workaround or duplicated substitute identity was introduced.

## 8. Exact proposed release manifest

**`data/guide/phase6b/publication-manifest.json`** is the sole proposed import input. [Open publication manifest](../publication-manifest.json).

`data/guide/phase6b/draft-manifest.json` holds all 100 records and must not be imported into the actual application as part of this proposal. Both manifests reference the same article files, but only explicit manifest entries are consumed. The 13 omitted draft files and all editorial files are outside publication input.

Publication manifest SHA-256: `ef6df2afcb3121d8f64429281e64951d68b8071dea9a6d044319fcb0e2fe6b34`.

Publication bundle SHA-256: `c509359bc2e5e7c45ff404c5b7ae1681e0574b480eb24fb7e224125b6632ced2`.

The bundle comprises the publication manifest plus exactly its 87 referenced Markdown files. [release-approval.json](release-approval.json) defines the sorted path/hash algorithm and lists all 88 file hashes. Approval remains pending. Any change to these inputs requires regenerated validation/hashes and approval of the revised proposal.

## 9. Validation and canonical integrity

The existing production importer ran successfully in database-free `--validate` mode for the original starter (8), previous production drafts (64), expanded drafts (100) and publication candidates (87). All schemas, unique identities, section relationships, explicit UTF-8 paths, source syntax, positive revisions, publication directives, dates and translation-key/locale pairs passed.

An independent Python canonical serializer was compared against the existing Node production loader for all **259 supplied article-version tuples**, with zero mismatches or version/hash collisions. It uses the contract field order, UTF-8 JSON, lowercase UUIDs, LF normalization preserving final newlines, JavaScript tag ordering, key-sorted sources, explicit optional nulls and lowercase SHA-256. Draft/publication directives intentionally have distinct higher-version hashes. All prior 64 identities and all original eight starter identities remain compatible with known local history.

No unsupported validity windows were invented. Year-sensitive catalogue articles retain `academicYear: 2026-2027`; undated service navigation does not acquire a fabricated expiry instant. Academic-year metadata alone does not expire content. Actual target-database revision compatibility was not tested and is a required later preflight.

`node --test test/guide-import.test.js`: **11 passed, 0 failed**. This covers the existing independent Unicode hash vector, previous production fingerprints, normalization, malformed input, explicit file selection, path/UTF-8 restrictions and database-free CLI behavior. Installed Prettier was scoped to the new Phase 6B directory. No new test infrastructure, package or importer code was introduced. See [validation.json](validation.json).

## 10. Protected file preservation

| Repository      | Captured baseline files | Unchanged | Changed | Missing |
| --------------- | ----------------------- | --------- | ------- | ------- |
| Balamandian     | 626                     | 626       | 0       | 0       |
| Balamandian-API | 294                     | 294       | 0       | 0       |

The phase-start SHA-256 snapshot was compared with every captured baseline file, including previously untracked work and explicitly captured private local configurations. Private values are not reproduced. The original starter manifest/eight articles, seed, previous production snapshot, migrations 0001–0021, shared contracts, dependencies, authentication, Guide APIs, Ali-owned AI, Scheduler and every captured Flutter file are unchanged. All new repository paths are confined to `data/guide/phase6b/`; Flutter has no new paths. Existing working-tree changes remain as found.

No application or recovery database connection was opened. No import, publication, indexer, credential edit, migration, API/Flutter implementation, commit, push, merge or deployment occurred. No runtime build/launch or database integration suite was needed for this content-only phase.

## 11. Proposed release procedure — after explicit approval only

1. Review this report, all 87 candidate bodies/scopes, the 13 held records, Arabic coverage and the exact sealed manifest/bundle. Obtain explicit publication approval for this artifact. Approval is not inferred from a request to continue preparation.
2. Recheck mutable official sources, relevant academic-year documents and any changed source conflicts. If a candidate changes, create an appropriately higher reviewed revision where needed, regenerate the seal/validation, and obtain approval for the changed proposal.
3. Under separately authorized release operations, verify the actual application target identity, latest article versions/hashes, section metadata and current publications using approved private configuration; confirm a recovery/backup plan. Do not connect to the recovery database. If target history conflicts with the proposed immutable tuples, stop and prepare a higher-version reviewed proposal rather than altering history. A backup or isolated rehearsal must be handled through the existing maintainer procedure, without overwriting application/recovery data.
4. Re-run both database-free validation commands and verify the sealed 88 release file hashes. Import only `data/guide/phase6b/publication-manifest.json`, once approved, using the existing importer/private configuration. Do not import the draft manifest or recursively scan its directory.
5. The existing importer validates target identities/revisions under advisory lock `(18022026, 2)` and commits identity, revision, sources and pointers atomically. Preserve bookmarks and historical citations. Same version/hash replay is a no-op; different hash at an existing version must fail. A post-import correction/withdrawal requires a new version; do not rewrite immutable rows.
6. Verify importer results and all seven Guide endpoints, English/Arabic presentation and source citations. Expect 87 current publications only under the starter-only assumption; compare against the approved target preflight. Check held drafts/Wi-Fi are absent and original bookmarks/history remain usable. Failure before commit rolls back; ambiguous commit acknowledgement requires exact replay/state reconciliation.
7. Coordinate Ali's incremental indexing separately after publication is confirmed. Check current-view exclusion of the eight superseded starter revisions and validate exact historical/source citations. Indexer execution and any AI provider cost remain outside this phase.

Proposed import command, shown for review only and **not executed**:

```powershell
node --env-file=.env.guide-import dist/scripts/import-guide.js --import --manifest data/guide/phase6b/publication-manifest.json
```

The private environment filename is the existing documentation example; no file was created or loaded. Approval of the content does not eliminate the target/preflight checks above.

## 12. AI indexing handoff for Ali

[ai-handoff.json](ai-handoff.json) lists every proposed `(articleId, version, hash)`, slug, locale, translation key, section, academic year, validity values and source keys. It identifies 8 starter updates and 79 new publication identities, of which 36 are newly created this phase. Languages: 65 English/22 Arabic; 22 paired translation keys.

Assuming only the original eight starter version-1 publications are current, expect **87 new revision index units per active `(chunker_version, profile_id)`**, before checking any already completed matching work. Eight old current revisions become superseded; their stored revisions, sources and citations remain intact. Chunk count, embedding count and cost are unknown until Ali applies his chunker/profile and exact-input-hash reuse rules; no estimate is fabricated.

Continue scanning `guide_published_article`, publishing complete immutable chunk sets under the existing lease/index contract and retrieving through `ai_current_article_chunk`. Keep exact revision/source citations; do not cite arbitrary model URLs or editorial receipts as article evidence. Scope qualifiers are retrieval content and must survive answers. Exclude all partial drafts, Wi-Fi and editorial files. Do not interpret a year label as automatic temporal expiry.

No AI implementation, profile, shared schema, contract or navigation change is proposed. The six null-key translation decisions require future coordinated architecture review; the prepared paired articles use the existing supported mechanism. No message was sent to Ali and no indexer/provider call executed.

## 13. Limitations and approval status

Thirteen partial drafts, one blocked Wi-Fi proposal, incomplete faculty catalogue sections, conflicting academic/financial rules, undated mutable service pages and deferred null-key translations remain documented above. New admissions/programme/mobility articles provide scoped navigation; they do not assert an open intake, exchange call or entitlement. Health/counseling content is service navigation, not clinical advice or a promise of immediate availability.

There was no overall network blocker: all 49 source receipts were completed, with fallbacks/retries noted. Authenticated workflows and licensed/private material remain deliberately outside the evidence base. The report does not claim exhaustive review of every page of each PDF or official certification of Arabic translations. Runtime application acceptance from earlier phases was not repeated or changed.

**The release is prepared for explicit publication approval. It has not been imported or published.** Target database compatibility and release operations remain conditional on that approval and the preflight procedure.

## Documentation and tools consulted

- [Node.js 24 crypto](https://nodejs.org/docs/latest-v24.x/api/crypto.html): exact UTF-8 SHA-256 calculation; the contract determines canonical field ordering.
- [Prettier CLI](https://prettier.io/docs/cli): installed formatter restricted to new files before sealing article/manifest bytes.
- [Windows PDF rendering API](https://learn.microsoft.com/en-us/uwp/api/windows.data.pdf.pdfpage.rendertostreamasync): native rendering fallback for source inspection; no repository/runtime dependency.
- The local [PDF skill](C:/Users/user/.codex/plugins/cache/openai-primary-runtime/pdf/26.1123.11515/skills/pdf/SKILL.md) informed visual source inspection. Poppler/Python PDF packages were unavailable; native Windows rendering was used instead, without installation.
- Existing [Guide/AI contract](../../../../docs/guide-ai-contract.md) and [production importer documentation](../../../../docs/guide-importer.md): unchanged publication lifecycle, canonical rules, database-free validation and collaboration boundaries.
