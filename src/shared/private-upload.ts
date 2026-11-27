import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { HttpError } from './http-error.js';
import {
  invalid,
  name as validName,
} from '../modules/notes/notes.validators.js';
export async function normalizePrivateUpload(
  key: unknown,
  type: unknown,
  filename: unknown,
  raw: unknown,
) {
  if (
    typeof key !== 'string' ||
    !/^[a-f0-9]{32}$/.test(key) ||
    !Buffer.isBuffer(raw) ||
    raw.length === 0 ||
    raw.length > 5242880
  )
    invalid();
  if (
    !['image/jpeg', 'image/png', 'image/webp', 'application/pdf'].includes(
      String(type),
    )
  )
    invalid('Choose JPG, PNG, WebP or PDF up to 5 MiB.');
  let decoded = 'attachment';
  try {
    if (typeof filename === 'string') decoded = decodeURIComponent(filename);
  } catch {
    invalid('Invalid attachment filename.');
  }
  const safeName =
    validName(decoded, 120)
      .replace(/[^a-zA-Z0-9._ -]/g, '_')
      .replace(/^\.+/, '') || 'attachment';
  const hash = createHash('sha256').update(raw).digest('hex');
  let bytes = raw,
    mediaType = String(type),
    name: string;
  try {
    if (type === 'application/pdf') {
      // Bounded signature/trailer checks, not a PDF parser or malware scanner.
      if (
        !/^%PDF-(1\.[0-7]|2\.0)[\r\n]/.test(
          raw.subarray(0, 16).toString('ascii'),
        ) ||
        !raw.subarray(-2048).toString('latin1').trimEnd().endsWith('%%EOF') ||
        !raw.includes(Buffer.from('startxref'))
      )
        throw Error('pdf');
      name = safeName.replace(/\.[^.]*$/, '') + '.pdf';
    } else {
      const image = sharp(raw, {
        limitInputPixels: 4096 * 4096,
        failOn: 'warning',
        animated: false,
      });
      const meta = await image.metadata();
      if (
        !['jpeg', 'png', 'webp'].includes(meta.format ?? '') ||
        (meta.pages ?? 1) > 1 ||
        !meta.width ||
        !meta.height ||
        meta.width > 4096 ||
        meta.height > 4096
      )
        throw Error('image');
      bytes = await image
        .rotate()
        .resize(2048, 2048, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 85 })
        .toBuffer();
      mediaType = 'image/webp';
      name = safeName.replace(/\.[^.]*$/, '') + '.webp';
    }
  } catch {
    throw new HttpError(
      400,
      'ATTACHMENT_INVALID',
      'Choose a valid single-frame image or PDF up to 5 MiB.',
    );
  }
  return {
    key,
    hash,
    filename: name.slice(-120),
    mediaType,
    bytes,
  };
}
