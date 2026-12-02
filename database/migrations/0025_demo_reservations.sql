CREATE SEQUENCE public.demo_queue_position_seq AS bigint;

CREATE TABLE public.demo_account (
  user_id uuid PRIMARY KEY REFERENCES public.app_user(id) ON DELETE CASCADE,
  encrypted_password bytea NOT NULL CHECK (octet_length(encrypted_password) > 28),
  queue_position bigint NOT NULL UNIQUE DEFAULT nextval('public.demo_queue_position_seq')
);

ALTER SEQUENCE public.demo_queue_position_seq OWNED BY public.demo_account.queue_position;

CREATE TABLE public.demo_reservation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.demo_account(user_id) ON DELETE CASCADE,
  visitor_hash bytea NOT NULL CHECK (octet_length(visitor_hash) = 32),
  reserved_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  released_at timestamptz,
  used_at timestamptz,
  CHECK (expires_at - reserved_at = interval '5 minutes'),
  CHECK (released_at IS NULL OR (released_at >= expires_at AND used_at IS NULL)),
  CHECK (used_at IS NULL OR (used_at >= reserved_at AND used_at < expires_at))
);

-- Unreleased rows represent both current reservations and permanently used accounts.
CREATE UNIQUE INDEX demo_reservation_account_current
  ON public.demo_reservation (user_id) WHERE released_at IS NULL;
CREATE UNIQUE INDEX demo_reservation_visitor_current
  ON public.demo_reservation (visitor_hash) WHERE released_at IS NULL;
CREATE INDEX demo_reservation_visitor_history
  ON public.demo_reservation (visitor_hash, reserved_at DESC, id DESC);
CREATE INDEX demo_reservation_account_history ON public.demo_reservation (user_id);
CREATE INDEX demo_reservation_expiry
  ON public.demo_reservation (expires_at) WHERE released_at IS NULL AND used_at IS NULL;
