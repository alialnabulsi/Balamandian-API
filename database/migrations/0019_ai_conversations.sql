CREATE TABLE public.ai_conversation (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES public.app_user (id) ON DELETE CASCADE,
    title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 160),
    next_turn_no integer NOT NULL DEFAULT 1 CHECK (next_turn_no > 0),
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP CHECK (updated_at >= created_at)
);

CREATE INDEX ai_conversation_owner_page_idx ON public.ai_conversation (user_id, updated_at DESC, id);

CREATE FUNCTION public.ai_reject_conversation_transfer() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'AI conversation owner is immutable' USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER ai_conversation_owner_immutable BEFORE UPDATE OF user_id ON public.ai_conversation FOR EACH ROW
    WHEN (OLD.user_id IS DISTINCT FROM NEW.user_id) EXECUTE FUNCTION public.ai_reject_conversation_transfer();

CREATE TABLE public.ai_message (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id uuid NOT NULL REFERENCES public.ai_conversation (id) ON DELETE CASCADE,
    role text NOT NULL CHECK (role IN ('user', 'assistant')),
    turn_no integer NOT NULL CHECK (turn_no > 0),
    attempt_no integer NOT NULL CHECK (attempt_no >= 0),
    reply_attempt_no integer GENERATED ALWAYS AS (CASE WHEN role = 'assistant' THEN 0 END) STORED,
    body text CHECK (btrim(body) <> ''),
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK ((role = 'user' AND attempt_no = 0 AND body IS NOT NULL)
        OR (role = 'assistant' AND attempt_no > 0)),
    UNIQUE (conversation_id, turn_no, attempt_no),
    UNIQUE (conversation_id, id, role),
    FOREIGN KEY (conversation_id, turn_no, reply_attempt_no)
        REFERENCES public.ai_message (conversation_id, turn_no, attempt_no) ON DELETE CASCADE
);

CREATE TABLE public.ai_generation (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id uuid NOT NULL,
    assistant_message_id uuid NOT NULL UNIQUE,
    assistant_role text GENERATED ALWAYS AS ('assistant'::text) STORED,
    origin_session_id uuid REFERENCES public.app_session (id) ON DELETE SET NULL,
    request_key uuid NOT NULL,
    request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
    context_article_id uuid REFERENCES public.guide_article (id),
    status text NOT NULL DEFAULT 'streaming' CHECK (status IN ('streaming', 'completed', 'cancelled', 'failed')),
    model text NOT NULL CHECK (btrim(model) <> ''),
    prompt_version text NOT NULL CHECK (btrim(prompt_version) <> ''),
    provider_request_id text CHECK (btrim(provider_request_id) <> ''),
    failure_code text CHECK (failure_code ~ '^[A-Z][A-Z0-9_]*$'),
    input_tokens integer CHECK (input_tokens >= 0),
    output_tokens integer CHECK (output_tokens >= 0),
    cached_input_tokens integer CHECK (cached_input_tokens IS NULL
        OR (input_tokens IS NOT NULL AND cached_input_tokens BETWEEN 0 AND input_tokens)),
    query_embedding_tokens integer CHECK (query_embedding_tokens >= 0),
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    deadline_at timestamptz NOT NULL CHECK (deadline_at > created_at),
    finished_at timestamptz CHECK (finished_at >= created_at),
    CHECK ((status = 'streaming') = (finished_at IS NULL)),
    CHECK ((status = 'failed') = (failure_code IS NOT NULL)),
    UNIQUE (conversation_id, request_key),
    FOREIGN KEY (conversation_id, assistant_message_id, assistant_role)
        REFERENCES public.ai_message (conversation_id, id, role) ON DELETE CASCADE
);

CREATE UNIQUE INDEX ai_generation_one_active_idx ON public.ai_generation (conversation_id) WHERE status = 'streaming';
CREATE INDEX ai_generation_recovery_idx ON public.ai_generation (deadline_at, id) WHERE status = 'streaming';
CREATE INDEX ai_generation_origin_session_idx ON public.ai_generation (origin_session_id) WHERE origin_session_id IS NOT NULL;
CREATE INDEX ai_generation_context_article_idx ON public.ai_generation (context_article_id) WHERE context_article_id IS NOT NULL;

