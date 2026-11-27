CREATE TABLE public.academic_department (
  id integer PRIMARY KEY CHECK (id>0), code varchar(20) NOT NULL,
  name varchar(150) NOT NULL, faculty varchar(20) NOT NULL, active boolean NOT NULL DEFAULT true
);
CREATE TABLE public.academic_course (
  code varchar(20) PRIMARY KEY, name varchar(200) NOT NULL, active boolean NOT NULL DEFAULT true
);
CREATE TABLE public.academic_course_department (
  course_code varchar(20) REFERENCES public.academic_course(code) ON DELETE CASCADE,
  department_id integer REFERENCES public.academic_department(id) ON DELETE CASCADE,
  PRIMARY KEY(course_code,department_id)
);

ALTER TABLE public.chat_conversation DROP CONSTRAINT chat_conversation_kind_check,
  DROP CONSTRAINT chat_conversation_check, DROP CONSTRAINT chat_conversation_send_policy_check,
  ADD COLUMN department_id integer REFERENCES public.academic_department(id),
  ADD COLUMN course_code varchar(20) REFERENCES public.academic_course(code),
  ADD CONSTRAINT chat_kind CHECK (
    (kind='direct' AND direct_low IS NOT NULL AND direct_high IS NOT NULL AND direct_low<direct_high
       AND department_id IS NULL AND course_code IS NULL)
    OR (kind IN ('group','channel','study') AND direct_low IS NULL AND direct_high IS NULL AND title<>''
       AND request_state='accepted' AND (department_id IS NOT NULL)=(kind='channel')
       AND (course_code IS NOT NULL)=(kind='study'))
  ),
  ADD CONSTRAINT chat_send_policy CHECK (send_policy IN ('members','admins') OR kind IN ('channel','study') AND send_policy='locked');
CREATE UNIQUE INDEX academic_official_department ON public.chat_conversation(department_id)
  WHERE kind='channel' AND closed_at IS NULL;
CREATE INDEX academic_discovery ON public.chat_conversation(kind,activity_at DESC,id DESC)
  WHERE kind IN ('channel','study') AND closed_at IS NULL;

ALTER TABLE public.chat_message ADD COLUMN section text NOT NULL DEFAULT 'discussion'
  CHECK (section IN ('discussion','announcement'));
CREATE INDEX academic_message_section ON public.chat_message(conversation_id,section,seq DESC);
ALTER TABLE public.chat_member ADD COLUMN announcement_read_seq bigint NOT NULL DEFAULT 0 CHECK (announcement_read_seq>=0);
ALTER TABLE public.chat_member ADD COLUMN removed_at timestamptz;

CREATE TABLE public.academic_item (
  id uuid PRIMARY KEY, conversation_id uuid NOT NULL REFERENCES public.chat_conversation(id) ON DELETE CASCADE,
  author_id uuid REFERENCES public.app_user(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('note','question','answer','session','resource')),
  title varchar(100) NOT NULL DEFAULT '', body text NOT NULL DEFAULT '' CHECK (char_length(body)<=12000),
  parent_id uuid, resolved_id uuid,
  starts_at timestamptz, location varchar(160),
  filename varchar(100), mime text, file_size integer, file_data bytea, file_key text, file_hash text,
  pinned boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(), edited_at timestamptz,
  deleted_at timestamptz,
  UNIQUE(conversation_id,id),
  FOREIGN KEY (conversation_id,parent_id) REFERENCES public.academic_item(conversation_id,id) ON DELETE CASCADE,
  FOREIGN KEY (conversation_id,resolved_id) REFERENCES public.academic_item(conversation_id,id),
  CHECK ((kind='answer')=(parent_id IS NOT NULL)),
  CHECK (resolved_id IS NULL OR kind='question'),
  CHECK ((kind='session')=(starts_at IS NOT NULL)),
  CHECK ((kind='resource')=(filename IS NOT NULL)),
  CHECK (file_size IS NULL OR file_size BETWEEN 1 AND 8000000),
  CHECK (num_nonnulls(file_data,file_key)<=1)
);
CREATE INDEX academic_item_browse ON public.academic_item(conversation_id,kind,pinned DESC,created_at DESC,id DESC)
  WHERE deleted_at IS NULL;
CREATE TABLE public.academic_reminder (
  item_id uuid REFERENCES public.academic_item(id) ON DELETE CASCADE,
  user_id uuid REFERENCES public.app_user(id) ON DELETE CASCADE,
  PRIMARY KEY(item_id,user_id)
);

ALTER TABLE public.community_notification DROP CONSTRAINT community_notification_kind_check,
  ADD CHECK (kind IN ('like','story_like','comment','reply','mention','follow','follow_request','follow_accepted','comment_like',
    'message_request','group_invite','group_membership','chat_mention','chat_reply','shared_post','story_reply','direct_message',
    'academic_announcement','academic_resource','academic_session','academic_reminder'));
ALTER TABLE public.community_report DROP CONSTRAINT community_report_target_kind_check,
  ADD CHECK (target_kind IN ('post','story','comment','profile','message','group','message_request','group_invitation',
    'channel','study','announcement','academic_resource','academic_item'));

CREATE OR REPLACE FUNCTION public.chat_notify(recipient uuid, actor uuid, thread uuid, event_kind text, event_key text)
RETURNS void LANGUAGE sql AS $$
  WITH added AS (
    INSERT INTO public.community_notification_event(recipient_id,actor_id,group_key)
    SELECT recipient,actor,event_key FROM public.chat_member m
    LEFT JOIN public.chat_preferences p ON p.user_id=recipient
    WHERE m.conversation_id=thread AND m.user_id=recipient AND (recipient<>actor OR event_kind='academic_reminder')
      AND NOT m.muted AND COALESCE(p.notifications,true) AND public.community_member_visible(recipient,actor)
    ON CONFLICT DO NOTHING RETURNING 1
  )
  INSERT INTO public.community_notification(recipient_id,actor_id,kind,conversation_id,group_key)
  SELECT recipient,actor,event_kind,thread,event_key FROM added
  ON CONFLICT (recipient_id,group_key) DO NOTHING
$$;
