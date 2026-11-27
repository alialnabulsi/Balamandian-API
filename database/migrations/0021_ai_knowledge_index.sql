CREATE TABLE public.ai_embedding_profile (
    id text PRIMARY KEY CHECK (id ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    provider text NOT NULL CHECK (btrim(provider) <> ''),
    model text NOT NULL CHECK (btrim(model) <> ''),
    dimensions integer NOT NULL CHECK (dimensions BETWEEN 1 AND 16000),
    UNIQUE (id, dimensions)
);

CREATE FUNCTION public.ai_reject_embedding_profile_change() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Embedding profiles are immutable; create a new profile'
        USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER ai_embedding_profile_immutable BEFORE UPDATE OR DELETE ON public.ai_embedding_profile FOR EACH ROW
    EXECUTE FUNCTION public.ai_reject_embedding_profile_change();

INSERT INTO public.ai_embedding_profile (id, provider, model, dimensions)
VALUES ('openai-text-embedding-3-small-1536', 'openai', 'text-embedding-3-small', 1536);

CREATE TABLE public.ai_article_index (
    article_id uuid NOT NULL,
    article_version integer NOT NULL,
    chunker_version text NOT NULL CHECK (btrim(chunker_version) <> ''),
    profile_id text NOT NULL REFERENCES public.ai_embedding_profile (id),
    state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'indexing', 'ready', 'failed')),
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    retry_at timestamptz,
    lease_token uuid,
    lease_expires_at timestamptz,
    completed_at timestamptz,
    failure_code text CHECK (failure_code ~ '^[A-Z][A-Z0-9_]*$'),
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (article_id, article_version, chunker_version, profile_id),
    FOREIGN KEY (article_id, article_version) REFERENCES public.guide_article_revision (article_id, version),
    CHECK ((state = 'indexing') = (lease_token IS NOT NULL) AND (lease_token IS NULL) = (lease_expires_at IS NULL)),
    CHECK ((state = 'ready') = (completed_at IS NOT NULL)),
    CHECK ((state = 'failed') = (failure_code IS NOT NULL)),
    CHECK (retry_at IS NULL OR state IN ('pending', 'failed'))
);

CREATE INDEX ai_article_index_due_idx ON public.ai_article_index (profile_id, retry_at)
    WHERE state IN ('pending', 'failed');
CREATE INDEX ai_article_index_lease_idx ON public.ai_article_index (lease_expires_at) WHERE state = 'indexing';
CREATE INDEX ai_article_index_profile_idx ON public.ai_article_index (profile_id);

CREATE TABLE public.ai_article_chunk (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    article_id uuid NOT NULL,
    article_version integer NOT NULL,
    chunker_version text NOT NULL CHECK (btrim(chunker_version) <> ''),
    ordinal integer NOT NULL CHECK (ordinal >= 0),
    heading_path text[] NOT NULL DEFAULT '{}',
    body text NOT NULL CHECK (btrim(body) <> ''),
    content_hash text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
    locale text NOT NULL,
    search_vector tsvector GENERATED ALWAYS AS (
        to_tsvector(public.guide_search_config(locale), public.guide_normalize_search(body))
    ) STORED,
    UNIQUE (article_id, article_version, chunker_version, ordinal),
    FOREIGN KEY (article_id, article_version) REFERENCES public.guide_article_revision (article_id, version),
    FOREIGN KEY (article_id, locale) REFERENCES public.guide_article (id, locale)
);

CREATE INDEX ai_chunk_search_idx ON public.ai_article_chunk USING gin (search_vector);

CREATE TABLE public.ai_chunk_embedding (
    chunk_id uuid NOT NULL REFERENCES public.ai_article_chunk (id) ON DELETE CASCADE,
    profile_id text NOT NULL,
    dimensions integer NOT NULL,
    input_hash text NOT NULL CHECK (input_hash ~ '^[0-9a-f]{64}$'),
    embedding public.vector NOT NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (chunk_id, profile_id),
    FOREIGN KEY (profile_id, dimensions) REFERENCES public.ai_embedding_profile (id, dimensions),
    CHECK (public.vector_dims(embedding) = dimensions AND public.vector_norm(embedding) > 0)
);

CREATE INDEX ai_embedding_profile_reuse_idx ON public.ai_chunk_embedding (profile_id, input_hash);

CREATE VIEW public.ai_current_article_chunk AS
    SELECT c.* FROM public.ai_article_chunk c
    JOIN public.guide_published_article r ON (r.article_id, r.version) = (c.article_id, c.article_version);
