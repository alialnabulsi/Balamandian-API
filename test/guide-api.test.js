import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { GuideCursors } from '../dist/modules/guide/guide.cursors.js';
import { GuideService } from '../dist/modules/guide/guide.service.js';
import { createGuideRouter } from '../dist/modules/guide/guide.routes.js';
import {
  guideId,
  guideLocale,
  guideQuery,
  guideSearchQuery,
} from '../dist/modules/guide/guide.validators.js';
import { guideVisibleText } from '../dist/modules/guide/guide-markdown.js';
import { createApp } from '../dist/app.js';

test('Guide query and UUID validation follows the supported wire fields', () => {
  const id = randomUUID();
  assert.equal(guideId(id.toUpperCase()), id);
  assert.equal(guideLocale(undefined), 'en');
  assert.equal(guideLocale('ar'), 'ar');
  assert.equal(guideSearchQuery('  library  '), 'library');
  for (const run of [
    () => guideId('bad'),
    () => guideLocale('fr'),
    () => guideQuery({ limit: '50' }, ['locale']),
    () => guideQuery({ locale: ['en', 'ar'] }, ['locale']),
    () => guideSearchQuery(' '),
    () => guideSearchQuery('a'.repeat(501)),
    () => guideSearchQuery('\ud800'),
    () => guideSearchQuery('\0'),
  ])
    assert.throws(
      run,
      (error) => error.status === 400 && error.code === 'INVALID_REQUEST',
    );
});

test('opaque cursors authenticate positions, owner, endpoint and filters', () => {
  const codec = new GuideCursors(Buffer.alloc(32, 7));
  const owner = randomUUID();
  const articleId = randomUUID();
  const context = { scope: 'section', owner, filters: [randomUUID(), 'en'] };
  const position = { articleId, version: 8 };
  const token = codec.encode(context, position);
  assert.deepEqual(codec.decode(token, context), position);
  assert.equal(codec.decode(undefined, context), null);
  assert.equal(token.includes(articleId), false);
  const altered =
    token.slice(0, 40) + (token[40] === 'A' ? 'B' : 'A') + token.slice(41);
  for (const [value, ctx] of [
    [altered, context],
    ['', context],
    ['garbage', context],
    [token, { ...context, owner: randomUUID() }],
    [token, { ...context, scope: 'search' }],
    [token, { ...context, filters: [context.filters[0], 'ar'] }],
    [token, { ...context, filters: [randomUUID(), 'en'] }],
  ])
    assert.throws(
      () => codec.decode(value, ctx),
      (error) => error.code === 'INVALID_REQUEST',
    );
  const bookmarks = { scope: 'bookmarks', owner, filters: [] };
  const precise = { articleId, savedAt: '2026-11-28T12:00:00.123456Z' };
  assert.deepEqual(
    codec.decode(codec.encode(bookmarks, precise), bookmarks),
    precise,
  );
  assert.throws(
    () => new GuideCursors().decode(token, context),
    /Invalid Guide request/,
  );
});

test('service paginates lookahead rows without exposing cursor positions or ranks', async () => {
  const owner = randomUUID();
  const rows = Array.from({ length: 21 }, (_, i) => ({
    item: { articleId: randomUUID(), title: String(i) },
    position: { articleId: randomUUID(), rank: 0.1 },
  }));
  const service = new GuideService(
    { search: async () => rows },
    new GuideCursors(),
  );
  const page = await service.search(owner, 'test', 'en');
  assert.equal(page.items.length, 20);
  assert.ok(page.nextCursor);
  assert.ok(
    page.items.every(
      (item) =>
        !Object.hasOwn(item, 'position') && !Object.hasOwn(item, 'rank'),
    ),
  );
  assert.throws(() =>
    new GuideCursors().decode(page.nextCursor, {
      scope: 'search',
      owner,
      filters: ['test', 'en'],
    }),
  );
});

