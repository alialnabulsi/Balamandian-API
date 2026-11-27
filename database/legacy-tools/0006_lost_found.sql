CREATE TABLE public.lost_found_report (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id uuid NOT NULL REFERENCES public.app_user(id),
 submission_key text NOT NULL CHECK(submission_key ~ '^[a-f0-9]{32}$'),
 payload_hash text NOT NULL,
 type text NOT NULL CHECK(type IN ('lost','found')),
 title text NOT NULL CHECK(length(btrim(title)) BETWEEN 1 AND 160),
 description text CHECK(length(description)<=4000),
 status text NOT NULL DEFAULT 'submitted' CHECK(status IN ('submitted','under_review','resolved','withdrawn')),
 created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(user_id,submission_key), UNIQUE(user_id,id)
);
CREATE INDEX lost_found_owner_order ON public.lost_found_report(user_id,created_at DESC,id DESC);
CREATE INDEX lost_found_active_queue ON public.lost_found_report(created_at,id) WHERE status IN ('submitted','under_review');
CREATE TABLE public.lost_found_upload (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES public.app_user(id),
 report_id uuid, upload_key text NOT NULL, content_hash text NOT NULL,
 filename text NOT NULL, media_type text NOT NULL, bytes bytea NOT NULL CHECK(octet_length(bytes) BETWEEN 1 AND 5242880),
 created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(user_id,upload_key), FOREIGN KEY(user_id,report_id) REFERENCES public.lost_found_report(user_id,id)
);
CREATE INDEX lost_found_upload_owner ON public.lost_found_upload(user_id,report_id,created_at);
CREATE TABLE public.lost_found_event (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), report_id uuid NOT NULL REFERENCES public.lost_found_report(id),
 kind text NOT NULL CHECK(kind IN ('submitted','under_review','resolved','withdrawn')),
 actor_id uuid NOT NULL REFERENCES public.app_user(id),
 delivery_state text NOT NULL DEFAULT 'pending' CHECK(delivery_state IN ('pending','delivered')),
 created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP, delivered_at timestamptz,
 UNIQUE(report_id,kind)
);
CREATE INDEX lost_found_pending_events ON public.lost_found_event(created_at,id) WHERE delivery_state='pending';
