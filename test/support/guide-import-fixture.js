import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute } from 'node:path';

export function guideFixture(publication = 'published') {
  const sectionId = randomUUID();
  const articleId = randomUUID();
  return {
    schemaVersion: 1,
    sections: [
      {
        id: sectionId,
        slug: `section-${sectionId}`,
        parentId: null,
        labels: { en: 'Test section', ar: 'قسم تجريبي' },
        sortOrder: 0,
      },
    ],
    articles: [
      {
        id: articleId,
        slug: `article-${articleId}`,
        sectionId,
        locale: 'en',
        translationKey: null,
        version: 1,
        title: 'Synthetic test article',
        summary: 'Synthetic evidence for importer tests.',
        markdownPath: 'articles/body.md',
        tags: ['guide', 'test'],
        sources: [
          {
            key: 'uob-test',
            url: 'https://www.balamand.edu.lb/CurrentStudents/Pages/Home.aspx',
            label: 'Synthetic source reference',
            locator: 'Test locator',
          },
        ],
        verifiedOn: '2026-11-28',
        publication,
      },
    ],
  };
}

export async function guideDirectory(
  t,
  manifest = guideFixture(),
  markdown = '## Synthetic heading\n\nVerified synthetic fixture.\n',
) {
  const directory = await mkdtemp(join(tmpdir(), 'balamandian-guide-import-'));
  t.after(async () => {
    const target = resolve(directory);
    const contained = relative(resolve(tmpdir()), target);
    assert.ok(
      !isAbsolute(contained) &&
        !contained.startsWith('..') &&
        contained.startsWith('balamandian-guide-import-'),
    );
    await rm(target, { recursive: true, force: true });
  });
  await mkdir(join(directory, 'articles'));
  await writeFile(join(directory, 'articles/body.md'), markdown);
  const path = join(directory, 'manifest.json');
  async function save(value = manifest) {
    await writeFile(path, JSON.stringify(value));
  }
  await save();
  return { directory, path, manifest, save };
}