test('real router inherits authentication and safe errors from existing composition', async (t) => {
  const owner = randomUUID();
  const expected = [
    {
      sectionId: randomUUID(),
      slug: 'sample',
      label: 'Sample',
      hasChildren: false,
    },
  ];
  const service = new GuideService(
    {
      roots: async () => expected,
      article: async () => undefined,
      saveBookmark: async () => false,
      removeBookmark: async () => {},
    },
    new GuideCursors(),
  );
  const app = createApp(
    { authenticate: async () => ({ user: { id: owner } }) },
    {},
    undefined,
    undefined,
    undefined,
    undefined,
    { guide: createGuideRouter(service) },
  );
  const server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  );
  const origin = `http://127.0.0.1:${server.address().port}`;
  const headers = { Authorization: `Bearer ${'a'.repeat(43)}` };
  assert.equal((await globalThis.fetch(origin + '/health')).status, 200);
  assert.equal(
    (await globalThis.fetch(origin + '/api/v1/ai/conversations')).status,
    404,
  );
  const unauth = await globalThis.fetch(origin + '/api/v1/guide/sections');
  assert.equal(unauth.status, 401);
  assert.equal(unauth.headers.get('www-authenticate'), 'Bearer');
  const root = await globalThis.fetch(origin + '/api/v1/guide/sections', {
    headers,
  });
  assert.deepEqual(await root.json(), { data: expected });
  assert.equal(root.headers.get('cache-control'), 'no-store');
  assert.equal(root.headers.get('etag'), null);
  for (const path of [
    '/sections?locale=en&locale=ar',
    '/sections?userId=' + owner,
    '/sections?locale=%FF',
    '/articles/%FF',
    '/search?q=%00',
    '/search?q=ok&limit=50',
  ]) {
    const response = await globalThis.fetch(origin + '/api/v1/guide' + path, {
      headers,
    });
    assert.equal(response.status, 400, path);
    assert.equal((await response.json()).error.code, 'INVALID_REQUEST');
  }
  const missing = await globalThis.fetch(
    origin + '/api/v1/guide/articles/' + randomUUID(),
    { headers },
  );
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error.code, 'ARTICLE_NOT_FOUND');
  const body = await globalThis.fetch(
    origin + '/api/v1/guide/bookmarks/' + randomUUID(),
    {
      method: 'PUT',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: '{}',
    },
  );
  assert.equal(body.status, 400);
  const del = await globalThis.fetch(
    origin + '/api/v1/guide/bookmarks/' + randomUUID(),
    { method: 'DELETE', headers },
  );
  assert.equal(del.status, 204);
  assert.equal(await del.text(), '');
  t.mock.method(globalThis.console, 'error', () => {});
  service.repository.roots = async () => {
    throw new Error('private database stack or credential');
  };
  const failure = await globalThis.fetch(origin + '/api/v1/guide/sections', {
    headers,
  });
  assert.equal(failure.status, 500);
  assert.deepEqual(await failure.json(), {
    error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred.' },
  });
});

test('server wires only its assigned Guide composition slot; shared article ref is reused', async () => {
  const server = await readFile('src/server.ts', 'utf8');
  assert.match(server, /guide: createGuideDependencies\(pool\)\.router/);
  assert.match(server, /\/\/ AI Assistant composition slot\./);
  const types = await readFile('src/modules/guide/guide.types.ts', 'utf8');
  assert.match(types, /extends GuideArticleRef/);
});

test('existing importer projection supports representative Guide Markdown without changes', () => {
  const markdown =
    '## Registration\n\n1. **Visit** [Student Services](https://www.balamand.edu.lb/hidden-target).\n\n> Ask about `SIS` and التَّسْجِيل.\n';
  const visible = guideVisibleText(markdown);
  assert.match(visible, /Registration Visit Student Services/);
  assert.match(visible, /SIS/);
  assert.match(visible, /التَّسْجِيل/);
  assert.doesNotMatch(visible, /hidden-target|https:\/\//);
});
