import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import express from 'express';
import { createApp } from '../dist/app.js';

for (const feature of ['guide', 'ai']) {
  test(`${feature} mounts independently behind existing session authentication`, async (t) => {
    const router = express.Router();
    router.get('/test', (_request, response) =>
      response.json({ data: response.locals.auth.user.id }),
    );
    const auth = { authenticate: async () => ({ user: { id: 'test-owner' } }) };
    const server = createServer(
      createApp(auth, {}, undefined, undefined, undefined, undefined, {
        [feature]: router,
      }),
    );
    const listening = once(server, 'listening');
    server.listen(0, '127.0.0.1');
    t.after(
      () =>
        new Promise((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        ),
    );
    await listening;
    const origin = `http://127.0.0.1:${server.address().port}`;
    assert.equal((await globalThis.fetch(`${origin}/health`)).status, 200);
    const url = `${origin}/api/v1/${feature}/test`;
    assert.equal((await globalThis.fetch(url)).status, 401);
    const response = await globalThis.fetch(url, {
      headers: { Authorization: `Bearer ${'a'.repeat(43)}` },
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { data: 'test-owner' });
    const absent = feature === 'guide' ? 'ai' : 'guide';
    assert.equal(
      (await globalThis.fetch(`${origin}/api/v1/${absent}/test`)).status,
      404,
    );
  });
}
