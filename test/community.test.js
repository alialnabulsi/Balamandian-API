import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import test from 'node:test';
import sharp from 'sharp';
import { rank } from '../dist/modules/community/community.feed.js';
import { normalizeImage } from '../dist/modules/community/community.media.js';

const candidate = (id, author, patch = {}) => ({
  id,
  author_id: author,
  hours: 12,
  follows: false,
  seen: false,
  likes: 0,
  comments: 0,
  affinity: 0,
  ...patch,
});

test('ranking changes with follow, personal affinity and viewing signals', () => {
  const options = [candidate('a', 'one'), candidate('b', 'two')];
  assert.deepEqual(rank(options), ['a', 'b']);
  assert.deepEqual(
    rank([options[0], candidate('b', 'two', { follows: true, affinity: 2 })]),
    ['b', 'a'],
  );
  assert.deepEqual(rank([candidate('a', 'one', { seen: true }), options[1]]), [
    'b',
    'a',
  ]);
});

test('author diversity breaks clusters without dropping candidates', () => {
  const candidates = [
    candidate('a', 'one', { hours: 1 }),
    candidate('b', 'one', { hours: 2 }),
    candidate('c', 'two', { hours: 5 }),
    candidate('d', 'three', { hours: 10 }),
  ];
  assert.deepEqual(rank(candidates), ['a', 'c', 'd', 'b']);
});

test('community images become bounded WebP derivatives and reject mislabeled data', async () => {
  const png = await sharp({
    create: { width: 1800, height: 900, channels: 3, background: 'navy' },
  })
    .png()
    .toBuffer();
  const image = await normalizeImage(png, 'image/png');
  assert.equal(image.width, 1600);
  assert.equal(image.height, 800);
  assert.equal((await sharp(image.original).metadata()).format, 'webp');
  assert.equal((await sharp(image.thumbnail).metadata()).width, 480);
  await assert.rejects(normalizeImage(png, 'image/jpeg'), {
    code: 'INVALID_IMAGE',
  });
  await assert.rejects(normalizeImage(Buffer.from('invalid'), 'image/png'), {
    code: 'INVALID_IMAGE',
  });
});
