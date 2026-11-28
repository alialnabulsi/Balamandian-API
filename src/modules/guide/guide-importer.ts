import type { Pool, PoolClient } from 'pg';
import { guideSectionDepths, loadGuideDataset } from './guide-dataset.js';
import { GuideDatasetError } from './guide-import.types.js';
import type {
  GuideImportCounts,
  GuideSectionInput,
  LoadedGuideArticle,
  LoadedGuideDataset,
} from './guide-import.types.js';

interface StoredSection {
  id: string;
  slug: string;
  parent_id: string | null;
  depth: number;
  labels: GuideSectionInput['labels'];
  sort_order: number;
}

interface StoredArticle {
  id: string;
  slug: string;
  locale: string;
  translation_key: string | null;
  latest_version: number;
  published_version: number | null;
}

async function planArticles(client: PoolClient, dataset: LoadedGuideDataset) {
  const plans: {
    article: LoadedGuideArticle;
    existing: boolean;
    replay: boolean;
  }[] = [];
  for (const [index, article] of dataset.articles.entries()) {
    const at = `articles[${index}]`;
    const found = await client.query<StoredArticle>(
      `SELECT id, slug, locale, translation_key, latest_version, published_version
       FROM public.guide_article WHERE id=$1 OR slug=$2
       OR (translation_key=$3 AND locale=$4) FOR UPDATE`,
      [article.id, article.slug, article.translationKey, article.locale],
    );
    if (found.rows.some((row) => row.id !== article.id))
      throw new GuideDatasetError(
        at,
        'slug or translation identity belongs to a different article UUID',
      );
    const existing = found.rows[0];
    if (
      existing &&
      (existing.slug !== article.slug ||
        existing.locale !== article.locale ||
        existing.translation_key !== article.translationKey)
    )
      throw new GuideDatasetError(
        at,
        'immutable slug, locale or translationKey differs from the stored identity',
      );
    const revision = await client.query<{ record_hash: string }>(
      'SELECT record_hash FROM public.guide_article_revision WHERE article_id=$1 AND version=$2',
      [article.id, article.version],
    );
    const stored = revision.rows[0];
    if (stored && stored.record_hash !== article.hash)
      throw new GuideDatasetError(
        at,
        'existing version has a different canonical hash; append a higher revision',
      );
    // Historical exact replay is safe, even when a later revision already exists.
    if (!stored && existing && article.version <= existing.latest_version)
      throw new GuideDatasetError(
        at,
        'cannot insert an older revision; append above the current latest version',
      );
    plans.push({ article, existing: !!existing, replay: !!stored });
  }
  return plans;
}

async function applySections(
  client: PoolClient,
  dataset: LoadedGuideDataset,
  counts: GuideImportCounts,
) {
  const stored = (
    await client.query<StoredSection>(
      'SELECT id, slug, parent_id, depth, labels, sort_order FROM public.guide_section FOR UPDATE',
    )
  ).rows;
  const original = new Map(stored.map((s) => [s.id, s]));
  const merged = new Map<string, GuideSectionInput>(
    stored.map((s) => [
      s.id,
      {
        id: s.id,
        slug: s.slug,
        parentId: s.parent_id,
        labels: s.labels,
        sortOrder: s.sort_order,
      },
    ]),
  );
  for (const [index, section] of dataset.sections.entries()) {
    const existing = original.get(section.id);
    if (
      (existing && existing.slug !== section.slug) ||
      stored.some((s) => s.slug === section.slug && s.id !== section.id)
    )
      throw new GuideDatasetError(
        `sections[${index}]`,
        'immutable section UUID/slug conflicts with a stored identity',
      );
    merged.set(section.id, section);
  }
  // Include omitted descendants: reparenting an ancestor changes their depths too.
  const sections = [...merged.values()];
  const depths = guideSectionDepths(sections);
  const supplied = new Set(dataset.sections.map((s) => s.id));
  for (const section of sections) {
    const existing = original.get(section.id);
    const depth = depths.get(section.id)!;
    if (!existing) {
      await client.query(
        `INSERT INTO public.guide_section(id,slug,parent_id,depth,labels,sort_order)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [
          section.id,
          section.slug,
          section.parentId,
          depth,
          section.labels,
          section.sortOrder,
        ],
      );
      counts.createdSections++;
    } else if (
      existing.parent_id !== section.parentId ||
      existing.depth !== depth ||
      existing.sort_order !== section.sortOrder ||
      existing.labels.en !== section.labels.en ||
      existing.labels.ar !== section.labels.ar
    ) {
      await client.query(
        'UPDATE public.guide_section SET parent_id=$2,depth=$3,labels=$4,sort_order=$5 WHERE id=$1',
        [
          section.id,
          section.parentId,
          depth,
          section.labels,
          section.sortOrder,
        ],
      );
      counts.updatedSections++;
    } else if (supplied.has(section.id)) counts.unchangedSections++;
  }
}

async function insertRevision(client: PoolClient, article: LoadedGuideArticle) {
  await client.query(
    `INSERT INTO public.guide_article_revision
     (article_id,version,locale,section_id,title,summary,markdown,search_text,tags,
      verified_on,academic_year,valid_from,valid_until,publication,source_count,record_hash)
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
      `INSERT INTO public.guide_article_source(article_id,version,source_key,url,label,locator)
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
}

async function applyDataset(
  pool: Pool,
  dataset: LoadedGuideDataset,
): Promise<GuideImportCounts> {
  const counts: GuideImportCounts = {
    createdSections: 0,
    updatedSections: 0,
    unchangedSections: 0,
    createdArticles: 0,
    insertedRevisions: 0,
    unchangedRevisions: 0,
    publicationActions: { draft: 0, published: 0, unpublished: 0 },
  };
  const client = await pool.connect();
  let committed = false;
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(18022026, 2)');
    const plans = await planArticles(client, dataset);
    await applySections(client, dataset, counts);
    for (const { article, existing, replay } of plans) {
      if (replay) {
        counts.unchangedRevisions++;
        continue;
      }
      if (!existing) {
        await client.query(
          `INSERT INTO public.guide_article(id,slug,locale,translation_key,latest_version,published_version)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [
            article.id,
            article.slug,
            article.locale,
            article.translationKey,
            article.version,
            article.publication === 'published' ? article.version : null,
          ],
        );
        counts.createdArticles++;
      }
      await insertRevision(client, article);
      if (existing) {
        await client.query(
          `UPDATE public.guide_article SET latest_version=$2,published_version=
           CASE $3 WHEN 'published' THEN $2 WHEN 'unpublished' THEN NULL ELSE published_version END
           WHERE id=$1`,
          [article.id, article.version, article.publication],
        );
      }
      counts.insertedRevisions++;
      counts.publicationActions[article.publication]++;
    }
    // Existing initially-deferred constraints verify the complete graph and pointers.
    await client.query('COMMIT');
    committed = true;
    return counts;
  } finally {
    try {
      if (!committed) await client.query('ROLLBACK');
    } finally {
      client.release(!committed);
    }
  }
}

export async function importGuideDataset(
  pool: Pool,
  manifestPath: string,
): Promise<GuideImportCounts> {
  // All filesystem content is validated and frozen in memory before connecting or writing.
  const dataset = await loadGuideDataset(manifestPath);
  return applyDataset(pool, dataset);
}
