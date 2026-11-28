import type { Pool } from 'pg';
import type {
  GuideArticleDetail,
  GuideArticleSummary,
  GuideLocale,
  GuidePersistence,
  GuidePositions,
  GuideSectionRows,
  GuideSectionSummary,
} from './guide.types.js';
import { GUIDE_PAGE_SIZE } from './guide.types.js';

const summaryColumns = `r.article_id AS "articleId",r.version,r.title,r.slug,r.section_id AS "sectionId",
  r.summary,r.locale,r.tags,r.verified_on::text AS "verifiedOn"`;
const sectionColumns = `s.id AS "sectionId",s.slug,COALESCE(s.labels->>$2::text,s.labels->>'en') AS label,
  EXISTS(SELECT 1 FROM public.guide_section child WHERE child.parent_id=s.id) AS "hasChildren"`;

// Shared here with focused EXPLAIN tests; only parameter values come from requests.
export const guideArticlePageSql = `SELECT ${summaryColumns} FROM public.guide_published_article r
  WHERE r.section_id=$1 AND r.locale=$2 AND ($3::uuid IS NULL OR
    (r.title,r.article_id)>((SELECT title FROM public.guide_article_revision WHERE article_id=$3 AND version=$4),$3::uuid))
  ORDER BY r.title ASC,r.article_id ASC LIMIT $5`;

export const guideSearchSql = `WITH query AS MATERIALIZED (
  SELECT websearch_to_tsquery(public.guide_search_config($1),public.guide_normalize_search($2)) AS q
), hits AS (
  SELECT ${summaryColumns},ts_rank_cd(r.search_vector,query.q)::double precision AS rank,
    left(regexp_replace(r.search_text,'[[:space:]]+',' ','g'),240) AS excerpt
  FROM public.guide_published_article r CROSS JOIN query
  WHERE r.locale=$1 AND r.search_vector @@ query.q
) SELECT * FROM hits WHERE ($3::double precision IS NULL OR rank<$3 OR (rank=$3 AND "articleId">$4::uuid))
  ORDER BY rank DESC,"articleId" ASC LIMIT $5`;

export const guideBookmarkPageSql = `SELECT ${summaryColumns},
  to_char(b.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "savedAt"
  FROM public.guide_bookmark b JOIN public.guide_published_article r ON r.article_id=b.article_id
  WHERE b.user_id=$1 AND ($2::timestamptz IS NULL OR b.created_at<$2 OR (b.created_at=$2 AND b.article_id>$3::uuid))
  ORDER BY b.created_at DESC,b.article_id ASC LIMIT $4`;

function summary(row: GuideArticleSummary): GuideArticleSummary {
  // Enumerate the response fields so cursor positions/ranks and future SQL additions stay private.
  return {
    articleId: row.articleId,
    version: row.version,
    title: row.title,
    slug: row.slug,
    sectionId: row.sectionId,
    summary: row.summary,
    locale: row.locale,
    tags: row.tags,
    verifiedOn: row.verifiedOn,
  };
}

export class GuideRepository implements GuidePersistence {
  constructor(private readonly pool: Pool) {}

  async roots(locale: GuideLocale) {
    return (
      await this.pool.query<GuideSectionSummary>(
        `SELECT ${sectionColumns} FROM public.guide_section s
      WHERE s.parent_id IS NOT DISTINCT FROM $1::uuid ORDER BY s.sort_order,s.id`,
        [null, locale],
      )
    ).rows;
  }

