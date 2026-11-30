import type { Pool, PoolClient } from 'pg';
import { HttpError } from '../../shared/http-error.js';
import { ManagedMedia } from '../../shared/managed-media.js';
import { attachmentIds, type NoteDocument } from './notes.validators.js';
export function missing(): never {
  throw new HttpError(
    404,
    'NOTE_NOT_FOUND',
    'This note, folder or attachment is unavailable.',
  );
}
function conflict(): never {
  throw new HttpError(
    409,
    'NOTE_CONFLICT',
    'This note changed elsewhere. Your draft has not been saved. Reload the latest version before retrying.',
  );
}
export interface FolderRow {
  id: string;
  parentId: string | null;
  name: string;
  playground: boolean;
}
export interface NoteRow {
  id: string;
  folderId: string;
  title: string;
  document: NoteDocument;
  revision: number;
  createdAt: Date;
  updatedAt: Date;
}
const columns = `id, folder_id AS "folderId", title, document, revision, created_at AS "createdAt", updated_at AS "updatedAt"`;
interface AttachmentRow {
  id: string;
  filename: string;
  mediaType: string;
  size: number;
}
const attachmentMetadata = `a.id,a.filename,a.media_type AS "mediaType",
  COALESCE(o.size_bytes,octet_length(a.bytes)) AS size
  FROM public.note_attachment a LEFT JOIN public.media_object o ON o.id=a.object_id`;
