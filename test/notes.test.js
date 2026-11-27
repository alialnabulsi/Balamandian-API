import assert from 'node:assert/strict';
import test from 'node:test';
import {
  document,
  note,
  folder,
  query,
} from '../dist/modules/notes/notes.validators.js';
const text = {
  id: 'a'.repeat(32),
  type: 'heading',
  text: 'Hello\nworld',
  bold: true,
  italic: true,
  underline: true,
};
const drawing = {
  id: 'b'.repeat(32),
  type: 'drawing',
  strokes: [
    {
      color: 2,
      width: 0.008,
      points: [
        { x: 0, y: 0.5 },
        { x: 1, y: 1 },
      ],
    },
  ],
};
test('versioned formatted document and editable normalized drawings round trip', () => {
  const d = { version: 1, blocks: [text, drawing] };
  assert.deepEqual(document(JSON.parse(JSON.stringify(d))), d);
  assert.equal(note({ title: '', document: d }, true).title, 'Untitled note');
});
test('strict document limits reject unknown keys, control text, duplicate blocks and invalid geometry', () => {
  for (const d of [
    { version: 2, blocks: [] },
    { version: 1, blocks: [{ ...text, html: '<script>' }] },
    { version: 1, blocks: [text, text] },
    { version: 1, blocks: [{ ...text, text: '\0' }] },
    { version: 1, blocks: [{ ...text, text: 'a'.repeat(50001) }] },
    {
      version: 1,
      blocks: [
        {
          ...drawing,
          strokes: [{ color: 1, width: '0.008', points: [{ x: 0, y: 0 }] }],
        },
      ],
    },
    {
      version: 1,
      blocks: [
        {
          ...drawing,
          strokes: [{ color: 1, width: 0.1, points: [{ x: 0, y: 0 }] }],
        },
      ],
    },
    {
      version: 1,
      blocks: [
        {
          ...drawing,
          strokes: [{ color: 1, width: 0.008, points: [{ x: NaN, y: 0 }] }],
        },
      ],
    },
    {
      version: 1,
      blocks: [{ id: 'c'.repeat(32), type: 'attachment', attachmentId: 'bad' }],
    },
  ])
    assert.throws(() => document(d), { code: 'VALIDATION_ERROR' });
  for (const b of [
    { revision: 1 },
    { revision: 0, title: 'x' },
    { revision: 1, title: 'x', userId: 'other' },
  ])
    assert.throws(() => note(b, false));
  assert.throws(() => folder({ name: ' ' }, true));
  assert.throws(() => query({ search: ['x'] }, true));
});
