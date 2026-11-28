import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { GuidePositions } from './guide.types.js';
import { guideId, invalidGuideRequest } from './guide.validators.js';

export interface GuideCursorContext<S extends keyof GuidePositions> {
  scope: S;
  owner: string;
  // Positional, server-constructed filters: section/locale or query/locale, never raw request objects.
  filters: string[];
}

export class GuideCursors {
  constructor(private readonly key: Buffer = randomBytes(32)) {
    if (key.length !== 32)
      throw new Error('Guide cursor key must contain 32 bytes.');
  }
  encode<S extends keyof GuidePositions>(
    context: GuideCursorContext<S>,
    position: GuidePositions[S],
  ): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(this.context(context));
    const encrypted = Buffer.concat([
      cipher.update(JSON.stringify({ v: 1, position }), 'utf8'),
      cipher.final(),
    ]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString(
      'base64url',
    );
  }
  decode<S extends keyof GuidePositions>(
    token: string | undefined,
    context: GuideCursorContext<S>,
  ): GuidePositions[S] | null {
    if (token === undefined) return null;
    if (!/^[A-Za-z0-9_-]+$/.test(token) || token.length > 2048)
      invalidGuideRequest();
    try {
      const bytes = Buffer.from(token, 'base64url');
      if (bytes.length < 29 || bytes.toString('base64url') !== token)
        invalidGuideRequest();
      const decipher = createDecipheriv(
        'aes-256-gcm',
        this.key,
        bytes.subarray(0, 12),
      );
      decipher.setAAD(this.context(context));
      decipher.setAuthTag(bytes.subarray(12, 28));
      const raw: unknown = JSON.parse(
        Buffer.concat([
          decipher.update(bytes.subarray(28)),
          decipher.final(),
        ]).toString('utf8'),
      );
      if (
        !raw ||
        typeof raw !== 'object' ||
        !('v' in raw) ||
        raw.v !== 1 ||
        !('position' in raw)
      )
        invalidGuideRequest();
      const p = raw.position;
      if (!p || typeof p !== 'object' || !('articleId' in p))
        invalidGuideRequest();
      guideId(p.articleId);
      if (
        context.scope === 'section' &&
        (!('version' in p) ||
          typeof p.version !== 'number' ||
          !Number.isInteger(p.version) ||
          p.version < 1 ||
          p.version > 2147483647)
      )
        invalidGuideRequest();
      if (
        context.scope === 'search' &&
        (!('rank' in p) ||
          typeof p.rank !== 'number' ||
          !Number.isFinite(p.rank) ||
          p.rank < 0)
      )
        invalidGuideRequest();
      if (
        context.scope === 'bookmarks' &&
        (!('savedAt' in p) ||
          typeof p.savedAt !== 'string' ||
          !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(p.savedAt) ||
          !Number.isFinite(Date.parse(p.savedAt)))
      )
        invalidGuideRequest();
      return p as GuidePositions[S];
    } catch {
      invalidGuideRequest();
    }
  }
  private context<S extends keyof GuidePositions>(
    context: GuideCursorContext<S>,
  ): Buffer {
    return Buffer.from(
      JSON.stringify([
        'guide-cursor-v1',
        context.scope,
        context.owner,
        ...context.filters,
      ]),
      'utf8',
    );
  }
}
