ALTER TABLE public.user_profile ADD COLUMN academic_results jsonb;
ALTER TABLE public.user_profile ADD COLUMN academic_results_synced_at timestamptz;
ALTER TABLE public.user_profile ADD CONSTRAINT academic_results_object CHECK(academic_results IS NULL OR jsonb_typeof(academic_results)='object');
ALTER TABLE public.scheduler_semester ADD COLUMN starts_on date;
ALTER TABLE public.scheduler_semester ADD COLUMN ends_on date;
CREATE TABLE public.sis_academic_sync_state(scope text PRIMARY KEY,last_success_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP);