export class NotesRepository {
  constructor(
    private readonly pool: Pool,
    private readonly media = new ManagedMedia(pool),
  ) {}
  private async tx<T>(
    owner: string,
    run: (c: PoolClient, playground: string) => Promise<T>,
  ): Promise<T> {
    const c = await this.pool.connect();
    let committed = false;
    try {
      await c.query('BEGIN');
      if (
        !(
          await c.query(
            'SELECT id FROM public.app_user WHERE id=$1 FOR UPDATE',
            [owner],
          )
        ).rowCount
      )
        missing();
      await c.query(
        `INSERT INTO public.note_folder(user_id,name,playground) VALUES ($1,'Playground',true) ON CONFLICT (user_id) WHERE playground DO NOTHING`,
        [owner],
      );
      const pg = (
        await c.query<{ id: string }>(
          'SELECT id FROM public.note_folder WHERE user_id=$1 AND playground',
          [owner],
        )
      ).rows[0]!.id;
      // Bounded, lazy orphan collection. Saved references survive indefinitely.
      await c.query(
        `DELETE FROM public.note_attachment a WHERE a.user_id=$1 AND a.created_at<CURRENT_TIMESTAMP-interval '24 hours' AND NOT EXISTS(SELECT 1 FROM public.personal_note n, jsonb_array_elements(n.document->'blocks') b WHERE n.id=a.note_id AND b->>'attachmentId'=a.id::text)`,
        [owner],
      );
      const result = await run(c, pg);
      await c.query('COMMIT');
      committed = true;
      return result;
    } finally {
      try {
        if (!committed) await c.query('ROLLBACK');
      } finally {
        c.release(!committed);
      }
    }
  }
  private async foldersIn(c: PoolClient, owner: string) {
    return (
      await c.query<FolderRow>(
        `SELECT id,parent_id AS "parentId",name,playground FROM public.note_folder WHERE user_id=$1 ORDER BY playground DESC,lower(name),id`,
        [owner],
      )
    ).rows;
  }
  folders(owner: string) {
    return this.tx(owner, (c) => this.foldersIn(c, owner));
  }
  folder(
    owner: string,
    target: string | null,
    input: { name?: string; parentId?: string | null },
  ) {
    return this.tx(owner, async (c) => {
      const all = await this.foldersIn(c, owner),
        existing = all.find((f) => f.id === target);
      if (target && !existing) missing();
      if (existing?.playground)
        throw new HttpError(
          400,
          'PLAYGROUND_PROTECTED',
          'Playground cannot be renamed, moved or deleted.',
        );
      if (!target && all.length >= 1000)
        throw new HttpError(400, 'NOTES_LIMIT', 'The folder limit is 1000.');
      const parent =
        input.parentId === undefined
          ? (existing?.parentId ?? null)
          : input.parentId;
      if (parent && !all.some((f) => f.id === parent)) missing();
      // Validate the entire proposed tree under the owner lock, including the
      // descendants whose depths change with a move. All writers share this lock.
      const proposed = all.map((f) =>
        f.id === target ? { ...f, parentId: parent } : f,
      );
      if (!target)
        proposed.push({
          id: 'new',
          parentId: parent,
          name: input.name!,
          playground: false,
        });
      for (const f of proposed) {
        const seen = new Set<string>();
        let at: FolderRow | undefined = f;
        while (at) {
          if (seen.has(at.id) || seen.size >= 20)
            throw new HttpError(
              400,
              'FOLDER_CYCLE',
              'Folders cannot contain themselves or exceed 20 levels.',
            );
          seen.add(at.id);
          at = proposed.find((x) => x.id === at!.parentId);
        }
      }
      const result = target
        ? await c.query<{ id: string }>(
            `UPDATE public.note_folder SET name=$3,parent_id=$4,updated_at=CURRENT_TIMESTAMP WHERE user_id=$1 AND id=$2 RETURNING id`,
            [owner, target, input.name ?? existing!.name, parent],
          )
        : await c.query<{ id: string }>(
            `INSERT INTO public.note_folder(user_id,name,parent_id) VALUES ($1,$2,$3) RETURNING id`,
            [owner, input.name, parent],
          );
      return (await this.foldersIn(c, owner)).find(
        (f) => f.id === result.rows[0]!.id,
      )!;
    });
  }
  deleteFolder(owner: string, id: string) {
    return this.tx(owner, async (c, pg) => {
      const f = (await this.foldersIn(c, owner)).find((f) => f.id === id);
      if (!f) missing();
      if (f.playground)
        throw new HttpError(
          400,
          'PLAYGROUND_PROTECTED',
          'Playground cannot be renamed, moved or deleted.',
        );
      await c.query(
        'UPDATE public.note_folder SET parent_id=$3,updated_at=CURRENT_TIMESTAMP WHERE user_id=$1 AND parent_id=$2',
        [owner, id, f.parentId],
      );
      await c.query(
        'UPDATE public.personal_note SET folder_id=$3,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE user_id=$1 AND folder_id=$2',
        [owner, id, f.parentId ?? pg],
      );
      await c.query(
        'DELETE FROM public.note_folder WHERE user_id=$1 AND id=$2',
        [owner, id],
      );
    });
  }
  private async findIn(c: PoolClient, owner: string, id: string) {
    return (
      (
        await c.query<NoteRow>(
          `SELECT ${columns} FROM public.personal_note WHERE user_id=$1 AND id=$2`,
          [owner, id],
        )
      ).rows[0] ?? missing()
    );
  }
  find(owner: string, id: string) {
    return this.tx(owner, async (c) => ({
      ...(await this.findIn(c, owner, id)),
      attachments: await this.attachmentsIn(c, owner, id),
    }));
  }
  list(
    owner: string,
    options: { folderId: string | undefined; search: string; page: number },
  ) {
    return this.tx(owner, async (c, pg) => {
      const folder = options.folderId ?? pg;
      if (
        !options.search &&
        !(
          await c.query(
            'SELECT 1 FROM public.note_folder WHERE user_id=$1 AND id=$2',
            [owner, folder],
          )
        ).rowCount
      )
        missing();
      const condition = `user_id=$1 AND (CASE WHEN $3<>'' THEN position(lower($3) in lower(title))>0 ELSE folder_id=$2 END)`;
      const values = [owner, folder, options.search];
      const total = Number(
        (
          await c.query<{ count: string }>(
            `SELECT count(*) FROM public.personal_note WHERE ${condition}`,
            values,
          )
        ).rows[0]!.count,
      );
      const rows = await c.query(
        `SELECT id,folder_id AS "folderId",title,revision,updated_at AS "updatedAt",left((SELECT string_agg(b->>'text',' ') FROM jsonb_array_elements(document->'blocks') b),160) AS preview FROM public.personal_note WHERE ${condition} ORDER BY updated_at DESC,id LIMIT 50 OFFSET $4`,
        [...values, (options.page - 1) * 50],
      );
      return {
        items: rows.rows,
        total,
        page: options.page,
        hasMore: options.page * 50 < total,
      };
    });
  }
  save(
    owner: string,
    id: string | null,
    input: {
      title?: string;
      folderId?: string;
      document?: NoteDocument;
      revision?: number;
    },
  ) {
    return this.tx(owner, async (c, pg) => {
      const old = id ? await this.findIn(c, owner, id) : null;
      if (old && old.revision !== input.revision) conflict();
      if (
        !old &&
        Number(
          (
            await c.query<{ count: string }>(
              'SELECT count(*) FROM public.personal_note WHERE user_id=$1',
              [owner],
            )
          ).rows[0]!.count,
        ) >= 1000
      )
        throw new HttpError(400, 'NOTES_LIMIT', 'The note limit is 1000.');
      const folder = input.folderId ?? old?.folderId ?? pg;
      if (
        !(
          await c.query(
            'SELECT 1 FROM public.note_folder WHERE user_id=$1 AND id=$2',
            [owner, folder],
          )
        ).rowCount
      )
        missing();
      const doc = input.document ?? old?.document ?? { version: 1, blocks: [] };
      const refs = attachmentIds(doc);
      if (
        refs.length &&
        (!id ||
          Number(
            (
              await c.query<{ count: string }>(
                'SELECT count(*) FROM public.note_attachment WHERE user_id=$1 AND note_id=$2 AND id=ANY($3::uuid[])',
                [owner, id, [...new Set(refs)]],
              )
            ).rows[0]!.count,
          ) !== new Set(refs).size)
      )
        missing();
      const values = [
        owner,
        folder,
        input.title ?? old?.title ?? 'Untitled note',
        JSON.stringify(doc),
      ];
      const result = id
        ? await c.query<NoteRow>(
            `UPDATE public.personal_note SET folder_id=$2,title=$3,document=$4,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE user_id=$1 AND id=$5 RETURNING ${columns}`,
            [...values, id],
          )
        : await c.query<NoteRow>(
            `INSERT INTO public.personal_note(user_id,folder_id,title,document) VALUES ($1,$2,$3,$4) RETURNING ${columns}`,
            values,
          );
      if (old)
        await c.query(
          'DELETE FROM public.note_attachment WHERE user_id=$1 AND note_id=$2 AND id=ANY($3::uuid[]) AND NOT(id=ANY($4::uuid[]))',
          [owner, id, attachmentIds(old.document), refs],
        );
      const row = result.rows[0]!;
      return {
        ...row,
        attachments: await this.attachmentsIn(c, owner, row.id),
      };
    });
  }
  delete(owner: string, id: string, revision: number) {
    return this.tx(owner, async (c) => {
      if ((await this.findIn(c, owner, id)).revision !== revision) conflict();
      await c.query(
        'DELETE FROM public.personal_note WHERE user_id=$1 AND id=$2',
        [owner, id],
      );
    });
  }
  private async attachmentsIn(c: PoolClient, owner: string, note: string) {
    return (
      await c.query<AttachmentRow>(
        `SELECT ${attachmentMetadata} WHERE a.user_id=$1 AND a.note_id=$2 ORDER BY a.created_at,a.id`,
        [owner, note],
      )
    ).rows;
  }
  async upload(
    owner: string,
    note: string,
    key: string,
    hash: string,
    filename: string,
    type: string,
    bytes: Buffer,
  ) {
    const check = async (c: PoolClient) => {
      await this.findIn(c, owner, note);
      const existing = (
        await c.query<AttachmentRow & { original_hash: string }>(
          `SELECT a.original_hash,${attachmentMetadata} WHERE a.user_id=$1 AND a.note_id=$2 AND a.upload_key=$3`,
          [owner, note, key],
        )
      ).rows[0];
      if (existing) {
        if (existing.original_hash !== hash) conflict();
        return {
          id: existing.id,
          filename: existing.filename,
          mediaType: existing.mediaType,
          size: existing.size,
        };
      }
      if ((await this.attachmentsIn(c, owner, note)).length >= 10)
        throw new HttpError(
          400,
          'NOTES_LIMIT',
          'A note supports at most 10 attachments, including pending uploads.',
        );
      return undefined;
    };
    if (this.media.writesToObjects) {
      const existing = await this.tx(owner, check);
      if (existing) return existing;
    }
    const object = this.media.writesToObjects
      ? await this.media.stage('note', owner, bytes, type)
      : null;
    return this.tx(owner, async (c) => {
      const existing = await check(c);
      if (existing) return existing;
      if (object) await this.media.attach(c, object, 'note', owner);
      const { rows } = await c.query<{ id: string }>(
        `INSERT INTO public.note_attachment(user_id,note_id,upload_key,original_hash,filename,media_type,bytes,object_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [owner, note, key, hash, filename, type, object ? null : bytes, object],
      );
      return { id: rows[0]!.id, filename, mediaType: type, size: bytes.length };
    });
  }
  async attachment(owner: string, note: string, id: string) {
    const row = await this.tx(
      owner,
      async (c) =>
        (
          await c.query<{
            filename: string;
            media_type: string;
            bytes: Buffer | null;
            object_id: string | null;
          }>(
            'SELECT filename,media_type,bytes,object_id FROM public.note_attachment WHERE user_id=$1 AND note_id=$2 AND id=$3',
            [owner, note, id],
          )
        ).rows[0] ?? missing(),
    );
    if (row.bytes)
      return {
        filename: row.filename,
        media_type: row.media_type,
        bytes: row.bytes,
      };
    if (!row.object_id) return missing();
    const bytes = await this.media.read(row.object_id, 'note', owner);
    const { rowCount } = await this.pool.query(
      'SELECT 1 FROM public.note_attachment WHERE user_id=$1 AND note_id=$2 AND id=$3 AND object_id=$4',
      [owner, note, id, row.object_id],
    );
    if (!rowCount) return missing();
    return { filename: row.filename, media_type: row.media_type, bytes };
  }
  deleteAttachment(owner: string, note: string, id: string) {
    return this.tx(owner, async (c) => {
      const doc = (await this.findIn(c, owner, note)).document;
      if (attachmentIds(doc).includes(id))
        throw new HttpError(
          409,
          'ATTACHMENT_IN_USE',
          'Remove this attachment from the document and save first.',
        );
      if (
        !(
          await c.query(
            'DELETE FROM public.note_attachment WHERE user_id=$1 AND note_id=$2 AND id=$3',
            [owner, note, id],
          )
        ).rowCount
      )
        missing();
    });
  }
}
