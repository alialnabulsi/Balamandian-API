-- Existing payloads, HTTPS URLs and their IDs remain valid without backfill.
CREATE TABLE public.media_object (
  id uuid PRIMARY KEY,
  owner_id uuid REFERENCES public.app_user(id) ON DELETE SET NULL,
  purpose text NOT NULL CHECK (purpose IN ('avatar', 'note', 'lost_found', 'marketplace')),
  media_type text NOT NULL CHECK (media_type IN ('image/webp', 'application/pdf')),
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 8000000),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  state text NOT NULL DEFAULT 'staged' CHECK (state IN ('staged', 'attached', 'deleting')),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (purpose <> 'marketplace' OR owner_id IS NULL),
  CHECK (purpose NOT IN ('avatar', 'marketplace') OR media_type = 'image/webp'),
  CHECK (purpose <> 'avatar' OR size_bytes <= 1000000),
  CHECK (purpose NOT IN ('note', 'lost_found') OR size_bytes <= 5242880)
);

CREATE INDEX media_object_collect ON public.media_object (state, created_at, id);
CREATE INDEX media_object_owner ON public.media_object (owner_id) WHERE owner_id IS NOT NULL;

ALTER TABLE public.user_avatar
  ADD COLUMN object_id uuid UNIQUE REFERENCES public.media_object(id),
  ALTER COLUMN content DROP NOT NULL,
  ADD CONSTRAINT user_avatar_one_payload CHECK (num_nonnulls(content, object_id) = 1);

ALTER TABLE public.note_attachment
  ADD COLUMN object_id uuid UNIQUE REFERENCES public.media_object(id),
  ALTER COLUMN bytes DROP NOT NULL,
  ADD CONSTRAINT note_attachment_one_payload CHECK (num_nonnulls(bytes, object_id) = 1);

ALTER TABLE public.lost_found_upload
  ADD COLUMN object_id uuid UNIQUE REFERENCES public.media_object(id),
  ALTER COLUMN bytes DROP NOT NULL,
  ADD CONSTRAINT lost_found_upload_one_payload CHECK (num_nonnulls(bytes, object_id) = 1);

ALTER TABLE public.marketplace_place
  ADD COLUMN cover_object_id uuid UNIQUE REFERENCES public.media_object(id),
  ADD CONSTRAINT marketplace_place_one_cover CHECK (num_nonnulls(cover_image_url, cover_object_id) <= 1);

ALTER TABLE public.marketplace_place_image
  ADD COLUMN image_object_id uuid UNIQUE REFERENCES public.media_object(id),
  ALTER COLUMN image_url DROP NOT NULL,
  ADD CONSTRAINT marketplace_gallery_one_payload CHECK (num_nonnulls(image_url, image_object_id) = 1);

ALTER TABLE public.marketplace_place_post
  ADD COLUMN image_object_id uuid UNIQUE REFERENCES public.media_object(id),
  ADD CONSTRAINT marketplace_post_one_image CHECK (num_nonnulls(image_url, image_object_id) <= 1);

CREATE VIEW public.media_object_reference AS
  SELECT object_id FROM public.user_avatar WHERE object_id IS NOT NULL
  UNION ALL SELECT object_id FROM public.note_attachment WHERE object_id IS NOT NULL
  UNION ALL SELECT object_id FROM public.lost_found_upload WHERE object_id IS NOT NULL
  UNION ALL SELECT cover_object_id FROM public.marketplace_place WHERE cover_object_id IS NOT NULL
  UNION ALL SELECT image_object_id FROM public.marketplace_place_image WHERE image_object_id IS NOT NULL
  UNION ALL SELECT image_object_id FROM public.marketplace_place_post WHERE image_object_id IS NOT NULL;
