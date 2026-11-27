CREATE SCHEMA moderation;
REVOKE ALL ON SCHEMA moderation FROM PUBLIC;

CREATE TABLE moderation.audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  operator name NOT NULL DEFAULT session_user,
  action text NOT NULL, subject uuid NOT NULL, reason text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}', at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE FUNCTION moderation.channel(p_department integer,p_title text,p_description text,p_reason text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE channel_id uuid;
BEGIN
  IF p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 1 AND 500 THEN RAISE EXCEPTION 'A reason is required'; END IF;
  PERFORM 1 FROM public.academic_department WHERE id=p_department AND active FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'A current SIS department is required'; END IF;
  INSERT INTO public.chat_conversation(kind,title,description,department_id)
  VALUES('channel',btrim(p_title),p_description,p_department)
  ON CONFLICT(department_id) WHERE kind='channel' AND closed_at IS NULL
  DO UPDATE SET title=excluded.title,description=excluded.description,version=public.chat_conversation.version+1
  RETURNING id INTO channel_id;
  PERFORM pg_notify('community_inbox',user_id::text) FROM public.chat_member WHERE conversation_id=channel_id AND state='active';
  INSERT INTO moderation.audit(action,subject,reason,details)
  VALUES('channel.configuration',channel_id,p_reason,jsonb_build_object('department',p_department));
  RETURN channel_id;
END $$;

CREATE FUNCTION moderation.channel_role(p_channel uuid,p_member uuid,p_admin boolean,p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 1 AND 500 OR p_admin IS NULL THEN RAISE EXCEPTION 'A decision and reason are required'; END IF;
  PERFORM 1 FROM public.chat_conversation WHERE id=p_channel AND kind='channel' AND closed_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Channel unavailable'; END IF;
  PERFORM 1 FROM public.app_user WHERE id=p_member AND status='active';
  IF NOT FOUND AND p_admin THEN RAISE EXCEPTION 'An active application member is required'; END IF;
  IF p_admin THEN
    INSERT INTO public.chat_member(conversation_id,user_id,role,state)
    VALUES(p_channel,p_member,'admin','active') ON CONFLICT(conversation_id,user_id)
    DO UPDATE SET role='admin',state='active',removed_at=NULL;
  ELSE
    UPDATE public.chat_member SET role='member' WHERE conversation_id=p_channel AND user_id=p_member;
  END IF;
  UPDATE public.chat_conversation SET version=version+1 WHERE id=p_channel;
  PERFORM pg_notify('community_inbox',user_id::text) FROM public.chat_member WHERE conversation_id=p_channel AND state='active';
  INSERT INTO moderation.audit(action,subject,reason,details)
  VALUES('channel.role',p_channel,p_reason,jsonb_build_object('account',p_member,'administrator',p_admin));
END $$;

CREATE FUNCTION moderation.reports(p_before timestamptz DEFAULT NULL)
RETURNS TABLE(id uuid,kind text,target uuid,category text,note text,evidence jsonb,state text,created timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  INSERT INTO moderation.audit(action,subject,reason) VALUES('report.queue','00000000-0000-0000-0000-000000000000','review queue');
  RETURN QUERY SELECT r.id,r.target_kind,r.target_id,r.category,r.explanation,r.evidence,r.state,r.created_at
    FROM public.community_report r WHERE r.state IN ('pending','reviewing') AND (p_before IS NULL OR r.created_at<p_before)
    ORDER BY r.created_at DESC,r.id DESC LIMIT 50;
END $$;

CREATE FUNCTION moderation.decide(p_report uuid,p_action text,p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE target public.community_report%ROWTYPE;
DECLARE affected_thread uuid;
BEGIN
  IF p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 1 AND 500 OR
    p_action IS NULL OR p_action NOT IN ('reviewing','resolved','dismissed','remove') THEN RAISE EXCEPTION 'Invalid decision'; END IF;
  SELECT * INTO STRICT target FROM public.community_report WHERE id=p_report AND state IN ('pending','reviewing') FOR UPDATE;
  IF p_action='remove' THEN
    CASE
      WHEN target.target_kind IN ('announcement','message') THEN
        UPDATE public.chat_message SET deleted_at=clock_timestamp(),body='',pinned=false WHERE id=target.target_id RETURNING conversation_id INTO affected_thread;
      WHEN target.target_kind IN ('academic_item','academic_resource') THEN
        UPDATE public.academic_item SET deleted_at=clock_timestamp(),pinned=false WHERE id=target.target_id RETURNING conversation_id INTO affected_thread;
      WHEN target.target_kind IN ('study','channel','group') THEN
        UPDATE public.chat_conversation SET closed_at=clock_timestamp() WHERE id=target.target_id RETURNING id INTO affected_thread;
      ELSE RAISE EXCEPTION 'Use a review decision or an account restriction for this report type';
    END CASE;
    IF affected_thread IS NOT NULL THEN
      UPDATE public.chat_conversation SET version=version+1 WHERE id=affected_thread;
      PERFORM pg_notify('community_inbox',user_id::text) FROM public.chat_member WHERE conversation_id=affected_thread AND state='active';
    END IF;
  END IF;
  UPDATE public.community_report SET state=CASE WHEN p_action='remove' THEN 'resolved' ELSE p_action END WHERE id=p_report;
  INSERT INTO moderation.audit(action,subject,reason,details)
  VALUES('report.'||p_action,p_report,p_reason,jsonb_build_object('target',target.target_id,'kind',target.target_kind));
END $$;

CREATE FUNCTION moderation.account(p_account uuid,p_disabled boolean,p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 1 AND 500 OR p_disabled IS NULL THEN RAISE EXCEPTION 'A decision and reason are required'; END IF;
  UPDATE public.app_user SET status=CASE WHEN p_disabled THEN 'disabled' ELSE 'active' END,updated_at=now() WHERE id=p_account;
  IF NOT FOUND THEN RAISE EXCEPTION 'Account unavailable'; END IF;
  IF p_disabled THEN UPDATE public.app_session SET revoked_at=now() WHERE user_id=p_account AND revoked_at IS NULL; END IF;
  PERFORM pg_notify('community_inbox',p_account::text);
  INSERT INTO moderation.audit(action,subject,reason,details)
  VALUES('account.restriction',p_account,p_reason,jsonb_build_object('disabled',p_disabled));
END $$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA moderation FROM PUBLIC;
