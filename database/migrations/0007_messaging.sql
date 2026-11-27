CREATE TABLE public.chat_preferences (
  user_id uuid PRIMARY KEY REFERENCES public.app_user(id) ON DELETE CASCADE,
  messages text NOT NULL DEFAULT 'everyone' CHECK (messages IN ('everyone','followers','following','mutual','nobody')),
  invitations text NOT NULL DEFAULT 'everyone' CHECK (invitations IN ('everyone','followers','following','mutual','nobody')),
  presence boolean NOT NULL DEFAULT true,
  receipts boolean NOT NULL DEFAULT true,
  notifications boolean NOT NULL DEFAULT true
);

CREATE TABLE public.chat_conversation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('direct','group')),
  direct_low uuid REFERENCES public.app_user(id) ON DELETE CASCADE,
  direct_high uuid REFERENCES public.app_user(id) ON DELETE CASCADE,
  initiator_id uuid REFERENCES public.app_user(id) ON DELETE SET NULL,
  request_state text NOT NULL DEFAULT 'accepted' CHECK (request_state IN ('accepted','pending','declined')),
  title text NOT NULL DEFAULT '' CHECK (char_length(title)<=80),
  description text NOT NULL DEFAULT '' CHECK (char_length(description)<=420),
  send_policy text NOT NULL DEFAULT 'members' CHECK (send_policy IN ('members','admins')),
  invite_policy text NOT NULL DEFAULT 'admins' CHECK (invite_policy IN ('members','admins')),
  edit_policy text NOT NULL DEFAULT 'admins' CHECK (edit_policy IN ('members','admins')),
  pin_policy text NOT NULL DEFAULT 'admins' CHECK (pin_policy IN ('members','admins')),
  last_seq bigint NOT NULL DEFAULT 0 CHECK (last_seq>=0),
  version bigint NOT NULL DEFAULT 0,
  activity_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  closed_at timestamptz,
  UNIQUE(direct_low,direct_high),
  CHECK (
    (kind='direct' AND direct_low IS NOT NULL AND direct_high IS NOT NULL AND direct_low<direct_high)
    OR (kind='group' AND direct_low IS NULL AND direct_high IS NULL AND title<>'' AND request_state='accepted')
  )
);

