import { HttpError } from '../../shared/http-error.js';
export function invalid(message = 'Invalid Notes request fields.'): never {
  throw new HttpError(400, 'VALIDATION_ERROR', message);
}
export function object(v: unknown, keys: string[]): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) invalid();
  const r = v as Record<string, unknown>;
  if (Object.keys(r).some((k) => !keys.includes(k))) invalid();
  return r;
}
export function id(v: unknown): string {
  if (
    typeof v !== 'string' ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v)
  )
    invalid();
  return v.toLowerCase();
}
export function name(v: unknown, max: number, fallback?: string): string {
  if (
    typeof v !== 'string' ||
    !v.isWellFormed() ||
    Array.from(v).length > max ||
    /[\p{Cc}\u2028\u2029]/u.test(v)
  )
    invalid();
  return v.trim() || fallback || invalid();
}
export function revision(v: unknown): number {
  if (
    typeof v !== 'number' ||
    !Number.isSafeInteger(v) ||
    v < 1 ||
    v >= 2147483647
  )
    invalid();
  return v;
}
export interface NoteDocument {
  version: 1;
  blocks: Record<string, unknown>[];
}
export function document(v: unknown): NoteDocument {
  const d = object(v, ['version', 'blocks']);
  if (
    d.version !== 1 ||
    !Array.isArray(d.blocks) ||
    d.blocks.length > 100 ||
    Buffer.byteLength(JSON.stringify(v)) > 524288
  )
    invalid('Notes support version 1 documents up to 512 KiB and 100 blocks.');
  let text = 0,
    points = 0,
    strokes = 0;
  const ids = new Set<string>();
  for (const raw of d.blocks) {
    const b = object(raw, [
      'id',
      'type',
      'text',
      'bold',
      'italic',
      'underline',
      'strokes',
      'attachmentId',
    ]);
    if (
      typeof b.id !== 'string' ||
      !/^[a-f0-9]{32}$/.test(b.id) ||
      ids.has(b.id)
    )
      invalid();
    ids.add(b.id);
    if (
      ['paragraph', 'heading', 'bullet', 'numbered'].includes(String(b.type))
    ) {
      object(b, ['id', 'type', 'text', 'bold', 'italic', 'underline']);
      if (
        typeof b.text !== 'string' ||
        !b.text.isWellFormed() ||
        /[\p{Cc}&&[^\n\t]]/v.test(b.text) ||
        [b.bold, b.italic, b.underline].some((x) => typeof x !== 'boolean')
      )
        invalid();
      text += Array.from(b.text).length;
    } else if (b.type === 'attachment') {
      object(b, ['id', 'type', 'attachmentId']);
      id(b.attachmentId);
    } else if (b.type === 'drawing') {
      object(b, ['id', 'type', 'strokes']);
      if (!Array.isArray(b.strokes)) invalid();
      strokes += b.strokes.length;
      for (const rawStroke of b.strokes) {
        const s = object(rawStroke, ['color', 'width', 'points']);
        if (
          !Number.isInteger(s.color) ||
          Number(s.color) < 0 ||
          Number(s.color) > 4 ||
          typeof s.width !== 'number' ||
          ![0.004, 0.008, 0.016].includes(s.width) ||
          !Array.isArray(s.points) ||
          !s.points.length
        )
          invalid();
        points += s.points.length;
        for (const p of s.points) {
          const xy = object(p, ['x', 'y']);
          for (const n of [xy.x, xy.y])
            if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 1)
              invalid();
        }
      }
    } else invalid();
  }
  if (
    text > 50000 ||
    points > 10000 ||
    strokes > 200 ||
    attachmentIds(d as unknown as NoteDocument).length > 10
  )
    invalid(
      'Document limit: 50,000 characters, 200 strokes, 10,000 points, 10 attachments.',
    );
  return d as unknown as NoteDocument;
}
export function attachmentIds(d: NoteDocument): string[] {
  return d.blocks
    .filter((b) => b.type === 'attachment')
    .map((b) => String(b.attachmentId));
}
export function folder(v: unknown, create: boolean) {
  const b = object(v, ['name', 'parentId']);
  if (!Object.keys(b).length || (create && b.name === undefined)) invalid();
  return {
    ...(b.name !== undefined ? { name: name(b.name, 80) } : {}),
    ...(b.parentId !== undefined
      ? { parentId: b.parentId === null ? null : id(b.parentId) }
      : {}),
  };
}
export function note(v: unknown, create: boolean) {
  const b = object(
    v,
    create
      ? ['title', 'folderId', 'document']
      : ['title', 'folderId', 'document', 'revision'],
  );
  if (
    !create &&
    (!Object.keys(b).some((k) => k !== 'revision') || b.revision === undefined)
  )
    invalid();
  return {
    ...(b.title !== undefined
      ? { title: name(b.title, 160, 'Untitled note') }
      : {}),
    ...(b.folderId !== undefined ? { folderId: id(b.folderId) } : {}),
    ...(b.document !== undefined ? { document: document(b.document) } : {}),
    ...(!create ? { revision: revision(b.revision) } : {}),
  };
}
export function query(v: unknown, list = false) {
  const b = object(v, list ? ['folderId', 'search', 'page'] : []);
  let page = 1;
  if (b.page !== undefined) {
    if (typeof b.page !== 'string' || !/^[1-9][0-9]{0,5}$/.test(b.page))
      invalid();
    page = Number(b.page);
  }
  return {
    folderId: b.folderId === undefined ? undefined : id(b.folderId),
    search: b.search === undefined ? '' : name(b.search, 160),
    page,
  };
}
