import type { Pool } from 'pg';
import type { GuideArticleRef } from '../../shared/guide-article-ref.js';
import type { KnowledgeLocale } from './knowledge.types.js';

export interface KnowledgeSource {
  readonly key: string;
  readonly url: string;
  readonly label: string;
  readonly locator: string | null;
}

export interface RankedChunk extends GuideArticleRef {
  readonly chunkId: string;
  readonly articleSlug: string;
  readonly locale: KnowledgeLocale;
  readonly ordinal: number;
  readonly headingPath: readonly string[];
  readonly body: string;
  readonly contentHash: string;
  readonly sources: readonly KnowledgeSource[];
  readonly channel: 'semantic' | 'lexical';
  readonly rank: number;
  readonly value: number;
}

interface CandidateQuery {
  readonly text: string;
  readonly english: readonly string[];
  readonly arabic: readonly string[];
  readonly acronym: string | null;
  readonly vector: number[] | null;
  readonly chunkerVersion: string;
  readonly profileId: string;
  readonly semanticLimit: number;
  readonly lexicalLimit: number;
  readonly maximumCosineDistance: number;
}

export class KnowledgeRetrievalRepository {
  constructor(private readonly pool: Pool) {}

  async candidates(query: CandidateQuery) {
    const { rows } = await this.pool.query<RankedChunk>(
      `
      WITH query_text AS (
        SELECT terms.locale, websearch_to_tsquery(cfg.language, public.guide_normalize_search($6)) AS strict,
          websearch_to_tsquery(cfg.language, public.guide_normalize_search(array_to_string(terms.words,' OR '))) AS loose,
          tsvector_to_array(to_tsvector(cfg.language, public.guide_normalize_search(array_to_string(terms.words,' ')))) AS lexemes
        FROM (VALUES ('en'::text,$7::text[]),('ar'::text,$8::text[])) terms(locale,words)
        CROSS JOIN LATERAL (SELECT public.guide_search_config(terms.locale) AS language) cfg
      ), metadata_candidates AS (
        SELECT c.id, public.guide_article_search(c.locale,p.title,p.summary,p.tags,'') @@ q.strict AS metadata_match,
          $9::text IS NOT NULL AND EXISTS (
            SELECT 1 FROM public.guide_article_source s
            WHERE (s.article_id,s.version)=(c.article_id,c.article_version) AND $9 = (
              SELECT string_agg(left(w.word,1),'' ORDER BY w.position)
              FROM regexp_split_to_table(lower(s.label),'[^a-z]+') WITH ORDINALITY w(word,position)
              WHERE w.word NOT IN ('','a','an','and','at','for','in','of','the','to')
            )
          ) AS alias_match
        FROM public.ai_current_article_chunk c
        JOIN query_text q ON q.locale=c.locale
        JOIN public.guide_published_article p ON (p.article_id,p.version)=(c.article_id,c.article_version)
        WHERE c.chunker_version=$1 AND c.ordinal=0 AND $10::int > 0
      ), lexical_candidates AS (
        SELECT c.id FROM public.ai_current_article_chunk c JOIN query_text q ON q.locale=c.locale
        WHERE c.chunker_version=$1 AND $10::int > 0 AND (c.search_vector @@ q.strict OR c.search_vector @@ q.loose)
        UNION
        SELECT id FROM metadata_candidates WHERE metadata_match OR alias_match
      ), lexical_scored AS (
        SELECT c.id,c.article_id,c.ordinal,
          (CASE WHEN c.search_vector @@ q.strict THEN 2 ELSE 0 END
           + CASE WHEN metadata.metadata_match THEN 1 ELSE 0 END
           + CASE WHEN metadata.alias_match THEN 2 ELSE 0 END
           + ts_rank_cd(c.search_vector,q.loose,32)
           + hits.count::float8 / greatest(cardinality(q.lexemes),1))::float8 AS value
        FROM lexical_candidates candidates JOIN public.ai_current_article_chunk c ON c.id=candidates.id
        JOIN query_text q ON q.locale=c.locale
        LEFT JOIN metadata_candidates metadata ON metadata.id=c.id
        CROSS JOIN LATERAL (SELECT count(*) AS count FROM unnest(q.lexemes) word
          WHERE word=ANY(tsvector_to_array(c.search_vector))) hits
        WHERE c.search_vector @@ q.strict OR
          (c.search_vector @@ q.loose AND hits.count >= least(cardinality(q.lexemes),greatest(2,ceil(cardinality(q.lexemes)*0.4)))) OR
          metadata.metadata_match OR metadata.alias_match
        ORDER BY value DESC,c.article_id,c.ordinal,c.id LIMIT $10
      ), vector_scored AS (
        SELECT c.id,c.article_id,c.ordinal,e.embedding OPERATOR(public.<=>) $3::public.vector AS value
        FROM public.ai_current_article_chunk c
        JOIN public.ai_chunk_embedding e ON e.chunk_id=c.id AND e.profile_id=$2
        WHERE c.chunker_version=$1 AND $3::public.vector IS NOT NULL AND $4::int > 0
          AND e.embedding OPERATOR(public.<=>) $3::public.vector <= $5::float8
        ORDER BY value,c.article_id,c.ordinal,c.id LIMIT $4
      ), ranked AS (
        SELECT id,value,'lexical'::text AS channel,
          row_number() OVER (ORDER BY value DESC,article_id,ordinal,id)::int AS rank FROM lexical_scored
        UNION ALL
        SELECT id,value,'semantic'::text,
          row_number() OVER (ORDER BY value,article_id,ordinal,id)::int FROM vector_scored
      )
      SELECT c.id AS "chunkId",c.article_id AS "articleId",p.slug AS "articleSlug",c.article_version AS version,p.title,
        c.locale,c.ordinal,c.heading_path AS "headingPath",c.body,c.content_hash AS "contentHash",r.channel,r.rank,r.value,refs.sources
      FROM ranked r JOIN public.ai_current_article_chunk c ON c.id=r.id
      JOIN public.guide_published_article p ON (p.article_id,p.version)=(c.article_id,c.article_version)
      CROSS JOIN LATERAL (
        SELECT coalesce(jsonb_agg(jsonb_build_object('key',s.source_key,'url',s.url,'label',s.label,'locator',s.locator)
          ORDER BY s.source_key),'[]'::jsonb) AS sources
        FROM public.guide_article_source s WHERE (s.article_id,s.version)=(c.article_id,c.article_version)
      ) refs ORDER BY r.channel,r.rank`,
      [
        query.chunkerVersion,
        query.profileId,
        query.vector ? JSON.stringify(query.vector) : null,
        query.semanticLimit,
        query.maximumCosineDistance,
        query.text,
        query.english,
        query.arabic,
        query.acronym,
        query.lexicalLimit,
      ],
    );
    return rows;
  }
}
