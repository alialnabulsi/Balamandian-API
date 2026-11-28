import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir, symlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import {
  loadGuideDataset,
  guideRevisionHash,
} from '../dist/modules/guide/guide-dataset.js';
import { guideVisibleText } from '../dist/modules/guide/guide-markdown.js';
import { importGuideDataset } from '../dist/modules/guide/guide-importer.js';
import {
  guideDirectory,
  guideFixture,
} from './support/guide-import-fixture.js';

test('production dataset validates offline with 64 drafts and preserved identities', async () => {
  const data = await loadGuideDataset('data/guide/production/manifest.json');
  assert.equal(data.sections.length, 9);
  assert.equal(data.articles.length, 64);
  assert.ok(data.articles.every((a) => a.publication === 'draft'));
  assert.equal(data.articles.filter((a) => a.locale === 'ar').length, 1);
  assert.ok(!data.articles.some((a) => a.slug === 'campus-wifi'));
  const starter = await loadGuideDataset('data/guide/manifest.json');
  for (const old of starter.articles) {
    const current = data.articles.find((a) => a.id === old.id);
    for (const key of ['slug', 'locale', 'translationKey'])
      assert.equal(current[key], old[key]);
    assert.equal(current.version, 2);
  }
});

test('normalization is hash-stable and meaningful changes are distinct', async (t) => {
  const f = await guideDirectory(t);
  f.manifest.articles[0].sources.push({
    key: 'another',
    url: 'https://www.balamand.edu.lb/AboutUOB/Pages/Registrar.aspx',
    label: 'Second source',
  });
  await f.save();
  const a = (await loadGuideDataset(f.path)).articles[0];
  const equivalent = {
    ...a,
    id: a.id.toUpperCase(),
    sectionId: a.sectionId.toUpperCase(),
    markdown: a.markdown.replaceAll('\n', '\r\n'),
    tags: [' test ', 'guide', 'test'],
    sources: [...a.sources].reverse(),
    validFrom: '2026-01-01T02:00:00+02:00',
  };
  assert.equal(
    guideRevisionHash(equivalent),
    guideRevisionHash({ ...a, validFrom: '2026-01-01T00:00:00.000Z' }),
  );
  for (const change of [
    { markdown: a.markdown + '\n' },
    { publication: 'draft' },
    { summary: 'Changed' },
    { sources: [{ ...a.sources[0], locator: 'Changed' }, a.sources[1]] },
  ])
    assert.notEqual(guideRevisionHash({ ...a, ...change }), a.hash);
});

test('canonical hash matches an independent pinned Unicode vector', () => {
  const a = {
    id: '11111111-1111-1111-1111-111111111111',
    slug: 'arabic-test',
    sectionId: '22222222-2222-2222-2222-222222222222',
    locale: 'ar',
    translationKey: null,
    version: 1,
    title: 'دليل',
    summary: 'ملخص',
    markdown: '## مرحباً\n\nالنص.\n',
    tags: [' بحث ', 'بحث'],
    sources: [
      {
        key: 'official',
        url: 'https://www.balamand.edu.lb/',
        label: 'الجامعة',
        locator: null,
      },
    ],
    verifiedOn: '2026-11-28',
    publication: 'draft',
    academicYear: null,
    validFrom: null,
    validUntil: null,
  };
  assert.equal(
    guideRevisionHash(a),
    'b2f17bb3321e4956ca278adacc3e32bd9880f99d34d89a942c661af112c0485a',
  );
});

