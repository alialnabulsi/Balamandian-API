# Phase 2 dataset validation

Date: 28 November 2026. Runtime: Node.js v24.22.2. Result: PASS for the focused offline checks below.

This report records a one-time, read-only validation executed from a temporary script outside the repository. No reusable importer or production tooling was introduced. The validator read dataset files, calculated digests and compared pre-work hashes; it made no database or network calls and wrote no dataset files. Report generation is separate from validation.

## Checks performed

- Version-1 manifest keys and required record fields; no invented manifest fields.
- Eight root sections and the preserved Library Services child; existing section IDs/slugs/parents preserved; no missing parents or cycles.
- Unique article UUIDs and slugs; lowercase identity syntax; valid English/Arabic locale and unique translation-key/locale combinations.
- All eight starter identity tuples unchanged; version-2 drafts used for their updates; 56 new version-1 identities.
- Registrar overview and forms target the new Registrar section through draft revisions.
- All 64 included publication directives are draft; all verification dates reflect the actual 28 November 2026 check.
- Academic-year syntax and consecutive years; timestamp syntax and ordering if present. No unsupported applicability timestamp was supplied.
- Strict UTF-8 decoding, nonempty Markdown and summaries, headings, LF endings and final newline; no placeholder markers or raw HTML.
- Exact relative article paths, realpath containment after symlink resolution, one Markdown file per included article, no orphan article files.
- Nonempty tags, unique tags and source keys; official university HTTPS hostnames; credential-free URLs without session query parameters; meaningful labels and locators.
- Markdown source links match manifest sources; source keys/URLs match the reviewed editorial source registry; excluded research URLs are absent from article source sets.
- All 65 approved proposals remain in the register; each included record agrees with its editorial identity/version/path; Wi-Fi has no manifest record or Markdown.
- Per-section planned counts match the approved 5/15/7/9/10/9/6/4 architecture.
- Contract-ordered SHA-256 digest calculation using actual Markdown, normalized tags and source ordering, null optionals, and JavaScript JSON serialization.
- Byte-for-byte SHA-256 comparison for 35 protected files captured before writing production content; all match.
- `git diff --name-only HEAD` is empty: no existing tracked file was modified. New files are confined to `data/guide/production/`.

The existing Prettier installation was applied only to the new production directory. A focused `node node_modules/prettier/bin/prettier.cjs --check data/guide/production` check was run after report generation.

## Counts

| Measure                          | Result |
| -------------------------------- | ------ |
| Manifest drafts                  | 64     |
| New identities drafted           | 56     |
| Starter identity revision drafts | 8      |
| English draft records            | 63     |
| Arabic draft records             | 1      |
| Review candidates                | 41     |
| Partially verified drafts        | 23     |
| Editorial-only blocked proposals | 1      |
| Eligible reviewed sources        | 39     |
| Protected files unchanged        | 35     |

## Original foundation byte hashes

| File                                         | SHA-256 before and after                                           |
| -------------------------------------------- | ------------------------------------------------------------------ |
| data/guide/articles/academic-calendar-ar.md  | `ae0040804623e21f1a38faa72960ebceca6504a33db4f80706a10cae9bed464b` |
| data/guide/articles/academic-calendar.md     | `0853e456355240635c735ee6e03d346e8dad37d8c9b29d1078f675c4db6fa4b3` |
| data/guide/articles/library-borrowing.md     | `cdfbc9a4b0f2105a48932c11a30924abf36bbd364b01726661ce1310a15e2537` |
| data/guide/articles/library-opening-hours.md | `d40aa167927817693cd245e4de936fc61c4299b56d69cfcce5ca361d6f44f979` |
| data/guide/articles/registrar-services.md    | `ef2e9d9a7d73efb4f4d0e8917187f8d95109c22367faf6c066dfd43c8b674705` |
| data/guide/articles/student-affairs.md       | `e1b15528596c45c46728a2670f14f7fabe376e69d28ad69be98a7a7467301039` |
| data/guide/articles/student-forms.md         | `9b39265d08bffb02fec8778cd49df73af1a260a75d4c2777c173b3b95c561ca8` |
| data/guide/articles/university-catalogue.md  | `3cebce8ecc4241d7e1c4465aa75d6a7911e01173bfb8564719964d9ab5e366af` |
| data/guide/manifest.json                     | `65a1143a7fe935073401ea107762b895805214ff1e9250ad40ac67ee5138447b` |
| src/scripts/seed-guide.ts                    | `d8db5c16e701172e370ca11d3b16a6bf820bc226a5d124848364406291b7f802` |

All 21 SQL migration files also matched individually. Aggregate SHA-256 over the ordered UTF-8 lines `path + " " + sha256 + "\n"`: `f29fadcbafca9e937eabdc2c5e6855db33f0da39f79da9022144956b9ff91edf`. Contract, dependency manifests and migration README hashes also matched.

## Canonical draft fingerprints

These are review fingerprints of the current unimported draft revisions, not database ledger entries. A content, metadata or publication-directive edit changes the digest. No extra hash field was added to the manifest.