  async section(
    id: string,
    locale: GuideLocale,
    after: GuidePositions['section'] | null,
  ): Promise<GuideSectionRows | undefined> {
    const client = await this.pool.connect();
    let committed = false;
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const breadcrumb = (
        await client.query<GuideSectionSummary>(
          `WITH RECURSIVE lineage AS (
        SELECT id,parent_id,depth FROM public.guide_section WHERE id=$1
        UNION ALL SELECT p.id,p.parent_id,p.depth FROM public.guide_section p JOIN lineage c ON c.parent_id=p.id
      ) SELECT ${sectionColumns} FROM lineage JOIN public.guide_section s ON s.id=lineage.id ORDER BY lineage.depth`,
          [id, locale],
        )
      ).rows;
      const section = breadcrumb.at(-1);
      let result: GuideSectionRows | undefined;
      if (section) {
        const subsections = (
          await client.query<GuideSectionSummary>(
            `SELECT ${sectionColumns} FROM public.guide_section s
          WHERE s.parent_id=$1 ORDER BY s.sort_order,s.id`,
            [id, locale],
          )
        ).rows;
        const rows = (
          await client.query<GuideArticleSummary>(guideArticlePageSql, [
            id,
            locale,
            after?.articleId ?? null,
            after?.version ?? null,
            GUIDE_PAGE_SIZE + 1,
          ])
        ).rows;
        result = {
          section,
          breadcrumb,
          subsections,
          articles: rows.map((row) => ({
            item: summary(row),
            position: { articleId: row.articleId, version: row.version },
          })),
        };
      }
      await client.query('COMMIT');
      committed = true;
      return result;
    } finally {
      try {
        if (!committed) await client.query('ROLLBACK');
      } finally {
        client.release(!committed);
      }
    }
  }

  async article(id: string): Promise<GuideArticleDetail | undefined> {
    const row = (
      await this.pool.query<
        GuideArticleSummary & {
          markdown: string;
          sources: GuideArticleDetail['sources'];
          academicYear: string | null;
          validFrom: Date | null;
          validUntil: Date | null;
        }
      >(
        `SELECT ${summaryColumns},r.markdown,r.academic_year AS "academicYear",r.valid_from AS "validFrom",r.valid_until AS "validUntil",
      (SELECT jsonb_agg(jsonb_build_object('key',s.source_key,'url',s.url,'label',s.label,'locator',s.locator) ORDER BY s.source_key COLLATE "C")
       FROM public.guide_article_source s WHERE s.article_id=r.article_id AND s.version=r.version) AS sources
      FROM public.guide_published_article r WHERE r.article_id=$1`,
        [id],
      )
    ).rows[0];
    return row
      ? {
          ...summary(row),
          markdown: row.markdown,
          sources: row.sources,
          academicYear: row.academicYear,
          validFrom: row.validFrom?.toISOString() ?? null,
          validUntil: row.validUntil?.toISOString() ?? null,
        }
      : undefined;
  }

  async search(
    q: string,
    locale: GuideLocale,
    after: GuidePositions['search'] | null,
  ) {
    const rows = (
      await this.pool.query<
        GuideArticleSummary & { rank: number; excerpt: string }
      >(guideSearchSql, [
        locale,
        q,
        after?.rank ?? null,
        after?.articleId ?? null,
        GUIDE_PAGE_SIZE + 1,
      ])
    ).rows;
    return rows.map((row) => ({
      item: { ...summary(row), excerpt: row.excerpt },
      position: { articleId: row.articleId, rank: row.rank },
    }));
  }

  async bookmarks(owner: string, after: GuidePositions['bookmarks'] | null) {
    const rows = (
      await this.pool.query<GuideArticleSummary & { savedAt: string }>(
        guideBookmarkPageSql,
        [
          owner,
          after?.savedAt ?? null,
          after?.articleId ?? null,
          GUIDE_PAGE_SIZE + 1,
        ],
      )
    ).rows;
    return rows.map((row) => ({
      item: summary(row),
      position: { articleId: row.articleId, savedAt: row.savedAt },
    }));
  }

  async saveBookmark(owner: string, articleId: string) {
    const row = (
      await this.pool.query<{ eligible: boolean }>(
        `WITH eligible AS MATERIALIZED (
      SELECT article_id FROM public.guide_published_article WHERE article_id=$2
    ), inserted AS (
      INSERT INTO public.guide_bookmark(user_id,article_id) SELECT $1,article_id FROM eligible
      ON CONFLICT(user_id,article_id) DO NOTHING RETURNING article_id
    ) SELECT EXISTS(SELECT 1 FROM eligible) AS eligible`,
        [owner, articleId],
      )
    ).rows[0]!;
    return row.eligible;
  }

  async removeBookmark(owner: string, articleId: string) {
    await this.pool.query(
      'DELETE FROM public.guide_bookmark WHERE user_id=$1 AND article_id=$2',
      [owner, articleId],
    );
  }
}
