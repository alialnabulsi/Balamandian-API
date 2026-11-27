import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Pool } from 'pg';
import { readDatabaseConfig } from '../config/database.js';
import { createDatabasePool, verifyDatabase } from '../shared/database/pool.js';

interface StarterSection {
  id: string;
  slug: string;
  parentId: string | null;
  labels: { en: string; ar?: string };
  sortOrder: number;
}

interface StarterSource {
  key: string;
  url: string;
  label: string;
  locator?: string;
}

interface StarterArticle {
  id: string;
  slug: string;
  sectionId: string;
  locale: 'en' | 'ar';
  translationKey: string | null;
  version: 1;
  title: string;
  summary: string;
  markdownPath: string;
  tags: string[];
  sources: StarterSource[];
  verifiedOn: string;
  publication: 'published';
  academicYear?: string;
  validFrom?: string;
  validUntil?: string;
}

const dataset = new URL('../../data/guide/', import.meta.url);
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function utcInstant(value: string | undefined) {
  if (value === undefined) return null;
  if (
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(
      value,
    )
  )
    throw new Error(
      'Guide applicability timestamps require an explicit offset',
    );
  return new Date(value).toISOString();
}

async function loadStarter() {
  // This command seeds the checked-in starter only. Database constraints are also
  // checked at commit. The production importer will validate arbitrary manifests.
  const manifest = JSON.parse(
    await readFile(new URL('manifest.json', dataset), 'utf8'),
  ) as {
    schemaVersion: number;
    sections: StarterSection[];
    articles: StarterArticle[];
  };
  if (
    manifest.schemaVersion !== 1 ||
    !Array.isArray(manifest.sections) ||
    !Array.isArray(manifest.articles)
  )
    throw new Error('Expected a version 1 Guide starter manifest');

  const byId = new Map(
    manifest.sections.map((section) => [section.id, section]),
  );
  if (
    byId.size !== manifest.sections.length ||
    new Set(manifest.articles.map(({ id }) => id)).size !==
      manifest.articles.length
  )
    throw new Error('Duplicate Guide starter identity');

  const sections = manifest.sections.map((section) => {
    if (!uuidPattern.test(section.id) || !slugPattern.test(section.slug))
      throw new Error('Invalid Guide starter section identity');
    const visited = new Set([section.id]);
    let parentId = section.parentId;
    while (parentId !== null) {
      const parent = byId.get(parentId);
      if (!parent || visited.has(parentId))
        throw new Error('Invalid Guide starter parent graph');
      visited.add(parentId);
      parentId = parent.parentId;
    }
    return { ...section, depth: visited.size - 1 };
  });

  const articles = await Promise.all(
    manifest.articles.map(async (article) => {
      if (
        article.version !== 1 ||
        article.publication !== 'published' ||
        !uuidPattern.test(article.id) ||
        !slugPattern.test(article.slug) ||
        !byId.has(article.sectionId) ||
        article.markdownPath !== `articles/${article.slug}.md` ||
        !/^\d{4}-\d{2}-\d{2}$/.test(article.verifiedOn) ||
        article.sources.length === 0
      )
        throw new Error('Invalid Guide starter article');

      const markdown = (
        await readFile(new URL(article.markdownPath, dataset), 'utf8')
      ).replace(/\r\n?/g, '\n');
      const tags = [...new Set(article.tags.map((tag) => tag.trim()))].sort();
      if (tags.includes('')) throw new Error('Guide tags must be nonempty');
      const sources = article.sources
        .toSorted((a, b) => {
          if (a.key === b.key) return 0;
          return a.key < b.key ? -1 : 1;
        })
        .map((source) => {
          const url = new URL(source.url);
          if (
            url.protocol !== 'https:' ||
            url.username ||
            url.password ||
            !(
              url.hostname === 'balamand.edu.lb' ||
              url.hostname.endsWith('.balamand.edu.lb')
            )
          )
            throw new Error(
              'Guide starter sources must be official university HTTPS URLs',
            );
          return {
            key: source.key,
            url: source.url,
            label: source.label,
            locator: source.locator ?? null,
          };
        });
      const record = {
        id: article.id,
        slug: article.slug,
        sectionId: article.sectionId,
        locale: article.locale,
        translationKey: article.translationKey ?? null,
        version: article.version,
        title: article.title,
        summary: article.summary,
        markdown,
        tags,
        sources,
        verifiedOn: article.verifiedOn,
        publication: article.publication,
        academicYear: article.academicYear ?? null,
        validFrom: utcInstant(article.validFrom),
        validUntil: utcInstant(article.validUntil),
      };
      const hash = createHash('sha256')
        .update(JSON.stringify(record))
        .digest('hex');
      // The starter uses headings and paragraphs. Production imports extract
      // visible text using the agreed Markdown rules.
      return {
        ...record,
        hash,
        searchText: markdown.replace(/^#{1,6} +/gm, ''),
      };
    }),
  );
  return { sections, articles };
}

export async function seedGuideStarter(pool: Pool) {
  const { sections, articles } = await loadStarter();
  const client = await pool.connect();
  let inserted = 0;
  let committed = false;
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(18022026, 2)');
    for (const section of sections) {
      await client.query(
        `INSERT INTO public.guide_section(id, slug, parent_id, depth, labels, sort_order)
        VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (id) DO NOTHING`,
        [
          section.id,
          section.slug,
          section.parentId,
          section.depth,
          section.labels,
          section.sortOrder,
        ],
      );
      const existing = await client.query<{ slug: string }>(
        'SELECT slug FROM public.guide_section WHERE id=$1',
        [section.id],
      );
      if (existing.rows[0]?.slug !== section.slug)
        throw new Error('Guide starter section identity conflicts');
    }
    for (const article of articles) {
      const existing = await client.query<{ record_hash: string }>(
        'SELECT record_hash FROM public.guide_article_revision WHERE article_id=$1 AND version=$2',
        [article.id, article.version],
      );
      if (existing.rows[0]) {
        if (existing.rows[0].record_hash !== article.hash)
          throw new Error('Guide starter revision hash conflicts');
        continue;
      }
      await client.query(
        `INSERT INTO public.guide_article(id, slug, locale, translation_key, latest_version, published_version)
        VALUES ($1,$2,$3,$4,$5,$5)`,
        [
          article.id,
          article.slug,
          article.locale,
          article.translationKey,
          article.version,
        ],
      );
      await client.query(
        `INSERT INTO public.guide_article_revision
        (article_id, version, locale, section_id, title, summary, markdown, search_text, tags, verified_on,
         academic_year, valid_from, valid_until, publication, source_count, record_hash)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
        [
          article.id,
          article.version,
          article.locale,
          article.sectionId,
          article.title,
          article.summary,
          article.markdown,
          article.searchText,
          article.tags,
          article.verifiedOn,
          article.academicYear,
          article.validFrom,
          article.validUntil,
          article.publication,
          article.sources.length,
          article.hash,
        ],
      );
      for (const source of article.sources) {
        await client.query(
          `INSERT INTO public.guide_article_source(article_id, version, source_key, url, label, locator)
          VALUES ($1,$2,$3,$4,$5,$6)`,
          [
            article.id,
            article.version,
            source.key,
            source.url,
            source.label,
            source.locator,
          ],
        );
      }
      inserted++;
    }
    await client.query('COMMIT');
    committed = true;
    return inserted;
  } finally {
    try {
      if (!committed) await client.query('ROLLBACK');
    } finally {
      client.release(!committed);
    }
  }
}

if (import.meta.main) {
  let pool: Pool | undefined;
  try {
    pool = createDatabasePool(readDatabaseConfig());
    await verifyDatabase(pool);
    const inserted = await seedGuideStarter(pool);
    console.info(
      `Guide starter initialized: ${inserted} article revisions inserted.`,
    );
  } catch {
    console.error(
      'Guide starter initialization failed. Check migrations, dataset, and conflicting identities or revision hashes.',
    );
    process.exitCode = 1;
  } finally {
    await pool?.end();
  }
}
