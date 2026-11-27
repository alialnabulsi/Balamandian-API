CREATE TABLE public.note_folder (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.app_user(id) ON DELETE CASCADE,
  parent_id uuid,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  playground boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(user_id,id),
  FOREIGN KEY(user_id,parent_id) REFERENCES public.note_folder(user_id,id),
  CHECK(parent_id IS DISTINCT FROM id),
  CHECK(NOT playground OR (parent_id IS NULL AND name='Playground'))
);
CREATE UNIQUE INDEX note_folder_playground ON public.note_folder(user_id) WHERE playground;
CREATE INDEX note_folder_parent ON public.note_folder(user_id,parent_id);
CREATE TABLE public.personal_note (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.app_user(id) ON DELETE CASCADE,
  folder_id uuid NOT NULL,
  title text NOT NULL DEFAULT 'Untitled note' CHECK(length(title) BETWEEN 1 AND 160),
  document jsonb NOT NULL DEFAULT '{"version":1,"blocks":[]}' CHECK(octet_length(document::text)<=600000),
  revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(user_id,id),
  FOREIGN KEY(user_id,folder_id) REFERENCES public.note_folder(user_id,id)
);
CREATE INDEX personal_note_folder ON public.personal_note(user_id,folder_id,updated_at DESC,id);
CREATE INDEX personal_note_title ON public.personal_note(user_id,lower(title));
CREATE TABLE public.note_attachment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.app_user(id) ON DELETE CASCADE,
  note_id uuid NOT NULL,
  upload_key text NOT NULL CHECK(upload_key ~ '^[a-f0-9]{32}$'),
  original_hash text NOT NULL,
  filename text NOT NULL CHECK(length(filename) BETWEEN 1 AND 120),
  media_type text NOT NULL CHECK(media_type IN ('image/webp','application/pdf')),
  bytes bytea NOT NULL CHECK(octet_length(bytes) BETWEEN 1 AND 5242880),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(user_id,note_id) REFERENCES public.personal_note(user_id,id) ON DELETE CASCADE,
  UNIQUE(note_id,upload_key)
);
CREATE INDEX note_attachment_owner ON public.note_attachment(user_id,note_id);
