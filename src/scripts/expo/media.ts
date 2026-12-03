import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { PoolClient } from 'pg';
import type { ObjectStorage } from '../../integrations/storage/r2.js';
import { normalizeImage } from '../../modules/community/community.media.js';
import { normalizeAvatar } from '../../modules/profile/profile.avatar.js';
import { digest, expoId, requireExpo } from './identity.js';

export type SeedStorage = ObjectStorage & {
  hasDownloadObject(key: string): Promise<boolean>;
};
export type Upload = {
  key: string;
  bytes: Buffer;
  owner: string | null;
  reference: string;
};

export const photos = [
  [
    '12iPeyDo',
    'A full study hall and still enough room to spread out a notebook. What’s your quiet corner?',
  ],
  [
    '4PE0XD41',
    'Coffee, headphones and a clean page before the next study block.',
  ],
  ['C_hVWtVS', 'An empty court before practice. مين جايي يلعب بعد المحاضرة؟'],
  ['GRoWVkpG', 'Sketching out the Expo layout one card at a time.'],
  [
    'Sn7zM3ly',
    'A notebook, a laptop and a rough first draft. The first pass doesn’t need to be perfect.',
  ],
  ['X57ttShm', 'A pickup game is a good break after a long lab.'],
  [
    'ZyZhpfUv',
    'A desk reset before tackling the assignment. شو أول شغلة عاللستة عندكن؟',
  ],
  [
    '_glTcGVW',
    'Library shelves and a long table for going through the reading list.',
  ],
  ['aYQ82K_o', 'A quiet hour with the readings before the group meets.'],
  [
    'eMhdRmax',
    'Outdoor court check. Bring water and a second ball if you have one.',
  ],
  [
    'n4g758QQ',
    'Comparing notes in the library. The best part is seeing two ways to solve the same problem.',
  ],
  [
    'oVvexM9o',
    'Between the stacks for one more reference before the presentation.',
  ],
  [
    'y-xewfWa',
    'A weekend match and a welcome bit of fresh air. يعطيكن العافية يا شباب.',
  ],
] as const;
// Filenames identify the inspected subject. A missing image falls back to text.
export const shopPhotos = [
  [
    '-yXhVwPM',
    'Paper Trail',
    'Stationery',
    'Notebooks, art supplies and presentation materials.',
  ],
  [
    '4od3oE4i',
    'Margin Notes',
    'Stationery',
    'A small shop for reading journals, cards and craft paper.',
  ],
  [
    'eLugyoU6',
    'Courtyard Grill',
    'Food',
    'Sandwiches and quick lunches for a long campus day.',
  ],
  [
    'fqD6rTTm',
    'Between Classes',
    'Coffee',
    'Iced drinks and pastries for a short afternoon break.',
  ],
  [
    'zI_BaB3y',
    'Cedar Crumb',
    'Coffee',
    'Coffee and croissants for an early study session.',
  ],
] as const;

export async function mediaInventory(root: string) {
  const avatars = new Map<string, Buffer>();
  const images = new Map<string, Awaited<ReturnType<typeof normalizeImage>>>();
  const seen = new Set<string>();
  let files = 0;
  for (const folder of ['avatars', 'community', 'marketplace']) {
    for (const name of (await readdir(join(root, folder))).sort()) {
      const extension = /\.(jpe?g|png|webp)$/i.exec(name)?.[1]?.toLowerCase();
      if (!extension) continue;
      const prefix =
        folder === 'avatars' ? name.split('.')[0]! : name.slice(0, 8);
      if (
        (folder === 'community' && !photos.some(([id]) => id === prefix)) ||
        (folder === 'marketplace' && !shopPhotos.some(([id]) => id === prefix))
      )
        continue;
      const path = join(root, folder, name);
      requireExpo(
        (await stat(path)).size <= 8_000_000,
        'A supplied image exceeds the existing upload limit.',
      );
      const bytes = await readFile(path);
      files++;
      const type = extension === 'jpg' ? 'image/jpeg' : 'image/' + extension;
      const normalized = await normalizeImage(bytes, type);
      const hash = digest(normalized.original);
      if (seen.has(hash)) continue;
      seen.add(hash);
      if (folder === 'avatars')
        avatars.set(prefix, await normalizeAvatar(normalized.original));
      else images.set(prefix, normalized);
    }
  }
  return { avatars, images, files, unique: seen.size };
}