CREATE FUNCTION public.ai_check_generation_transition() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.status <> 'streaming' OR NEW.origin_session_id IS NULL OR NOT EXISTS (
            SELECT FROM public.app_session s JOIN public.ai_conversation c ON c.user_id = s.user_id
            JOIN public.app_user u ON u.id = s.user_id
            WHERE s.id = NEW.origin_session_id AND c.id = NEW.conversation_id
                AND s.revoked_at IS NULL AND s.expires_at > CURRENT_TIMESTAMP AND u.status = 'active'
        ) THEN
            RAISE EXCEPTION 'A new generation requires its conversation owner session and streaming state'
                USING ERRCODE = '23514';
        END IF;
    ELSE
        IF ROW(NEW.id, NEW.conversation_id, NEW.assistant_message_id, NEW.request_key, NEW.request_hash,
               NEW.context_article_id, NEW.model, NEW.prompt_version, NEW.created_at, NEW.deadline_at)
           IS DISTINCT FROM ROW(OLD.id, OLD.conversation_id, OLD.assistant_message_id, OLD.request_key, OLD.request_hash,
               OLD.context_article_id, OLD.model, OLD.prompt_version, OLD.created_at, OLD.deadline_at)
           OR (NEW.origin_session_id IS NOT NULL AND NEW.origin_session_id IS DISTINCT FROM OLD.origin_session_id)
           OR (OLD.status <> 'streaming' AND ROW(NEW.status, NEW.finished_at, NEW.failure_code)
               IS DISTINCT FROM ROW(OLD.status, OLD.finished_at, OLD.failure_code)) THEN
            RAISE EXCEPTION 'Generation identity and terminal outcome are immutable'
                USING ERRCODE = '23514';
        END IF;
        IF NEW.status = 'completed' AND OLD.status = 'streaming' AND NOT EXISTS (
            SELECT FROM public.ai_message WHERE id = NEW.assistant_message_id AND body IS NOT NULL
        ) THEN
            RAISE EXCEPTION 'A completed generation requires canonical answer text' USING ERRCODE = '23514';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER ai_generation_transition BEFORE INSERT OR UPDATE ON public.ai_generation FOR EACH ROW
    EXECUTE FUNCTION public.ai_check_generation_transition();

CREATE TABLE public.ai_citation (
    assistant_message_id uuid NOT NULL REFERENCES public.ai_generation (assistant_message_id) ON DELETE CASCADE,
    ordinal integer NOT NULL CHECK (ordinal > 0),
    article_id uuid NOT NULL,
    article_version integer NOT NULL,
    source_key text NOT NULL,
    heading text CHECK (btrim(heading) <> ''),
    excerpt text CHECK (char_length(btrim(excerpt)) BETWEEN 1 AND 1200),
    PRIMARY KEY (assistant_message_id, ordinal),
    FOREIGN KEY (article_id, article_version, source_key)
        REFERENCES public.guide_article_source (article_id, version, source_key)
);

CREATE INDEX ai_citation_source_idx ON public.ai_citation (article_id, article_version, source_key);

CREATE TABLE public.ai_feedback (
    assistant_message_id uuid PRIMARY KEY REFERENCES public.ai_generation (assistant_message_id) ON DELETE CASCADE,
    vote smallint NOT NULL CHECK (vote IN (-1, 1)),
    comment text CHECK (char_length(btrim(comment)) BETWEEN 1 AND 500),
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP CHECK (updated_at >= created_at)
);

CREATE FUNCTION public.ai_require_completed_generation() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (SELECT FROM public.ai_generation
        WHERE assistant_message_id = NEW.assistant_message_id AND status = 'completed') THEN
        RAISE EXCEPTION 'Citations and feedback require a completed generation' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER ai_citation_completed BEFORE INSERT OR UPDATE ON public.ai_citation FOR EACH ROW
    EXECUTE FUNCTION public.ai_require_completed_generation();
CREATE TRIGGER ai_feedback_completed BEFORE INSERT OR UPDATE ON public.ai_feedback FOR EACH ROW
    EXECUTE FUNCTION public.ai_require_completed_generation();

-- Quotas outlive conversation deletion; account deletion clears them.
CREATE TABLE public.ai_usage_window (
    user_id uuid NOT NULL REFERENCES public.app_user (id) ON DELETE CASCADE,
    window_kind text NOT NULL CHECK (window_kind IN ('minute', 'day')),
    window_start timestamptz NOT NULL,
    requests integer NOT NULL DEFAULT 0 CHECK (requests >= 0),
    reserved_tokens bigint NOT NULL DEFAULT 0 CHECK (reserved_tokens >= 0),
    consumed_tokens bigint NOT NULL DEFAULT 0 CHECK (consumed_tokens >= 0),
    PRIMARY KEY (user_id, window_kind, window_start)
);

CREATE INDEX ai_usage_window_cleanup_idx ON public.ai_usage_window (window_kind, window_start);
