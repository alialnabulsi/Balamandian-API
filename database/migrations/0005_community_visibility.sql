-- A durable revision lets foreground clients discard previously loaded content
-- after remote changes. The broadcast is only a wake-up hint.
CREATE TABLE public.community_visibility_revision (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0)
);
INSERT INTO public.community_visibility_revision DEFAULT VALUES;

CREATE FUNCTION public.community_visibility_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE public.community_visibility_revision SET revision=revision+1 WHERE singleton;
  PERFORM pg_notify('community_inbox', '*');
  RETURN NULL;
END;
$$;

CREATE TRIGGER community_privacy_changed AFTER UPDATE OF private_account,story_audience,story_likes,post_comments ON public.community_preferences
FOR EACH ROW WHEN ((OLD.private_account,OLD.story_audience,OLD.story_likes,OLD.post_comments)
  IS DISTINCT FROM (NEW.private_account,NEW.story_audience,NEW.story_likes,NEW.post_comments))
EXECUTE FUNCTION public.community_visibility_changed();

CREATE TRIGGER community_block_changed AFTER INSERT OR DELETE ON public.community_block
FOR EACH ROW EXECUTE FUNCTION public.community_visibility_changed();

CREATE TRIGGER community_follow_removed AFTER DELETE ON public.user_follow
FOR EACH ROW EXECUTE FUNCTION public.community_visibility_changed();

CREATE TRIGGER community_entry_access_changed AFTER UPDATE OF deleted_at,archived_at,moderated_at ON public.community_entry
FOR EACH ROW WHEN ((OLD.deleted_at,OLD.archived_at,OLD.moderated_at) IS DISTINCT FROM (NEW.deleted_at,NEW.archived_at,NEW.moderated_at))
EXECUTE FUNCTION public.community_visibility_changed();

CREATE TRIGGER community_member_disabled AFTER UPDATE OF status,email_verified_at ON public.app_user
FOR EACH ROW WHEN ((OLD.status,OLD.email_verified_at) IS DISTINCT FROM (NEW.status,NEW.email_verified_at))
EXECUTE FUNCTION public.community_visibility_changed();

CREATE INDEX community_report_target ON public.community_report(target_kind,target_id,created_at)
WHERE state IN ('pending','reviewing');
