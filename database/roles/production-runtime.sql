-- Execute after migrations as the named migration owner, on the application DB only.
-- Create balamandian_runtime separately and give it no role memberships.
\set ON_ERROR_STOP on
BEGIN;

SELECT format('GRANT CONNECT ON DATABASE %I TO balamandian_runtime', current_database())
\gexec

GRANT USAGE ON SCHEMA public TO balamandian_runtime;
GRANT EXECUTE ON FUNCTION
  public.community_member_visible(uuid, uuid),
  public.community_entry_visible(uuid, public.community_entry, boolean),
  public.community_notify(uuid, uuid, text, uuid, text),
  public.chat_thread_visible(uuid, public.chat_conversation),
  public.chat_message_visible(uuid, public.chat_message),
  public.chat_notify(uuid, uuid, uuid, text, text),
  public.voice_member_eligible(uuid, public.chat_conversation),
  public.guide_normalize_search(text), public.guide_search_config(text),
  public.guide_article_search(text, text, text, text[], text)
TO balamandian_runtime;

GRANT SELECT ON TABLE
  public.schema_migrations, public.media_object, public.media_object_reference,
  public.app_user, public.app_session, public.pending_registration,
  public.demo_account, public.demo_reservation,
  public.user_profile, public.user_avatar, public.user_follow,
  public.marketplace_category, public.marketplace_place,
  public.marketplace_place_image, public.marketplace_opening_hour,
  public.marketplace_favorite, public.marketplace_rating, public.marketplace_place_post,
  public.community_entry, public.community_media, public.community_reaction,
  public.community_comment, public.community_comment_like, public.community_impression,
  public.community_block, public.community_follow_request, public.community_mute,
  public.community_preferences, public.community_notification,
  public.community_notification_event, public.community_report,
  public.community_saved, public.community_visibility_revision,
  public.chat_conversation, public.chat_member, public.chat_message, public.campus_location_share,
  public.chat_message_hidden, public.chat_preferences, public.chat_reaction, public.chat_receipt,
  public.academic_department, public.academic_course, public.academic_course_department,
  public.academic_item, public.academic_reminder,
  public.voice_call, public.voice_participant, public.voice_signal,
  public.user_task, public.note_folder, public.personal_note, public.note_attachment,
  public.lost_found_report, public.lost_found_event, public.lost_found_upload,
  public.calendar_event, public.calendar_reminder, public.scheduler_semester,
  public.scheduler_member_cache, public.scheduler_offering_cache, public.scheduler_draft,
  public.sis_academic_sync_state,
  public.guide_article, public.guide_article_revision, public.guide_article_source,
  public.guide_published_article, public.guide_section, public.guide_bookmark,
  public.ai_article_index, public.ai_article_chunk, public.ai_current_article_chunk,
  public.ai_embedding_profile, public.ai_chunk_embedding, public.ai_conversation,
  public.ai_message, public.ai_generation, public.ai_citation, public.ai_feedback, public.ai_usage_window
TO balamandian_runtime;

GRANT INSERT ON TABLE
  public.app_user, public.ai_citation, public.chat_message_hidden, public.community_report,
  public.community_notification_event, public.lost_found_event
TO balamandian_runtime;

GRANT INSERT, UPDATE ON TABLE
  public.app_session, public.pending_registration, public.user_profile,
  public.community_entry, public.community_comment, public.community_impression,
  public.community_preferences, public.chat_conversation, public.chat_member,
  public.chat_message, public.chat_preferences, public.chat_receipt, public.academic_item,
  public.voice_call, public.voice_participant, public.lost_found_report,
  public.scheduler_semester, public.scheduler_member_cache, public.scheduler_offering_cache,
  public.sis_academic_sync_state, public.ai_message, public.ai_generation, public.ai_usage_window
TO balamandian_runtime;

GRANT INSERT, DELETE ON TABLE
  public.user_follow, public.marketplace_favorite, public.community_reaction,
  public.community_comment_like, public.community_block, public.community_follow_request,
  public.community_saved, public.academic_reminder, public.voice_signal, public.note_attachment,
  public.guide_bookmark
TO balamandian_runtime;

GRANT INSERT, UPDATE, DELETE ON TABLE
  public.user_avatar, public.marketplace_rating, public.community_media, public.community_mute,
  public.community_notification, public.chat_reaction, public.user_task, public.note_folder,
  public.personal_note, public.lost_found_upload, public.calendar_event, public.calendar_reminder,
  public.scheduler_draft, public.ai_conversation, public.ai_feedback, public.campus_location_share
TO balamandian_runtime;

GRANT UPDATE (revision) ON public.community_visibility_revision TO balamandian_runtime;
GRANT UPDATE (queue_position) ON public.demo_account TO balamandian_runtime;
GRANT INSERT (user_id, visitor_hash, reserved_at, expires_at),
  UPDATE (released_at, used_at) ON public.demo_reservation TO balamandian_runtime;
GRANT USAGE ON SEQUENCE public.demo_queue_position_seq TO balamandian_runtime;
-- PostgreSQL requires one UPDATE-able column for SELECT FOR UPDATE / FOR SHARE.
GRANT UPDATE (updated_at) ON public.app_user TO balamandian_runtime;
GRANT UPDATE (name) ON public.marketplace_place, public.marketplace_category, public.academic_course TO balamandian_runtime;
GRANT UPDATE (id) ON public.guide_article TO balamandian_runtime;
GRANT USAGE ON SEQUENCE public.voice_signal_seq_seq TO balamandian_runtime;
GRANT INSERT, DELETE ON public.media_object TO balamandian_runtime;
GRANT UPDATE (state) ON public.media_object TO balamandian_runtime;
REVOKE SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON public.ai_spend_ledger FROM balamandian_runtime;
REVOKE UPDATE (actual_input, actual_output) ON public.ai_spend_ledger FROM balamandian_runtime;
GRANT SELECT (call_id, dispatch_day, reserved_input, reserved_output, input_rate,
              output_rate, actual_input, actual_output)
  ON public.ai_spend_ledger TO balamandian_runtime;
GRANT INSERT (call_id, dispatch_day, reserved_input, reserved_output, input_rate,
              output_rate, settlement_digest)
  ON public.ai_spend_ledger TO balamandian_runtime;
GRANT EXECUTE ON FUNCTION public.settle_ai_spend(text, bytea, bigint, bigint)
  TO balamandian_runtime;

COMMIT;