| Slug                            | Revision | Canonical SHA-256                                                  |
| ------------------------------- | -------- | ------------------------------------------------------------------ |
| current-students-start          | 1        | `4ebc3ed64c3094ad3e34179d84fbd791940e981e49494b8ac2dc5b2a56351c61` |
| first-registration-checklist    | 1        | `422408ab2f8e5cd31f935a5c2d2e9b65492c9a5c06832ccc1c3a1bfc252ce928` |
| academic-advising               | 1        | `de777bddb251816695b98d107c59579ccf54a7cbbd30fd87003cb2a8c55a83de` |
| international-student-support   | 1        | `33ebf1d4b5a5f4e022496ad91c3048b9d3fc01f18a26535cb0342b3574d4b606` |
| university-offices              | 1        | `e64023f80162c544db7e38382d906c4981b6edef9d7042dac3c058d6301b775a` |
| academic-calendar               | 2        | `08742c130bb3235f14053cd4ae8333a9d28c4a56c38d09341b82c5979e1ebcbf` |
| academic-calendar-ar            | 2        | `d5c277dd36bfe3eb776ba9cbddccd49ed600f1b815036954e9ee884333598ea5` |
| university-catalogue            | 2        | `25a0ace5100393961aa0f04f692be37b22433bd3c0880bd782c96a8909c056d4` |
| course-offering                 | 1        | `60c6c4d0b4d0c2c45d10d860a36612de9e8aff8435299ddae566b7f3524faec2` |
| course-registration             | 1        | `3e1830d3435109a084678373b04a448650068965e60e07ffbb450996f75acd2c` |
| drop-add-withdrawal             | 1        | `a713649201cb5ba947ae2323f10c5f0654784aa86b97f345abd889520f5675e1` |
| undergraduate-credit-load       | 1        | `f0b44bb65bbdf04f615018c15743ef4bc5cd4cd17dc494b413c92974d2a357e1` |
| undergraduate-grades            | 1        | `6469d126a35aaa610f638d7ef44e2a623eb3a3b07e64439e36482af283051d6b` |
| incomplete-makeup               | 1        | `d25cc66bfa862bfddb83391480370f139be53413a9db5f41d1a38587c7a31ba9` |
| repeating-courses               | 1        | `0d10ce923dda9fa535186ab9a33ad1e0978c2e424af75068d7dc9a2ee4a89a4c` |
| academic-standing               | 1        | `038d1fd4733a04a334f830200196361ea820a1565a4572aa46239a96d9659e69` |
| change-major                    | 1        | `60a798671fac1f723c065791575043af46f9553d5b4732a7e846c7fae1da7741` |
| graduate-study-rules            | 1        | `8e56c4c512dc144132fe74582dbb48e2a2b1cae88126c224cefb45f4ab9c1df2` |
| academic-integrity-copyright    | 1        | `4e70b7b55ab0772639e8c0ffdf16b054f7135e2911cb6396b767f3b27240de2c` |
| responsible-ai-use              | 1        | `bdd01e82041c9c01b82cf72348e5ed7071581b0fa4a2757df111bef94944b29e` |
| registrar-services              | 2        | `a226459a50d39e9b74c5cb3699d58199862a576616c9582982f50bd9fce97a36` |
| student-forms                   | 2        | `ebc8b5a036cdcd30c7a559b670fc8d161a993eea902afc481db232b609514986` |
| transcript-request              | 1        | `e23f08eae8406a1f77753830b46a958ff41ef142072531039b7aa00fbdfddb5b` |
| enrollment-certificates         | 1        | `06970039df95710229f4a9ac56b1064f08626f18b7c4c99bc064ea72a70f8bc0` |
| third-party-document-collection | 1        | `65ef922286a6e378df424ac4f1d3598f5ee3cd31140e5455abd3442039e9cc47` |
| graduation-diploma-clearance    | 1        | `61bb2af16d6faa690cc752c243922f659ef17f6b40ae3976be4a980f2e7bec5e` |
| academic-petitions              | 1        | `053c0758956e00a9c3d6d537d81de92f4dd8a0074e17b3a6d725f202cc9634bb` |
| tuition-fees-payments           | 1        | `077406db47148104026fcf7f56ee7dbe91ff4244c7df32c3a9fdbc9d6ab668a2` |
| tuition-refunds                 | 1        | `78dec93a42038b04738c10e7ccc55973996f79aaadd5c02ae67c411260b58af9` |
| financial-aid-application       | 1        | `53b953251cae1f302e15720cf52b1ccc1aad9717b32c3aeaef840198353ffdf8` |
| sibling-grants                  | 1        | `9bd280ade2eaa48dce739dbc26495aca8b20ceaa025cdfbee9399b4ba7994e77` |
| merit-scholarships              | 1        | `0eb6f19539358cf7ee4bee4bd2f94af9cb50d728b1567a97ae43d30c307594f8` |
| athletic-scholarships           | 1        | `2cb4f9516ed620d91b012cbff2f86a91b7b4087f81c537beba5b2a29dda96abc` |
| student-work-program            | 1        | `6ceb15c031f874742108b305017a6198df7f0f16eb8150c0bd6732100a2db882` |
| graduate-assistantships         | 1        | `cfebd806246a91102b005d0f5c5d3887cb1ba5fd2bb3a5e344a7d898d107e3e1` |
| donor-funded-scholarships       | 1        | `62aa4f7f7682956e8e8b0bfd373d82d651bed52d5344badf01cb3d99fdcd060b` |
| library-borrowing               | 2        | `88e1c1be5755fa5213f379813c8c44adedae6c6887ca82f28c1de22c4b035de0` |
| library-opening-hours           | 2        | `6144c391d8aac2a913473340717228651a08d36168d0b62702ffce65b878dd7c` |
| library-catalogue-databases     | 1        | `38a343ebf1dd92952099e2abe192e737c44eeaba23cbb0e88e688231ffafcdb2` |
| library-off-campus              | 1        | `6d92eeedb4b322db783b9e1a5984e42a1d63bf5bc806f3b70e1b22d1044a68be` |
| library-course-reserves         | 1        | `dff3d1d4e9a2e8a5c5272c05509c0e10b44492cbfa40d61b76e0792993641ee7` |
| library-ill-intercampus         | 1        | `fb8392325c0b3033c8a214c6c969615eb9c4fcbe61aea1058002984b3960e354` |
| library-printing                | 1        | `c8d4837538be93a1b76b8d9a76243d0826c7cff13ac5b80c630b7f36d00d1e1c` |
| library-training-help           | 1        | `d8af417f30262c86742c16cd4696e7c74411980819625b851427fe678643efd5` |
| library-study-spaces-conduct    | 1        | `12f49583ca179dac8015de180e19b2306d7ed0b58e8f7952b68dc3ff17548950` |
| library-thesis-deposit          | 1        | `9c7b188590d505d948771f4ffb1a14b36412612f5374348edcd9839eccbb592d` |
| student-affairs                 | 2        | `a6509ecb332963f7e551d7e3b868ac04151ff59af23144636520e38150d8721b` |
| clubs-societies                 | 1        | `1c6ebada9ffc6a91854098ec9ebc22c2ed30506305a39126d3dd2c6062fb3767` |
| student-committees              | 1        | `34453aeb9c521c871b18d3454a7b640461f14bf60e5eb79fe04395ffb5ec0ac4` |
| athletics-recreation            | 1        | `c6fd5220201f37b436ce24b5d267630891bccd99e74b563cc769870cd8456be8` |
| career-support                  | 1        | `b4492d8aa4084468f89229bad0ba08117a6c0e3d08c4487fd2d4a21a9d12484e` |
| counseling-services             | 1        | `8427d8b8d991146c3f5248b67dff525290159347d3ea0193d1b965150832f048` |
| health-services-insurance       | 1        | `2ee2a7ce366f09776952629e96f56fb9536f680154d5117c9d3f338e6c2c810a` |
| accessibility-inclusion         | 1        | `702d256dd6eb6ed1b931f1dd5b346822d34d6f3a19faaaf143f6de4f54bcef1a` |
| sexual-harassment-support       | 1        | `27b48ed3a21a4c974f686acd352d2222c59acf76e8a6b355705d615ab0373d98` |
| sis-access                      | 1        | `e5fa1c68e3b97ed66eb5e3a05761330876f76e83f485713dde742efff58c8c45` |
| university-email                | 1        | `a99b9db6e602246bad10431e7b3c920375d625c91fc5ea652379c7d41baec627` |
| moodle-access                   | 1        | `be99c2cd6d2485636b29ce4504637ec736064f5eb85831bffa966ba54a1ae404` |
| it-helpdesk                     | 1        | `b45fff18e90dbb449a3e487be3b6dd46ea35573c8d4018071302abfee1a39cb4` |
| ethical-it-use                  | 1        | `c85af0c1c0a06b422c4f02dc28c8c105f9c52a834e0c99d9786cb2118dcd34ee` |
| student-housing-application     | 1        | `ca733d816a502e40ac1402ddcdf13bef71947f50ee8cfd080e9c717f4e182845` |
| student-housing-rules           | 1        | `573bab0adff4778e0fa6d5f8c378b7fb612d035e5a133509c4a95d7bbe10c32b` |
| campus-circulation-transport    | 1        | `7880b4202cd3fc127128e028037858665ff43a53442cbbfac1010bdb80a41021` |
| campus-facilities-services      | 1        | `c1b536ebed3e066eb31c0b87f3a2142ac2c6558aa73f12070bcddee3bbcae898` |

## Verification limits

Offline success establishes dataset integrity, not university policy authority or database acceptance. Source parent pages were reviewed; not every linked form, vendor destination or authenticated screen was exercised. Source conflicts and missing detailed evidence remain visible in the register. The exact validator was a task-local scratch script, not a maintained repository command.

No seed, migration, integration test, application database query, importer, indexing job or OpenAI call was run. Database constraints, transactional section updates, replay/conflict behaviour and publication/index/citation transitions must be verified with the future importer in an isolated environment. No claim of full import validation or publication approval is made.
