import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import type { GuideArticleRef } from '../../shared/guide-article-ref.js';
import type { EmbeddingModel } from '../../integrations/openai/embeddings.js';

export type KnowledgeLocale = 'en' | 'ar';

export interface EmbeddingProfile extends EmbeddingModel {
  readonly id: string;
  readonly provider: string;
}

export const initialEmbeddingProfile: EmbeddingProfile = {
  id: 'openai-text-embedding-3-small-1536',
  provider: 'openai',
  model: 'text-embedding-3-small',
  dimensions: 1536,
};

export async function loadEmbeddingProfile(pool: Pool) {
  const expected = initialEmbeddingProfile;
  const {
    rows: [profile],
  } = await pool.query<EmbeddingProfile>(
    'SELECT id, provider, model, dimensions FROM public.ai_embedding_profile WHERE id = $1',
    [expected.id],
  );
  if (
    !profile ||
    profile.provider !== expected.provider ||
    profile.model !== expected.model ||
    profile.dimensions !== expected.dimensions
  )
    throw new Error(
      'The approved Guide embedding profile is missing or invalid.',
    );
  return profile;
}

export interface PublishedKnowledgeArticle extends GuideArticleRef {
  readonly locale: KnowledgeLocale;
  readonly markdown: string;
}

export interface KnowledgeChunk {
  readonly ordinal: number;
  readonly headingPath: readonly string[];
  readonly body: string;
  readonly contentHash: string;
  readonly embeddingInput: string;
  readonly inputHash: string;
}

export function knowledgeHash(value: string) {
  return createHash('sha256').update(value).digest('hex');
}
