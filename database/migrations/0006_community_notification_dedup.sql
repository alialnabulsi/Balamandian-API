-- One actor can contribute once to each event key. A like toggled repeatedly
-- does not repeatedly notify the recipient or inflate its grouped count.
CREATE TABLE public.community_notification_event (
  recipient_id uuid REFERENCES public.app_user(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES public.app_user(id) ON DELETE CASCADE,
  group_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (recipient_id,actor_id,group_key)
);

INSERT INTO public.community_notification_event(recipient_id,actor_id,group_key)
SELECT recipient_id,actor_id,group_key FROM public.community_notification;

CREATE OR REPLACE FUNCTION public.community_notify(recipient uuid, actor uuid, event_kind text, entry uuid, event_key text)
RETURNS void LANGUAGE sql AS $$
  WITH eligible AS (
    SELECT 1 WHERE recipient<>actor AND public.community_member_visible(recipient,actor)
      AND (entry IS NULL OR EXISTS(SELECT 1 FROM public.community_entry e WHERE e.id=entry AND public.community_entry_visible(recipient,e)))
      AND COALESCE((SELECT CASE WHEN event_kind IN ('follow','follow_request','follow_accepted')
        THEN p.notify_relationships ELSE p.notify_interactions END FROM public.community_preferences p WHERE p.user_id=recipient),true)
  ), added AS (
    INSERT INTO public.community_notification_event(recipient_id,actor_id,group_key)
    SELECT recipient,actor,event_key FROM eligible WHERE event_kind NOT IN ('follow_request','follow_accepted')
    ON CONFLICT DO NOTHING RETURNING 1
  )
  INSERT INTO public.community_notification(recipient_id,actor_id,kind,entry_id,group_key)
  SELECT recipient,actor,event_kind,entry,event_key FROM eligible
  WHERE event_kind IN ('follow_request','follow_accepted') OR EXISTS(SELECT 1 FROM added)
  ON CONFLICT(recipient_id,group_key) DO UPDATE SET actor_id=excluded.actor_id,
    updated_at=clock_timestamp(),events=CASE WHEN community_notification.read_at IS NULL THEN community_notification.events+1 ELSE 1 END,read_at=NULL;
$$;
