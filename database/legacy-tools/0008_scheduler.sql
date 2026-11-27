CREATE TABLE public.scheduler_semester (
 id text PRIMARY KEY CHECK(length(id) BETWEEN 1 AND 64),label text NOT NULL CHECK(length(label) BETWEEN 1 AND 120),
 phase text NOT NULL CHECK(phase IN ('upcoming','current','past')),
 registration_opens_at timestamptz,registration_closes_at timestamptz,
 source text NOT NULL,version text NOT NULL,updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK((registration_opens_at IS NULL AND registration_closes_at IS NULL) OR registration_closes_at>registration_opens_at)
);
CREATE TABLE public.scheduler_offering_cache (
 semester_id text PRIMARY KEY REFERENCES public.scheduler_semester(id),data jsonb NOT NULL,
 source text NOT NULL,version text NOT NULL,synced_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE public.scheduler_member_cache (
 user_id uuid NOT NULL REFERENCES public.app_user(id),semester_id text NOT NULL REFERENCES public.scheduler_semester(id),data jsonb NOT NULL,
 source text NOT NULL,version text NOT NULL,synced_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(user_id,semester_id)
);
CREATE TABLE public.scheduler_draft (
 user_id uuid NOT NULL REFERENCES public.app_user(id),semester_id text NOT NULL REFERENCES public.scheduler_semester(id),
 reminder_event_id uuid REFERENCES public.calendar_event(id) ON DELETE SET NULL,
 option jsonb NOT NULL,credit_target numeric(5,2) NOT NULL CHECK(credit_target>0 AND credit_target<=36),
 offering_version text NOT NULL,member_version text NOT NULL,semester_version text NOT NULL,
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(user_id,semester_id)
);