CREATE TABLE public.chat_member (
  conversation_id uuid REFERENCES public.chat_conversation(id) ON DELETE CASCADE,
  user_id uuid REFERENCES public.app_user(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'member' CHECK (role IN ('owner','admin','member')),
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active','invited','left')),
  invited_by uuid REFERENCES public.app_user(id) ON DELETE SET NULL,
  first_seq bigint NOT NULL DEFAULT 1 CHECK (first_seq>0),
  delivered_seq bigint NOT NULL DEFAULT 0 CHECK (delivered_seq>=0),
  read_seq bigint NOT NULL DEFAULT 0 CHECK (read_seq>=0 AND read_seq<=delivered_seq),
  pinned boolean NOT NULL DEFAULT false,
  archived boolean NOT NULL DEFAULT false,
  muted boolean NOT NULL DEFAULT false,
  marked_unread boolean NOT NULL DEFAULT false,
  PRIMARY KEY(conversation_id,user_id)
);
CREATE UNIQUE INDEX chat_group_owner ON public.chat_member(conversation_id) WHERE role='owner' AND state='active';
CREATE INDEX chat_inbox_member ON public.chat_member(user_id,conversation_id) WHERE state IN ('active','invited');

CREATE TABLE public.chat_message (
  id uuid PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES public.chat_conversation(id) ON DELETE CASCADE,
  seq bigint NOT NULL CHECK (seq>0),
  sender_id uuid REFERENCES public.app_user(id) ON DELETE SET NULL,
  body text NOT NULL DEFAULT '' CHECK (char_length(body)<=4000),
  reply_id uuid,
  reference_id uuid REFERENCES public.community_entry(id) ON DELETE SET NULL,
  reference_kind text CHECK (reference_kind IN ('post','story')),
  forwarded boolean NOT NULL DEFAULT false,
  system_event text,
  payload_hash text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  edited_at timestamptz,
  deleted_at timestamptz,
  pinned boolean NOT NULL DEFAULT false,
  UNIQUE(conversation_id,seq),
  UNIQUE (conversation_id,id),
  FOREIGN KEY (conversation_id,reply_id) REFERENCES public.chat_message(conversation_id,id) DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX chat_message_words ON public.chat_message USING gin(to_tsvector('simple',body))
WHERE deleted_at IS NULL AND system_event IS NULL;

CREATE TABLE public.chat_message_hidden (
  message_id uuid REFERENCES public.chat_message(id) ON DELETE CASCADE,
  user_id uuid REFERENCES public.app_user(id) ON DELETE CASCADE,
  PRIMARY KEY(message_id,user_id)
);
CREATE TABLE public.chat_reaction (
  message_id uuid REFERENCES public.chat_message(id) ON DELETE CASCADE,
  user_id uuid REFERENCES public.app_user(id) ON DELETE CASCADE,
  emoji text NOT NULL CHECK (emoji IN ('❤️','👍','😂','🎉','😮','🙏')),
  PRIMARY KEY(message_id,user_id)
);

CREATE FUNCTION public.chat_thread_visible(viewer uuid, thread public.chat_conversation)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT thread.closed_at IS NULL AND thread.request_state<>'declined'
  AND EXISTS (SELECT 1 FROM public.chat_member m WHERE m.conversation_id=thread.id AND m.user_id=viewer AND m.state='active')
  AND CASE WHEN thread.kind='direct' THEN
    public.community_member_visible(viewer,CASE WHEN viewer=thread.direct_low THEN thread.direct_high ELSE thread.direct_low END)
  ELSE true END
$$;

CREATE FUNCTION public.chat_message_visible(viewer uuid, message public.chat_message)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.chat_conversation c JOIN public.chat_member m ON m.conversation_id=c.id
    WHERE c.id=message.conversation_id AND m.user_id=viewer AND message.seq>=m.first_seq
      AND public.chat_thread_visible(viewer,c)
  ) AND NOT EXISTS (
    SELECT 1 FROM public.chat_message_hidden h WHERE h.message_id=message.id AND h.user_id=viewer
  ) AND (message.sender_id IS NULL OR public.community_member_visible(viewer,message.sender_id))
$$;

ALTER TABLE public.community_media
  ADD COLUMN chat_message_id uuid REFERENCES public.chat_message(id) ON DELETE SET NULL,
  ADD COLUMN chat_group_id uuid REFERENCES public.chat_conversation(id) ON DELETE SET NULL,
  ADD CONSTRAINT community_media_one_attachment CHECK (num_nonnulls(entry_id,chat_message_id,chat_group_id)<=1),
  ADD CONSTRAINT community_media_chat_ready CHECK
    ((chat_message_id IS NULL AND chat_group_id IS NULL) OR (ready AND position IS NOT NULL));
CREATE UNIQUE INDEX chat_message_media_position ON public.community_media(chat_message_id,position) WHERE chat_message_id IS NOT NULL;
CREATE UNIQUE INDEX chat_group_image ON public.community_media(chat_group_id) WHERE chat_group_id IS NOT NULL;
CREATE INDEX chat_media_reservations ON public.community_media(owner_id,created_at)
WHERE entry_id IS NULL AND chat_message_id IS NULL AND chat_group_id IS NULL;

ALTER TABLE public.community_report DROP CONSTRAINT community_report_target_kind_check;
ALTER TABLE public.community_report ADD CHECK (target_kind IN ('post','story','comment','profile','message','group','message_request','group_invitation'));
ALTER TABLE public.community_notification DROP CONSTRAINT community_notification_kind_check;
ALTER TABLE public.community_notification
  ADD COLUMN conversation_id uuid REFERENCES public.chat_conversation(id) ON DELETE CASCADE,
  ADD CHECK (kind IN ('like','story_like','comment','reply','mention','follow','follow_request','follow_accepted','comment_like',
    'message_request','group_invite','group_membership','chat_mention','chat_reply','shared_post','story_reply','direct_message'));

CREATE FUNCTION public.chat_notify(recipient uuid, actor uuid, thread uuid, event_kind text, event_key text)
RETURNS void LANGUAGE sql AS $$
  WITH added AS (
    INSERT INTO public.community_notification_event(recipient_id,actor_id,group_key)
    SELECT recipient,actor,event_key FROM public.chat_member m
    LEFT JOIN public.chat_preferences p ON p.user_id=recipient
    WHERE m.conversation_id=thread AND m.user_id=recipient AND recipient<>actor AND NOT m.muted
      AND COALESCE(p.notifications,true) AND public.community_member_visible(recipient,actor)
    ON CONFLICT DO NOTHING RETURNING 1
  )
  INSERT INTO public.community_notification(recipient_id,actor_id,kind,conversation_id,group_key)
  SELECT recipient,actor,event_kind,thread,event_key FROM added
  ON CONFLICT (recipient_id,group_key) DO NOTHING
$$;
