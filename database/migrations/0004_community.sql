CREATE TABLE public.community_preferences (
  user_id uuid PRIMARY KEY REFERENCES public.app_user(id) ON DELETE CASCADE,
  private_account boolean NOT NULL DEFAULT false,
  story_audience text NOT NULL DEFAULT 'followers' CHECK (story_audience IN ('members','followers')),
  story_likes boolean NOT NULL DEFAULT true,
  post_comments boolean NOT NULL DEFAULT true,
  notify_interactions boolean NOT NULL DEFAULT true,
  notify_relationships boolean NOT NULL DEFAULT true
);

CREATE TABLE public.community_follow_request (
  requester_id uuid REFERENCES public.app_user(id) ON DELETE CASCADE,
  target_id uuid REFERENCES public.app_user(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (requester_id,target_id), CHECK (requester_id <> target_id)
);
CREATE INDEX community_requests_inbox ON public.community_follow_request(target_id,created_at DESC,requester_id);

CREATE TABLE public.community_block (
  owner_id uuid REFERENCES public.app_user(id) ON DELETE CASCADE,
  target_id uuid REFERENCES public.app_user(id) ON DELETE CASCADE,
  PRIMARY KEY (owner_id,target_id), CHECK (owner_id <> target_id)
);
CREATE TABLE public.community_mute (
  owner_id uuid REFERENCES public.app_user(id) ON DELETE CASCADE,
  target_id uuid REFERENCES public.app_user(id) ON DELETE CASCADE,
  posts boolean NOT NULL DEFAULT false,
  stories boolean NOT NULL DEFAULT false,
  PRIMARY KEY (owner_id,target_id), CHECK (owner_id <> target_id)
);

CREATE FUNCTION public.community_member_visible(viewer uuid, author uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS(SELECT 1 FROM public.app_user u WHERE u.id=author AND u.status='active' AND u.email_verified_at IS NOT NULL)
    AND NOT EXISTS(SELECT 1 FROM public.community_block b WHERE (b.owner_id,b.target_id) IN ((viewer,author),(author,viewer)));
$$;

CREATE TABLE public.community_entry (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  author_id uuid NOT NULL REFERENCES public.app_user(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('post','story')),
  caption text NOT NULL DEFAULT '' CHECK (char_length(caption)<=2200),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  archived_at timestamptz,
  deleted_at timestamptz,
  moderated_at timestamptz,
  CHECK ((kind='story') = (expires_at IS NOT NULL)),
  CHECK (kind='post' OR archived_at IS NULL)
);
CREATE INDEX community_feed_recent ON public.community_entry(kind,created_at DESC,id DESC) WHERE deleted_at IS NULL AND archived_at IS NULL AND moderated_at IS NULL;
CREATE INDEX community_author_recent ON public.community_entry(author_id,kind,created_at DESC,id DESC) WHERE deleted_at IS NULL;
CREATE INDEX community_story_expiry ON public.community_entry(expires_at) WHERE kind='story' AND deleted_at IS NULL;

CREATE FUNCTION public.community_entry_visible(viewer uuid, entry public.community_entry, include_archive boolean DEFAULT false)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT entry.deleted_at IS NULL AND entry.moderated_at IS NULL
    AND (entry.expires_at IS NULL OR entry.expires_at > statement_timestamp())
    AND (entry.archived_at IS NULL OR (include_archive AND viewer=entry.author_id))
    AND public.community_member_visible(viewer,entry.author_id)
    AND (viewer=entry.author_id OR EXISTS(SELECT 1 FROM public.user_follow f WHERE f.follower_id=viewer AND f.following_id=entry.author_id)
      OR NOT EXISTS(SELECT 1 FROM public.community_preferences p WHERE p.user_id=entry.author_id AND (p.private_account OR (entry.kind='story' AND p.story_audience='followers')))
      AND entry.kind='post'
      OR (entry.kind='story' AND EXISTS(SELECT 1 FROM public.community_preferences p WHERE p.user_id=entry.author_id AND NOT p.private_account AND p.story_audience='members')));
$$;

CREATE TABLE public.community_media (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid REFERENCES public.app_user(id) ON DELETE SET NULL,
  entry_id uuid REFERENCES public.community_entry(id) ON DELETE SET NULL,
  position smallint CHECK (position BETWEEN 0 AND 5),
  provider text NOT NULL CHECK (provider IN ('postgres','r2')),
  ready boolean NOT NULL DEFAULT false,
  original bytea,
  thumbnail bytea,
  width int NOT NULL CHECK (width BETWEEN 1 AND 1600),
  height int NOT NULL CHECK (height BETWEEN 1 AND 1600),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((entry_id IS NULL) OR (ready AND position IS NOT NULL)),
  CHECK (provider='postgres' OR (original IS NULL AND thumbnail IS NULL)),
  CHECK (NOT ready OR provider='r2' OR (original IS NOT NULL AND thumbnail IS NOT NULL)),
  UNIQUE (entry_id,position) DEFERRABLE INITIALLY IMMEDIATE
);
CREATE INDEX community_media_cleanup ON public.community_media(created_at,id) WHERE entry_id IS NULL;
CREATE INDEX community_media_owner ON public.community_media(owner_id,created_at DESC) WHERE entry_id IS NULL;

CREATE TABLE public.community_reaction (
  entry_id uuid REFERENCES public.community_entry(id) ON DELETE CASCADE,
  user_id uuid REFERENCES public.app_user(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(entry_id,user_id)
);
CREATE INDEX community_reaction_member ON public.community_reaction(user_id,created_at DESC);

CREATE TABLE public.community_saved (
  user_id uuid REFERENCES public.app_user(id) ON DELETE CASCADE,
  entry_id uuid REFERENCES public.community_entry(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(user_id,entry_id)
);
CREATE INDEX community_saved_recent ON public.community_saved(user_id,created_at DESC,entry_id DESC);

CREATE TABLE public.community_impression (
  user_id uuid REFERENCES public.app_user(id) ON DELETE CASCADE,
  entry_id uuid REFERENCES public.community_entry(id) ON DELETE CASCADE,
  seen_at timestamptz,
  hidden boolean NOT NULL DEFAULT false,
  PRIMARY KEY(user_id,entry_id)
);
CREATE INDEX community_entry_viewers ON public.community_impression(entry_id,seen_at DESC,user_id) WHERE seen_at IS NOT NULL;

CREATE TABLE public.community_comment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_id uuid NOT NULL REFERENCES public.community_entry(id) ON DELETE CASCADE,
  author_id uuid NOT NULL REFERENCES public.app_user(id) ON DELETE CASCADE,
  parent_id uuid,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  UNIQUE(entry_id,id),
  FOREIGN KEY (entry_id,parent_id) REFERENCES public.community_comment(entry_id,id) ON DELETE CASCADE
);
CREATE INDEX community_comment_thread ON public.community_comment(entry_id,parent_id,created_at DESC,id DESC) WHERE deleted_at IS NULL;
CREATE TABLE public.community_comment_like (
  comment_id uuid REFERENCES public.community_comment(id) ON DELETE CASCADE,
  user_id uuid REFERENCES public.app_user(id) ON DELETE CASCADE,
  PRIMARY KEY(comment_id,user_id)
);

CREATE TABLE public.community_report (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id uuid REFERENCES public.app_user(id) ON DELETE SET NULL,
  target_kind text NOT NULL CHECK (target_kind IN ('post','story','comment','profile')),
  target_id uuid NOT NULL,
  category text NOT NULL CHECK (category IN ('harassment','spam','unsafe','privacy','other')),
  explanation text NOT NULL CHECK (char_length(explanation)<=500),
  evidence jsonb NOT NULL CHECK (octet_length(evidence::text)<=20000),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','reviewing','resolved','dismissed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(reporter_id,target_kind,target_id)
);
CREATE INDEX community_report_review ON public.community_report(state,created_at);

CREATE TABLE public.community_notification (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id uuid NOT NULL REFERENCES public.app_user(id) ON DELETE CASCADE,
  actor_id uuid NOT NULL REFERENCES public.app_user(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('like','story_like','comment','reply','mention','follow','follow_request','follow_accepted','comment_like')),
  entry_id uuid REFERENCES public.community_entry(id) ON DELETE CASCADE,
  group_key text NOT NULL,
  events int NOT NULL DEFAULT 1 CHECK (events > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz,
  UNIQUE(recipient_id,group_key)
);
CREATE INDEX community_notification_inbox ON public.community_notification(recipient_id,updated_at DESC,id DESC);
CREATE INDEX community_notification_unread ON public.community_notification(recipient_id) WHERE read_at IS NULL;

CREATE FUNCTION public.community_notify(recipient uuid, actor uuid, event_kind text, entry uuid, event_key text)
RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.community_notification(recipient_id,actor_id,kind,entry_id,group_key)
  SELECT recipient,actor,event_kind,entry,event_key
  WHERE recipient<>actor AND public.community_member_visible(recipient,actor)
    AND COALESCE((SELECT CASE WHEN event_kind IN ('follow','follow_request','follow_accepted')
      THEN p.notify_relationships ELSE p.notify_interactions END FROM public.community_preferences p WHERE p.user_id=recipient),true)
  ON CONFLICT(recipient_id,group_key) DO UPDATE SET actor_id=excluded.actor_id,
    updated_at=clock_timestamp(), events=CASE WHEN community_notification.read_at IS NULL THEN community_notification.events+1 ELSE 1 END,read_at=NULL;
$$;

CREATE FUNCTION public.community_signal_inbox() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('community_inbox', COALESCE(NEW.recipient_id, OLD.recipient_id)::text);
  RETURN NULL;
END;
$$;
CREATE TRIGGER community_notification_changed AFTER INSERT OR UPDATE OR DELETE ON public.community_notification
FOR EACH ROW EXECUTE FUNCTION public.community_signal_inbox();
