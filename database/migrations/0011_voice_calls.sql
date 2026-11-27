ALTER TABLE public.chat_preferences ADD COLUMN calling text NOT NULL DEFAULT 'everyone'
  CHECK (calling IN ('everyone','directs','nobody'));

CREATE TABLE public.voice_call (
  id uuid PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES public.chat_conversation(id) ON DELETE CASCADE,
  caller_id uuid REFERENCES public.app_user(id) ON DELETE SET NULL,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  connected_at timestamptz,
  ended_at timestamptz,
  end_reason text CHECK (end_reason IN ('ended','canceled','declined','busy','missed','failed')),
  CHECK ((ended_at IS NULL)=(end_reason IS NULL))
);
CREATE UNIQUE INDEX voice_open_thread ON public.voice_call(conversation_id) WHERE ended_at IS NULL;
CREATE INDEX voice_history ON public.voice_call(conversation_id,created_at DESC,id DESC);

CREATE TABLE public.voice_participant (
  call_id uuid REFERENCES public.voice_call(id) ON DELETE CASCADE,
  user_id uuid REFERENCES public.app_user(id) ON DELETE CASCADE,
  session_id uuid REFERENCES public.app_session(id) ON DELETE SET NULL,
  invited_by uuid REFERENCES public.app_user(id) ON DELETE SET NULL,
  state text NOT NULL CHECK (state IN ('invited','joined','left','declined','busy','missed','revoked')),
  epoch uuid NOT NULL DEFAULT gen_random_uuid(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_at timestamptz,
  media_at timestamptz,
  PRIMARY KEY(call_id,user_id)
);
CREATE UNIQUE INDEX voice_one_join_per_account ON public.voice_participant(user_id) WHERE state='joined';
CREATE INDEX voice_account_activity ON public.voice_participant(user_id,updated_at DESC,call_id);

CREATE TABLE public.voice_signal (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  call_id uuid NOT NULL REFERENCES public.voice_call(id) ON DELETE CASCADE,
  sender uuid NOT NULL,
  recipient uuid NOT NULL,
  from_epoch uuid NOT NULL,
  to_epoch uuid NOT NULL,
  operation uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('offer','answer','candidate')),
  payload jsonb NOT NULL CHECK (octet_length(payload::text) <= 14000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (call_id,sender) REFERENCES public.voice_participant(call_id,user_id) ON DELETE CASCADE,
  FOREIGN KEY (call_id,recipient) REFERENCES public.voice_participant(call_id,user_id) ON DELETE CASCADE,
  UNIQUE(call_id,sender,operation),
  CHECK (sender<>recipient)
);
CREATE INDEX voice_signal_recipient ON public.voice_signal(call_id,recipient,seq);
CREATE INDEX voice_signal_expiry ON public.voice_signal(created_at);

CREATE FUNCTION public.voice_member_eligible(viewer uuid, thread public.chat_conversation)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT thread.kind IN ('direct','group','study') AND thread.request_state='accepted'
    AND public.chat_thread_visible(viewer,thread)
    AND EXISTS (SELECT 1 FROM public.app_user u WHERE u.id=viewer AND u.status='active' AND u.email_verified_at IS NOT NULL)
$$;

ALTER TABLE public.community_notification DROP CONSTRAINT community_notification_kind_check,
  ADD CHECK (kind IN ('like','story_like','comment','reply','mention','follow','follow_request','follow_accepted','comment_like',
    'message_request','group_invite','group_membership','chat_mention','chat_reply','shared_post','story_reply','direct_message',
    'academic_announcement','academic_resource','academic_session','academic_reminder','missed_call'));
