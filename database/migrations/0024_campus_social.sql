CREATE TABLE public.campus_location_share (
  user_id uuid PRIMARY KEY REFERENCES public.app_user(id) ON DELETE CASCADE,
  lease_id uuid NOT NULL DEFAULT gen_random_uuid(),
  audience text NOT NULL CHECK (audience IN ('mutual','approved','selected')),
  recipients uuid[] NOT NULL DEFAULT '{}',
  expires_at timestamptz NOT NULL,
  place_id text,
  updated_at timestamptz,
  CHECK (cardinality(recipients) <= 30),
  CHECK ((audience='mutual') = (cardinality(recipients)=0)),
  CHECK ((place_id IS NULL) = (updated_at IS NULL))
);

CREATE INDEX campus_location_expiry ON public.campus_location_share(expires_at);

ALTER TABLE public.chat_message ADD COLUMN campus jsonb;
ALTER TABLE public.chat_message ADD CHECK (
  campus IS NULL OR (jsonb_typeof(campus)='object' AND reference_id IS NULL AND reference_kind IS NULL)
);

CREATE INDEX chat_campus_meetup_sender ON public.chat_message(sender_id,created_at DESC)
  WHERE campus->>'kind'='meetup';
