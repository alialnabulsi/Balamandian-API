CREATE TABLE public.guide_section (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    parent_id uuid,
    depth integer NOT NULL CHECK (depth >= 0),
    parent_depth integer GENERATED ALWAYS AS (depth - 1) STORED,
    labels jsonb NOT NULL CHECK (
        jsonb_typeof(labels) = 'object' AND jsonb_typeof(labels->'en') = 'string'
        AND coalesce(btrim(labels->>'en'), '') <> ''
        AND (NOT labels ? 'ar' OR (jsonb_typeof(labels->'ar') = 'string'
            AND btrim(labels->>'ar') <> ''))
    ),
    sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
    CHECK ((parent_id IS NULL) = (depth = 0)),
    UNIQUE (id, depth),
    FOREIGN KEY (parent_id, parent_depth) REFERENCES public.guide_section (id, depth)
        DEFERRABLE INITIALLY DEFERRED
);

-- Every parent has a strictly smaller depth, so cycles cannot commit.
CREATE INDEX guide_section_browse_idx ON public.guide_section (parent_id, sort_order, id);

CREATE FUNCTION public.guide_normalize_search(text) RETURNS text
    LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
    RETURN regexp_replace($1, '[ؐ-ؚـً-ٰٟۖ-ۭ]', '', 'g');

CREATE FUNCTION public.guide_search_config(text) RETURNS regconfig
    LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
    RETURN CASE WHEN $1 = 'ar' THEN 'pg_catalog.arabic'::regconfig
        ELSE 'pg_catalog.english'::regconfig END;

CREATE FUNCTION public.guide_article_search(
    locale text, title text, summary text, tags text[], search_text text
) RETURNS tsvector LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
    RETURN setweight(to_tsvector(public.guide_search_config(locale), public.guide_normalize_search(title)), 'A')
        || setweight(to_tsvector(public.guide_search_config(locale), public.guide_normalize_search(summary)), 'B')
        || setweight(to_tsvector(public.guide_search_config(locale), public.guide_normalize_search(array_to_string(tags, ' '))), 'B')
        || setweight(to_tsvector(public.guide_search_config(locale), public.guide_normalize_search(search_text)), 'C');