export async function reserveManaged(
  db: PoolClient,
  owner: string | null,
  purpose: 'avatar' | 'marketplace',
  ref: string,
  bytes: Buffer,
) {
  const id = expoId('object/' + ref);
  await db.query(
    "INSERT INTO public.media_object(id,owner_id,purpose,media_type,size_bytes,sha256) VALUES($1,$2,$3,'image/webp',$4,$5) ON CONFLICT(id) DO NOTHING",
    [id, owner, purpose, bytes.length, digest(bytes)],
  );
  const result = await db.query(
    "SELECT 1 FROM public.media_object WHERE id=$1 AND owner_id IS NOT DISTINCT FROM $2 AND purpose=$3 AND media_type='image/webp' AND size_bytes=$4 AND sha256=$5 AND state='staged' FOR UPDATE",
    [id, owner, purpose, bytes.length, digest(bytes)],
  );
  requireExpo(
    result.rowCount,
    'An existing managed media reservation differs from the Expo plan.',
  );
  return { id, upload: { key: 'managed/' + id, bytes, owner, reference: ref } };
}

export async function reserveCommunity(
  db: PoolClient,
  ref: string,
  owner: string,
  image: {
    width: number;
    height: number;
    original: Buffer;
    thumbnail: Buffer;
  },
) {
  const id = expoId('object/' + ref);
  await db.query(
    "INSERT INTO public.community_media(id,owner_id,provider,width,height) VALUES($1,$2,'r2',$3,$4) ON CONFLICT(id) DO NOTHING",
    [id, owner, image.width, image.height],
  );
  const result = await db.query(
    "SELECT 1 FROM public.community_media WHERE id=$1 AND owner_id=$2 AND provider='r2' AND entry_id IS NULL AND chat_message_id IS NULL AND chat_group_id IS NULL AND width=$3 AND height=$4 FOR UPDATE",
    [id, owner, image.width, image.height],
  );
  requireExpo(
    result.rowCount,
    'An existing Community media reservation differs from the Expo plan.',
  );
  const uploads = [
    {
      key: 'community/' + id + '/image.webp',
      bytes: image.original,
      owner,
      reference: ref,
    },
    {
      key: 'community/' + id + '/preview.webp',
      bytes: image.thumbnail,
      owner,
      reference: ref,
    },
  ];
  return { id, uploads };
}

export async function uploadImages(storage: SeedStorage, uploads: Upload[]) {
  let written = 0;
  for (let i = 0; i < uploads.length; i += 4) {
    const results = await Promise.allSettled(
      uploads.slice(i, i + 4).map(async ({ key, bytes }) => {
        if (await storage.hasDownloadObject(key)) {
          requireExpo(
            digest(await storage.get(key)) === digest(bytes),
            'An existing R2 object differs from the Expo checksum.',
          );
        } else {
          await storage.put(key, bytes, 'image/webp');
          written++;
        }
      }),
    );
    const failed = results.find((result) => result.status === 'rejected');
    if (failed?.status === 'rejected') throw failed.reason;
  }
  return written;
}

export async function attachManaged(
  db: PoolClient,
  id: string,
  purpose: 'avatar' | 'marketplace',
  owner: string | null,
) {
  // Attach uses only the transaction's row and does not issue external requests.
  const { rowCount } = await db.query(
    "UPDATE public.media_object SET state='attached' WHERE id=$1 AND purpose=$2 AND owner_id IS NOT DISTINCT FROM $3 AND state='staged'",
    [id, purpose, owner],
  );
  requireExpo(rowCount, 'A managed media reservation is no longer available.');
}