test('visible text keeps readable headings, lists, labels and code without link destinations', () => {
  const value = guideVisibleText(
    '# Heading\n\n1. **Read** [the rules](https://hidden.example/path) and `SIS`.\n\n[Library][lib]\n\n[lib]: https://hidden.example/library\n\n```js\nconst sample = 1;\n```\n\nالعربية &amp; &#x41; <!-- secret -->',
  );
  assert.match(value, /Heading Read the rules and SIS/);
  assert.match(value, /Library/);
  assert.match(value, /const sample = 1/);
  assert.match(value, /العربية & A/);
  assert.doesNotMatch(value, /hidden\.example|secret|```/);
  assert.equal(
    guideVisibleText('`*literal* &amp;`\n\n```\n<!-- readable code -->\n```'),
    '*literal* &amp; <!-- readable code -->',
  );
});

test('validation rejects malformed fields and ambiguous identities with locations', async (t) => {
  const cases = [
    [(m) => (m.schemaVersion = 2), /schemaVersion/],
    [(m) => (m.sections[0].id = 'invalid'), /sections\[0\].id/],
    [
      (m) => (m.sections[0].parentId = '33333333-3333-3333-3333-333333333333'),
      /missing parent/,
    ],
    [(m) => (m.sections[0].parentId = m.sections[0].id), /cycle/],
    [
      (m) =>
        m.sections.push({
          ...m.sections[0],
          id: m.sections[0].id.toUpperCase(),
        }),
      /duplicate/,
    ],
    [(m) => (m.sections[0].labels.en = ''), /labels.en/],
    [(m) => (m.sections[0].sortOrder = -1), /sortOrder/],
    [
      (m) => (m.articles[0].sectionId = '33333333-3333-3333-3333-333333333333'),
      /sectionId/,
    ],
    [(m) => (m.articles[0].locale = 'fr'), /locale/],
    [(m) => (m.articles[0].version = 0), /version/],
    [(m) => (m.articles[0].version = 2147483648), /version/],
    [(m) => (m.articles[0].translationKey = 'BAD key'), /translationKey/],
    [(m) => (m.articles[0].summary = '\ud800'), /Unicode/],
    [(m) => (m.articles[0].tags = [' ']), /tags/],
    [
      (m) =>
        (m.articles[0].sources[0].url =
          'https://user:secret@www.balamand.edu.lb/'),
      /sources\[0\].url/,
    ],
    [
      (m) => (m.articles[0].sources[0].url = 'http://www.balamand.edu.lb/'),
      /sources\[0\].url/,
    ],
    [
      (m) => (m.articles[0].sources[0].url = 'https:\\www.balamand.edu.lb'),
      /sources\[0\].url/,
    ],
    [
      (m) => m.articles[0].sources.push({ ...m.articles[0].sources[0] }),
      /sources.key/,
    ],
    [(m) => (m.articles[0].verifiedOn = '2026-02-29'), /calendar date/],
    [(m) => delete m.articles[0].verifiedOn, /published revisions/],
    [(m) => (m.articles[0].sources = []), /published revisions/],
    [(m) => (m.articles[0].academicYear = '2026/2027'), /academicYear/],
    [(m) => (m.articles[0].publication = 'publish'), /publication/],
    [
      (m) => (m.articles[0].validFrom = '2026-11-28T00:00:00'),
      /explicit offset/,
    ],
    [
      (m) => (m.articles[0].validFrom = '2026-02-30T00:00:00Z'),
      /calendar date/,
    ],
    [(m) => (m.articles[0].validFrom = '2026-11-28T24:00:00Z'), /invalid time/],
    [
      (m) => (m.articles[0].validFrom = '2026-11-28T00:00:00.1234Z'),
      /fractional digits/,
    ],
    [
      (m) => {
        m.articles[0].validFrom = '2026-11-28T00:00:00Z';
        m.articles[0].validUntil = '2026-11-28T00:00:00Z';
      },
      /strictly later/,
    ],
    [(m) => (m.articles[0].unexpected = true), /unsupported field/],
    [(m) => m.articles.push({ ...m.articles[0] }), /duplicate/],
  ];
  const f = await guideDirectory(t);
  for (const [mutate, expected] of cases) {
    const data = guideFixture();
    mutate(data);
    await f.save(data);
    await assert.rejects(loadGuideDataset(f.path), expected);
  }
});

test('draft optional fields, Gregorian leap date, UUID case and UTC boundaries normalize', async (t) => {
  const m = guideFixture('draft');
  const a = m.articles[0];
  m.sections[0].id = m.sections[0].id.toUpperCase();
  a.id = a.id.toUpperCase();
  a.sectionId = m.sections[0].id;
  a.verifiedOn = '2024-02-29';
  a.validFrom = '2026-11-28T02:00:00+02:00';
  a.validUntil = '2026-11-28T03:00:00.1+02:00';
  a.translationKey = null;
  a.sources = [];
  a.tags = [' z ', 'a', 'z'];
  const f = await guideDirectory(t, m);
  const result = (await loadGuideDataset(f.path)).articles[0];
  assert.equal(result.id, a.id.toLowerCase());
  assert.equal(result.validFrom, '2026-11-28T00:00:00.000Z');
  assert.equal(result.validUntil, '2026-11-28T01:00:00.100Z');
  assert.deepEqual(result.tags, ['a', 'z']);
});

test('duplicate JSON members are rejected, including escaped-equivalent names', async (t) => {
  const f = await guideDirectory(t);
  await writeFile(
    f.path,
    '{"schemaVersion":1,"\\u0073chemaVersion":1,"sections":[],"articles":[]}',
  );
  await assert.rejects(loadGuideDataset(f.path), /duplicate JSON member/);
});

test('only explicit Markdown is consumed; traversal, UTF-8 and symlink escapes fail', async (t) => {
  const f = await guideDirectory(t);
  const outside = await guideDirectory(t);
  await mkdir(join(f.directory, 'editorial'));
  await writeFile(
    join(f.directory, 'editorial', 'broken.json'),
    'invalid unrelated editorial content',
  );
  assert.equal((await loadGuideDataset(f.path)).articles.length, 1);
  for (const path of [
    '../outside.md',
    'articles/../../outside.md',
    '/absolute.md',
    'C:\\outside.md',
    'articles/body.md:stream',
    'articles/../body.md',
  ]) {
    const m = guideFixture();
    m.articles[0].markdownPath = path;
    await f.save(m);
    await assert.rejects(loadGuideDataset(f.path), /relative dataset path/);
  }
  await f.save();
  await writeFile(
    join(f.directory, 'articles/body.md'),
    new Uint8Array([0xc3, 0x28]),
  );
  await assert.rejects(loadGuideDataset(f.path), /UTF-8/);
  await writeFile(
    join(f.directory, 'articles/body.md'),
    '\uFEFF## محفوظ\r\n\r\nنص\r',
  );
  const bom = (await loadGuideDataset(f.path)).articles[0];
  assert.ok(bom.markdown.startsWith('\uFEFF'));
  assert.ok(!bom.markdown.includes('\r'));
  await symlink(
    outside.directory,
    join(f.directory, 'escape'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  const m = guideFixture();
  m.articles[0].markdownPath = 'escape/articles/body.md';
  await f.save(m);
  await assert.rejects(loadGuideDataset(f.path), /escapes the dataset/);
});

test('invalid complete input is rejected before asking the pool for a connection', async (t) => {
  const f = await guideDirectory(t);
  f.manifest.articles[0].version = 0;
  await f.save();
  let connected = false;
  await assert.rejects(
    importGuideDataset(
      {
        connect() {
          connected = true;
          throw new Error('must not connect');
        },
      },
      f.path,
    ),
    /version/,
  );
  assert.equal(connected, false);
});

test('CLI validation has no database requirement and failures do not echo private config', () => {
  const env = {
    ...process.env,
    PGHOST: 'invalid-secret-host',
    PGPASSWORD: 'private-password-sentinel',
  };
  const run = (args) =>
    spawnSync(process.execPath, ['dist/scripts/import-guide.js', ...args], {
      encoding: 'utf8',
      env,
    });
  const valid = run([
    '--validate',
    '--manifest',
    'data/guide/production/manifest.json',
  ]);
  assert.equal(valid.status, 0);
  assert.match(valid.stdout, /"articles":64/);
  for (const args of [
    [],
    ['--import'],
    ['--validate', '--import', '--manifest', 'data/guide/manifest.json'],
  ])
    assert.equal(run(args).status, 2);
  const invalid = run(['--import', '--manifest', 'data/guide/manifest.json']);
  assert.equal(invalid.status, 1);
  assert.doesNotMatch(
    invalid.stderr,
    /private-password-sentinel|invalid-secret-host/,
  );
});

test('Phase 2 recorded canonical digests agree with the production loader', async () => {
  const data = await loadGuideDataset('data/guide/production/manifest.json');
  const report = await readFile(
    resolve('data/guide/production/editorial/validation-report.md'),
    'utf8',
  );
  for (const a of data.articles)
    assert.ok(report.includes('`' + a.hash + '`'), a.slug);
});