CREATE TABLE public.guide_article (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    locale text NOT NULL CHECK (locale IN ('en', 'ar')),
    translation_key text CHECK (translation_key ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    latest_version integer NOT NULL CHECK (latest_version > 0),
    published_version integer CHECK (published_version > 0 AND published_version <= latest_version),
    UNIQUE (translation_key, locale),
    UNIQUE (id, locale)
);

CREATE TABLE public.guide_article_revision (
    article_id uuid NOT NULL,
    version integer NOT NULL CHECK (version > 0),
    locale text NOT NULL,
    section_id uuid NOT NULL REFERENCES public.guide_section (id),
    title text NOT NULL CHECK (btrim(title) <> ''),
    summary text NOT NULL CHECK (btrim(summary) <> ''),
    markdown text NOT NULL CHECK (btrim(markdown) <> ''),
    search_text text NOT NULL CHECK (btrim(search_text) <> ''),
    tags text[] NOT NULL DEFAULT '{}',
    verified_on date,
    academic_year text CHECK (academic_year ~ '^[0-9]{4}-[0-9]{4}$'),
    valid_from timestamptz,
    valid_until timestamptz,
    publication text NOT NULL CHECK (publication IN ('draft', 'published', 'unpublished')),
    source_count integer NOT NULL CHECK (source_count >= 0),
    record_hash text NOT NULL CHECK (record_hash ~ '^[0-9a-f]{64}$'),
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    search_vector tsvector GENERATED ALWAYS AS (
        public.guide_article_search(locale, title, summary, tags, search_text)
    ) STORED,
    PRIMARY KEY (article_id, version),
    FOREIGN KEY (article_id, locale) REFERENCES public.guide_article (id, locale),
    CHECK (publication <> 'published' OR (verified_on IS NOT NULL AND source_count > 0)),
    CHECK (valid_from IS NULL OR valid_until IS NULL OR valid_until > valid_from)
);

ALTER TABLE public.guide_article
    ADD FOREIGN KEY (id, latest_version) REFERENCES public.guide_article_revision (article_id, version)
        DEFERRABLE INITIALLY DEFERRED,
    ADD FOREIGN KEY (id, published_version) REFERENCES public.guide_article_revision (article_id, version)
        DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX guide_revision_browse_idx ON public.guide_article_revision (section_id, locale, title, article_id);
CREATE INDEX guide_revision_search_idx ON public.guide_article_revision USING gin (search_vector);
CREATE INDEX guide_revision_publication_idx ON public.guide_article_revision (article_id, version DESC)
    WHERE publication IN ('published', 'unpublished');

CREATE TABLE public.guide_article_source (
    article_id uuid NOT NULL,
    version integer NOT NULL,
    source_key text NOT NULL CHECK (source_key ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    url text NOT NULL CHECK (url ~ '^https://[^/?#@[:space:]]+([/?#][^[:space:]]*)?$'),
    label text NOT NULL CHECK (btrim(label) <> ''),
    locator text CHECK (btrim(locator) <> ''),
    PRIMARY KEY (article_id, version, source_key),
    FOREIGN KEY (article_id, version) REFERENCES public.guide_article_revision (article_id, version)
);

CREATE FUNCTION public.guide_reject_identity_or_revision_change() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Guide identities, revisions and sources are immutable'
        USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER guide_section_stable_identity BEFORE UPDATE OF id, slug ON public.guide_section FOR EACH ROW
    WHEN (ROW(OLD.id, OLD.slug) IS DISTINCT FROM ROW(NEW.id, NEW.slug))
    EXECUTE FUNCTION public.guide_reject_identity_or_revision_change();
CREATE TRIGGER guide_article_stable_identity BEFORE UPDATE OF id, slug, locale, translation_key ON public.guide_article FOR EACH ROW
    WHEN (ROW(OLD.id, OLD.slug, OLD.locale, OLD.translation_key)
        IS DISTINCT FROM ROW(NEW.id, NEW.slug, NEW.locale, NEW.translation_key))
    EXECUTE FUNCTION public.guide_reject_identity_or_revision_change();
CREATE TRIGGER guide_revision_immutable BEFORE UPDATE OR DELETE ON public.guide_article_revision FOR EACH ROW
    EXECUTE FUNCTION public.guide_reject_identity_or_revision_change();
CREATE TRIGGER guide_source_immutable BEFORE UPDATE OR DELETE ON public.guide_article_source FOR EACH ROW
    EXECUTE FUNCTION public.guide_reject_identity_or_revision_change();

CREATE FUNCTION public.guide_require_appended_revision() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    PERFORM 1 FROM public.guide_article WHERE id = NEW.article_id FOR UPDATE;
    IF EXISTS (SELECT FROM public.guide_article_revision
        WHERE article_id = NEW.article_id AND version >= NEW.version) THEN
        RAISE EXCEPTION 'Guide revisions must be appended in increasing version order'
            USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER guide_revision_appended BEFORE INSERT ON public.guide_article_revision FOR EACH ROW
    EXECUTE FUNCTION public.guide_require_appended_revision();

CREATE FUNCTION public.guide_check_revision_source_count() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF (SELECT source_count FROM public.guide_article_revision
            WHERE article_id = NEW.article_id AND version = NEW.version)
       IS DISTINCT FROM (SELECT count(*) FROM public.guide_article_source
            WHERE article_id = NEW.article_id AND version = NEW.version) THEN
        RAISE EXCEPTION 'Guide revision source count must match its immutable source set'
            USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER guide_revision_source_count AFTER INSERT ON public.guide_article_revision
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.guide_check_revision_source_count();
CREATE CONSTRAINT TRIGGER guide_source_revision_count AFTER INSERT ON public.guide_article_source
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.guide_check_revision_source_count();

CREATE FUNCTION public.guide_check_article_pointers() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    article uuid;
    expected_latest integer;
    expected_published integer;
BEGIN
    IF TG_TABLE_NAME = 'guide_article' THEN
        article := NEW.id;
    ELSE
        article := NEW.article_id;
    END IF;

    SELECT max(version) INTO expected_latest FROM public.guide_article_revision WHERE article_id = article;
    SELECT CASE WHEN publication = 'published' THEN version END INTO expected_published
        FROM public.guide_article_revision WHERE article_id = article AND publication IN ('published', 'unpublished')
        ORDER BY version DESC LIMIT 1;

    IF NOT EXISTS (SELECT FROM public.guide_article
        WHERE id = article AND latest_version = expected_latest AND published_version IS NOT DISTINCT FROM expected_published) THEN
        RAISE EXCEPTION 'Guide article pointers must match the latest version and publication directive'
            USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER guide_article_check_pointers AFTER INSERT OR UPDATE ON public.guide_article
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.guide_check_article_pointers();
CREATE CONSTRAINT TRIGGER guide_revision_check_pointers AFTER INSERT ON public.guide_article_revision
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.guide_check_article_pointers();

CREATE TABLE public.guide_bookmark (
    user_id uuid NOT NULL REFERENCES public.app_user (id) ON DELETE CASCADE,
    article_id uuid NOT NULL REFERENCES public.guide_article (id),
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, article_id)
);

CREATE INDEX guide_bookmark_page_idx ON public.guide_bookmark (user_id, created_at DESC, article_id);
CREATE INDEX guide_bookmark_article_idx ON public.guide_bookmark (article_id);

CREATE VIEW public.guide_published_article AS
    SELECT r.*, a.slug, a.translation_key
    FROM public.guide_article a
    JOIN public.guide_article_revision r ON (r.article_id, r.version) = (a.id, a.published_version)
    WHERE r.publication = 'published'
        AND (r.valid_from IS NULL OR r.valid_from <= CURRENT_TIMESTAMP)
        AND (r.valid_until IS NULL OR CURRENT_TIMESTAMP < r.valid_until);
