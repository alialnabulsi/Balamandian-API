import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import process from 'node:process';
import test from 'node:test';
import { createApp } from '../../dist/app.js';
import { readDatabaseConfig } from '../../dist/config/database.js';
import {
  createDatabasePool,
  verifyDatabase,
} from '../../dist/shared/database/pool.js';
import { runMigrations } from '../../dist/shared/database/migrations.js';
import { AuthRepository } from '../../dist/modules/auth/auth.repository.js';
import { AuthService } from '../../dist/modules/auth/auth.service.js';
import { hashSessionToken } from '../../dist/modules/auth/auth.security.js';
import { createGuideDependencies } from '../../dist/modules/guide/guide.composition.js';
import {
  guideArticlePageSql,
  guideSearchSql,
  guideBookmarkPageSql,
} from '../../dist/modules/guide/guide.repository.js';
import { importGuideDataset } from '../../dist/modules/guide/guide-importer.js';
import { seedGuideStarter } from '../../dist/scripts/seed-guide.js';
import {
  guideDirectory,
  guideFixture,
} from '../support/guide-import-fixture.js';

function isolatedConfig() {
  const e = process.env;
  assert.match(
    e.GUIDE_API_TEST_DATABASE ?? '',
    /^balamandian_guide_api_test_[0-9a-f]{32}$/,
  );
  assert.equal(e.GUIDE_API_TEST_HOST, '127.0.0.1');
  assert.equal(e.GUIDE_API_TEST_PORT, '5432');
  return readDatabaseConfig({
    PGHOST: e.GUIDE_API_TEST_HOST,
    PGPORT: e.GUIDE_API_TEST_PORT,
    PGDATABASE: e.GUIDE_API_TEST_DATABASE,
    PGUSER: e.GUIDE_API_TEST_USER,
    PGPASSWORD: e.GUIDE_API_TEST_PASSWORD,
  });
}

test(
  'Guide API isolated PostgreSQL and real-session integration',
  { skip: !process.env.GUIDE_API_TEST_DATABASE },
  async (t) => {
    const config = isolatedConfig();
    const pool = createDatabasePool(config);
    t.after(() => pool.end());
    await verifyDatabase(pool);
    const target = (
      await pool.query(
        'SELECT current_database() AS database,host(inet_server_addr()) AS address,inet_server_port() AS port',
      )
    ).rows[0];
    assert.equal(target.database, config.database);
    assert.equal(target.address, '127.0.0.1');
    assert.equal(target.port, 5432);
    assert.equal(
      (
        await pool.query(
          "SELECT count(*)::int AS n FROM pg_tables WHERE schemaname='public'",
        )
      ).rows[0].n,
      0,
    );
    t.diagnostic(
      `Verified empty isolated PostgreSQL 18 target ${target.database} at ${target.address}:${target.port}.`,
    );
    assert.equal((await runMigrations(pool)).length, 21);
    assert.equal(await seedGuideStarter(pool), 8);

    async function account() {
      const id = (
        await pool.query(
          "INSERT INTO public.app_user(sis_user_id,institutional_email,email_verified_at) VALUES($1,'synthetic@example.invalid',CURRENT_TIMESTAMP) RETURNING id",
          [randomUUID()],
        )
      ).rows[0].id;
      const token = randomBytes(32).toString('base64url');
      const sessionId = (
        await pool.query(
          "INSERT INTO public.app_session(user_id,token_hash,expires_at) VALUES($1,$2,CURRENT_TIMESTAMP+interval '1 day') RETURNING id",
          [id, hashSessionToken(token)],
        )
      ).rows[0].id;
      return { id, token, sessionId };
    }
    const first = await account();
    const second = await account();
    const revoked = await account();
    const expiredSession = await account();
    await pool.query(
      "UPDATE public.app_session SET created_at=CURRENT_TIMESTAMP-interval '2 days',expires_at=CURRENT_TIMESTAMP-interval '1 day' WHERE id=$1",
      [expiredSession.sessionId],
    );
    await pool.query(
      'UPDATE public.app_session SET revoked_at=CURRENT_TIMESTAMP WHERE id=$1',
      [revoked.sessionId],
    );
    const forbiddenExternal = () => {
      throw new Error(
        'No external identity, email or AI call is allowed in Guide tests',
      );
    };
    const auth = new AuthService(
      new AuthRepository(pool),
      { verify: forbiddenExternal },
      { sendOtp: forbiddenExternal },
      { otpSecret: 'a'.repeat(64), sessionLifetimeSeconds: 3600 },
    );
    const guide = createGuideDependencies(pool);
    const server = createServer(
      createApp(auth, {}, undefined, undefined, undefined, undefined, {
        guide: guide.router,
      }),
    );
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
    const examples = {};
    async function request(path, { method = 'GET', user = first, body } = {}) {
      const response = await globalThis.fetch(origin + '/api/v1/guide' + path, {
        method,
        headers: user
          ? {
              Authorization: `Bearer ${user.token}`,
              ...(body ? { 'Content-Type': 'application/json' } : {}),
            }
          : {},
        ...(body ? { body } : {}),
      });
      const text = await response.text();
      return {
        status: response.status,
        body: text ? JSON.parse(text) : null,
        cacheControl: response.headers.get('cache-control'),
      };
    }
    async function data(path, options) {
      const r = await request(path, options);
      assert.equal(r.status, 200, JSON.stringify(r));
      return r.body.data;
    }
    async function invalid(path, options) {
      const r = await request(path, options);
      assert.equal(r.status, 400, path);
      assert.equal(r.body.error.code, 'INVALID_REQUEST');
    }
    async function allPages(makePath, select) {
      const result = [];
      let cursor;
      const seen = new Set();
      do {
        const page = select(await data(makePath(cursor)));
        assert.ok(page.items.length <= 20);
        result.push(...page.items);
        cursor = page.nextCursor;
        if (cursor) {
          assert.ok(!seen.has(cursor));
          seen.add(cursor);
          assert.ok(seen.size < 20);
        }
      } while (cursor);
      assert.equal(new Set(result.map((a) => a.articleId)).size, result.length);
      return result;
    }
    const starter = JSON.parse(
      await readFile('data/guide/manifest.json', 'utf8'),
    );
    const en = starter.articles.find((a) => a.slug === 'academic-calendar');
    const ar = starter.articles.find((a) => a.slug === 'academic-calendar-ar');
    const library = starter.sections.find((s) => s.slug === 'library');
    const libraryServices = starter.sections.find(
      (s) => s.slug === 'library-services',
    );

    await t.test(
      'all seven endpoints require the existing bearer session; composition and no-store stay intact',
      async () => {
        for (const [method, path] of [
          ['GET', '/sections'],
          ['GET', '/sections/' + library.id],
          ['GET', '/articles/' + en.id],
          ['GET', '/search?q=library'],
          ['GET', '/bookmarks'],
          ['PUT', '/bookmarks/' + en.id],
          ['DELETE', '/bookmarks/' + en.id],
        ]) {
          assert.equal(
            (await request(path, { method, user: null })).status,
            401,
          );
        }
        assert.equal(
          (await request('/sections', { user: revoked })).status,
          401,
        );
        assert.equal(
          (await request('/sections', { user: expiredSession })).status,
          401,
        );
        assert.equal((await globalThis.fetch(origin + '/health')).status, 200);
        assert.equal(
          (await globalThis.fetch(origin + '/api/v1/ai/conversations')).status,
          404,
        );
        const authenticated = await request('/sections');
        assert.equal(authenticated.status, 200);
        assert.equal(authenticated.cacheControl, 'no-store');
        examples.sections = authenticated;
        examples.sectionsArabic = await request('/sections?locale=ar');
      },
    );
    await t.test(
      'roots, localized labels, immediate children and breadcrumbs match the section graph',
      async () => {
        const roots = await data('/sections');
        assert.deepEqual(
          roots.map((s) => s.slug),
          ['academics', 'student-services', 'library'],
        );
        assert.equal(roots.find((s) => s.slug === 'library').hasChildren, true);
        const arabic = await data('/sections?locale=ar');
        assert.equal(arabic[0].label, starter.sections[0].labels.ar);
        assert.equal(library.id, '1321750c-7367-4515-89b5-55a9f701691f');
        assert.equal(
          libraryServices.id,
          '4b38031e-18bc-4008-bca6-868d22a23d84',
        );
        const root = await data('/sections/' + library.id + '?locale=ar');
        assert.equal(root.section.sectionId, library.id);
        assert.deepEqual(
          root.breadcrumb.map((s) => s.sectionId),
          [library.id],
        );
        assert.deepEqual(
          root.subsections.map((s) => s.sectionId),
          [libraryServices.id],
        );
        assert.deepEqual(root.articles, { items: [], nextCursor: null });
        const child = await data('/sections/' + libraryServices.id);
        assert.equal(child.section.sectionId, libraryServices.id);
        assert.deepEqual(child.subsections, []);
        assert.deepEqual(
          child.breadcrumb.map((s) => s.sectionId),
          [library.id, libraryServices.id],
        );
        assert.equal(child.articles.items.length, 2);
        assert.equal(child.articles.nextCursor, null);
        assert.ok(
          child.articles.items.every(
            (a) => !('markdown' in a) && !('sources' in a),
          ),
        );
        examples.section = await request(
          '/sections/' + library.id + '?locale=en',
        );
        assert.equal(examples.section.body.data.section.sectionId, library.id);
        examples.sectionChild = await request(
          '/sections/' + libraryServices.id,
        );
        const acadArabic = await data(
          '/sections/' + en.sectionId + '?locale=ar',
        );
        assert.deepEqual(
          acadArabic.articles.items.map((a) => a.articleId),
          [ar.id],
        );
      },
    );
    await t.test(
      'details carry current Markdown, exact immutable sources and null applicability fields',
      async () => {
        const article = await data('/articles/' + en.id.toUpperCase());
        assert.equal(article.articleId, en.id);
        assert.equal(article.version, 1);
        assert.equal(
          article.markdown,
          (
            await readFile('data/guide/articles/academic-calendar.md', 'utf8')
          ).replace(/\r\n?/g, '\n'),
        );
        assert.deepEqual(
          article.sources,
          en.sources
            .toSorted((a, b) => (a.key < b.key ? -1 : 1))
            .map((s) => ({ ...s, locator: null })),
        );
        assert.equal(article.academicYear, null);
        assert.equal(article.validFrom, null);
        assert.equal(article.validUntil, null);
        assert.equal(article.verifiedOn, en.verifiedOn);
        assert.deepEqual(
          Object.keys(article).sort(),
          [
            'articleId',
            'version',
            'title',
            'slug',
            'sectionId',
            'summary',
            'locale',
            'tags',
            'verifiedOn',
            'markdown',
            'sources',
            'academicYear',
            'validFrom',
            'validUntil',
          ].sort(),
        );
        examples.article = await request('/articles/' + en.id);
        examples.articleArabic = await request('/articles/' + ar.id);
        const unknown = await request('/articles/' + randomUUID());
        assert.equal(unknown.status, 404);
        assert.equal(unknown.body.error.code, 'ARTICLE_NOT_FOUND');
        const missingSection = await request('/sections/' + randomUUID());
        assert.equal(missingSection.status, 404);
        assert.equal(missingSection.body.error.code, 'SECTION_NOT_FOUND');
      },
    );
    await t.test(
      'English and Arabic starter search and ordinary bookmark responses follow the wire contract',
      async () => {
        const english = await data('/search?q=calendar&locale=en');
        assert.ok(english.items.some((a) => a.articleId === en.id));
        assert.ok(
          english.items.every(
            (a) =>
              a.locale === 'en' &&
              !('markdown' in a) &&
              !('sources' in a) &&
              !('rank' in a),
          ),
        );
        const arabic = await data(
          '/search?q=' + encodeURIComponent('التقويم') + '&locale=ar',
        );
        assert.ok(arabic.items.some((a) => a.articleId === ar.id));
        assert.ok(arabic.items.every((a) => a.locale === 'ar'));
        examples.search = await request('/search?q=calendar&locale=en');
        examples.searchArabic = await request(
          '/search?q=' + encodeURIComponent('التقويم') + '&locale=ar',
        );
        examples.saveBookmark = await request('/bookmarks/' + en.id, {
          method: 'PUT',
        });
        assert.equal(examples.saveBookmark.status, 204);
        assert.equal(examples.saveBookmark.body, null);
        assert.equal(
          (await request('/bookmarks/' + en.id, { method: 'PUT' })).status,
          204,
        );
        examples.bookmarks = await request('/bookmarks');
        assert.equal(examples.bookmarks.body.data.items.length, 1);
        assert.equal(
          (await data('/bookmarks', { user: second })).items.length,
          0,
        );
        examples.removeBookmark = await request('/bookmarks/' + en.id, {
          method: 'DELETE',
        });
        assert.equal(examples.removeBookmark.status, 204);
        assert.equal(examples.removeBookmark.body, null);
      },
    );
    await t.test(
      'importing all expanded drafts in isolation preserves exactly the eight starter publications',
      async () => {
        const before = (
          await pool.query(
            'SELECT article_id,version,record_hash FROM public.guide_published_article ORDER BY article_id',
          )
        ).rows;
        const result = await importGuideDataset(
          pool,
          'data/guide/production/manifest.json',
        );
        assert.equal(result.insertedRevisions, 64);
        assert.deepEqual(
          (
            await pool.query(
              'SELECT article_id,version,record_hash FROM public.guide_published_article ORDER BY article_id',
            )
          ).rows,
          before,
        );
        const production = JSON.parse(
          await readFile('data/guide/production/manifest.json', 'utf8'),
        );
        for (const a of production.articles.filter((a) => a.version === 1))
          assert.equal((await request('/articles/' + a.id)).status, 404);
        assert.equal((await data('/articles/' + en.id)).version, 1);
        assert.equal((await data('/sections')).length, 8);
        const libraryAfter = await data('/sections/' + libraryServices.id);
        assert.equal(libraryAfter.articles.items.length, 2);
      },
    );

    const root = {
      id: randomUUID(),
      slug: 'api-synthetic-root',
      parentId: null,
      labels: { en: 'Synthetic API section' },
      sortOrder: 100,
    };
    const child = {
      id: randomUUID(),
      slug: 'api-synthetic-child',
      parentId: root.id,
      labels: { en: 'Synthetic child', ar: 'قسم تجريبي' },
      sortOrder: 10,
    };
    const leaf = {
      id: randomUUID(),
      slug: 'api-synthetic-leaf',
      parentId: child.id,
      labels: { en: 'Synthetic leaf' },
      sortOrder: 10,
    };
    const manifest = {
      schemaVersion: 1,
      sections: [
        root,
        child,
        leaf,
        {
          id: randomUUID(),
          slug: 'api-synthetic-sibling',
          parentId: root.id,
          labels: { en: 'Synthetic sibling' },
          sortOrder: 10,
        },
      ],
      articles: [],
    };
    const markdowns = new Map();
    function add(
      slug,
      title,
      body,
      { locale = 'en', publication = 'published', ...rest } = {},
    ) {
      const a = {
        ...guideFixture(publication).articles[0],
        id: randomUUID(),
        slug,
        sectionId: root.id,
        locale,
        title,
        translationKey: slug,
        markdownPath: 'articles/' + slug + '.md',
        tags: ['paginationprobe'],
        ...rest,
      };
      manifest.articles.push(a);
      markdowns.set(a.markdownPath, body);
      return a;
    }
    const ties = Array.from({ length: 45 }, (_, i) =>
      add(
        'api-tie-' + i,
        'Tie title',
        '## Guide help\n\npaginationprobe course help.\n',
      ),
    );
    const ranked = add(
      'api-ranking',
      'paginationprobe paginationprobe',
      '## Guide help\n\npaginationprobe course help.\n',
    );
    const formatted = add(
      'api-formatting',
      'Formatting sample',
      '## Help\n\n**formatprobe** [support](https://www.balamand.edu.lb/hiddenurlprobe) and `SIS`.\n',
      { tags: ['formatprobe'] },
    );
    const arabic = add(
      'api-arabic',
      'دليل الكتب',
      '## قراءة\n\nكِتَاب تَجْرِيبِيّ مَكْتَبَة.\n',
      { locale: 'ar', tags: ['كتاب'] },
    );
    const draft = add(
      'api-draft',
      'Hidden draft',
      'hiddenprobe paginationprobe draft.\n',
      { publication: 'draft' },
    );
    const future = add(
      'api-future',
      'Hidden future',
      'hiddenprobe paginationprobe future.\n',
      { validFrom: '9998-01-01T00:00:00Z' },
    );
    const expired = add(
      'api-expired',
      'Hidden expired',
      'hiddenprobe paginationprobe expired.\n',
      { validUntil: '2001-01-01T00:00:00Z' },
    );
    const withdrawn = add(
      'api-withdrawn',
      'Hidden withdrawn',
      'hiddenprobe paginationprobe withdrawn.\n',
    );
    const fixture = await guideDirectory(t, manifest);
    for (const [path, text] of markdowns)
      await writeFile(join(fixture.directory, path), text);

    await t.test(
      'synthetic importer publications drive the API; drafts and inactive directives stay hidden',
      async () => {
        await importGuideDataset(pool, fixture.path);
        await fixture.save({
          ...manifest,
          articles: [{ ...withdrawn, version: 2, publication: 'unpublished' }],
        });
        await importGuideDataset(pool, fixture.path);
        for (const a of [draft, future, expired, withdrawn]) {
          const r = await request('/articles/' + a.id);
          assert.equal(r.status, 404);
          assert.equal(r.body.error.code, 'ARTICLE_NOT_FOUND');
          assert.equal(
            (await request('/bookmarks/' + a.id, { method: 'PUT' })).status,
            404,
          );
        }
        assert.deepEqual((await data('/search?q=hiddenprobe')).items, []);
        const fallback = await data('/sections/' + root.id + '?locale=ar');
        assert.equal(fallback.section.label, root.labels.en);
        const chain = await data('/sections/' + leaf.id + '?locale=ar');
        assert.deepEqual(
          chain.breadcrumb.map((s) => s.sectionId),
          [root.id, child.id, leaf.id],
        );
        assert.equal(chain.section.label, leaf.labels.en);
        assert.deepEqual(
          (await data('/sections/' + root.id)).subsections.map(
            (s) => s.sectionId,
          ),
          [child.id, manifest.sections[3].id].sort(),
        );
      },
    );
    await t.test(
      'section pages use stable title/UUID keysets and reject incompatible or modified cursors',
      async () => {
        const firstPage = await data('/sections/' + root.id);
        assert.equal(firstPage.articles.items.length, 20);
        const token = firstPage.articles.nextCursor;
        assert.ok(token);
        const actual = await allPages(
          (cursor) =>
            '/sections/' +
            root.id +
            (cursor ? '?articleCursor=' + encodeURIComponent(cursor) : ''),
          (r) => r.articles,
        );
        const expected = (
          await pool.query(
            "SELECT article_id FROM public.guide_published_article WHERE section_id=$1 AND locale='en' ORDER BY title,article_id",
            [root.id],
          )
        ).rows.map((r) => r.article_id);
        assert.deepEqual(
          actual.map((a) => a.articleId),
          expected,
        );
        assert.equal(actual.length, 47);
        await invalid(
          '/sections/' + root.id + '?locale=ar&articleCursor=' + token,
        );
        await invalid('/sections/' + child.id + '?articleCursor=' + token);
        await invalid('/sections/' + root.id + '?articleCursor=' + token, {
          user: second,
        });
        await invalid('/search?q=paginationprobe&cursor=' + token);
        await invalid(
          '/sections/' +
            root.id +
            '?articleCursor=' +
            token.slice(0, 35) +
            (token[35] === 'A' ? 'B' : 'A') +
            token.slice(36),
        );
        assert.ok(
          actual.every(
            (a) =>
              !('markdown' in a) && !('sources' in a) && !('position' in a),
          ),
        );
      },
    );
    await t.test(
      'English ranking, ties, filter binding and Markdown search projection are correct',
      async () => {
        const firstPage = await data('/search?q=paginationprobe&locale=en');
        assert.equal(firstPage.items[0].articleId, ranked.id);
        const actual = await allPages(
          (cursor) =>
            '/search?q=paginationprobe&locale=en' +
            (cursor ? '&cursor=' + cursor : ''),
          (r) => r,
        );
        assert.equal(actual.length, 46);
        assert.deepEqual(
          actual.slice(1).map((a) => a.articleId),
          ties.map((a) => a.id).sort(),
        );
        assert.ok(
          actual.every(
            (a) =>
              a.locale === 'en' &&
              typeof a.excerpt === 'string' &&
              !('rank' in a) &&
              !('markdown' in a) &&
              !('sources' in a),
          ),
        );
        await invalid(
          '/search?q=other&locale=en&cursor=' + firstPage.nextCursor,
        );
        await invalid(
          '/search?q=paginationprobe&locale=ar&cursor=' + firstPage.nextCursor,
        );
        await invalid(
          '/search?q=paginationprobe&locale=en&cursor=' + firstPage.nextCursor,
          { user: second },
        );
        assert.deepEqual(
          (await data('/search?q=formatprobe')).items.map((a) => a.articleId),
          [formatted.id],
        );
        assert.deepEqual((await data('/search?q=hiddenurlprobe')).items, []);
      },
    );
    await t.test(
      'Arabic diacritics and tatweel normalize; unusual terms remain safe and locale-scoped',
      async () => {
        for (const q of ['كتاب', 'كِتَاب', 'كـِتَاب']) {
          const result = await data(
            '/search?locale=ar&q=' + encodeURIComponent(q),
          );
          assert.ok(result.items.some((a) => a.articleId === arabic.id));
          assert.ok(result.items.every((a) => a.locale === 'ar'));
        }
        for (const q of ['the', '"', '---', '😀', "' OR 1=1 --"]) {
          const result = await data('/search?q=' + encodeURIComponent(q));
          assert.ok(result.items.every((a) => a.locale === 'en'));
        }
        assert.equal(
          (await pool.query('SELECT count(*)::int AS n FROM public.app_user'))
            .rows[0].n,
          4,
        );
        for (const path of [
          '/search',
          '/search?q=',
          '/search?q=%20',
          '/search?q=%00',
          '/search?q=a&q=b',
          '/search?locale=fr&q=test',
          '/search?q=' + 'a'.repeat(501),
          '/articles/not-uuid',
          '/sections/not-uuid',
          '/articles/' + en.id + '?rev=1',
          '/sections?limit=50',
          '/bookmarks?userId=' + second.id,
          '/bookmarks?locale=en',
        ])
          await invalid(path);
      },
    );
    await t.test(
      'bookmarks are idempotent, persistent and account-specific, with microsecond-safe pagination',
      async () => {
        const ids = [...ties.map((a) => a.id), arabic.id];
        for (const id of ids)
          assert.equal(
            (await request('/bookmarks/' + id, { method: 'PUT' })).status,
            204,
          );
        assert.equal(
          (await request('/bookmarks/' + ties[0].id, { method: 'PUT' })).status,
          204,
        );
        await request('/bookmarks/' + ties[0].id, {
          method: 'DELETE',
          user: second,
        });
        assert.equal(
          (await data('/bookmarks', { user: second })).items.length,
          0,
        );
        // All saves are within one millisecond but have distinct microseconds. Include exact ties too.
        await pool.query(
          `WITH ordered AS (SELECT article_id,row_number() OVER(ORDER BY article_id) AS n FROM public.guide_bookmark WHERE user_id=$1)
      UPDATE public.guide_bookmark b SET created_at='2026-01-01T12:00:00Z'::timestamptz+((o.n/2)::int * interval '1 microsecond')
      FROM ordered o WHERE b.user_id=$1 AND b.article_id=o.article_id`,
          [first.id],
        );
        const expected = (
          await pool.query(
            'SELECT article_id FROM public.guide_bookmark WHERE user_id=$1 ORDER BY created_at DESC,article_id ASC',
            [first.id],
          )
        ).rows.map((r) => r.article_id);
        const page = await data('/bookmarks');
        assert.equal(page.items.length, 20);
        assert.ok(page.nextCursor);
        const actual = await allPages(
          (cursor) => '/bookmarks' + (cursor ? '?cursor=' + cursor : ''),
          (r) => r,
        );
        assert.deepEqual(
          actual.map((a) => a.articleId),
          expected,
        );
        assert.equal(actual.length, 46);
        assert.ok(actual.some((a) => a.locale === 'ar'));
        assert.ok(
          actual.every(
            (a) => !('savedAt' in a) && !('markdown' in a) && !('sources' in a),
          ),
        );
        await invalid('/bookmarks?cursor=' + page.nextCursor, { user: second });
        await invalid('/search?q=paginationprobe&cursor=' + page.nextCursor);
      },
    );
    await t.test(
      'bookmark identity survives revisions and publication; withdrawal hides it but deletion remains allowed',
      async () => {
        const target = ties[0];
        async function revise(article, body) {
          await writeFile(join(fixture.directory, target.markdownPath), body);
          await fixture.save({ ...manifest, articles: [article] });
          await importGuideDataset(pool, fixture.path);
        }
        await revise(
          {
            ...target,
            version: 2,
            publication: 'draft',
            title: 'Hidden draft title',
          },
          'draftonlyrevisionprobe\n',
        );
        assert.equal((await data('/articles/' + target.id)).version, 1);
        assert.deepEqual(
          (await data('/search?q=draftonlyrevisionprobe')).items,
          [],
        );
        const source = {
          key: 'uob-revised',
          url: 'https://www.balamand.edu.lb/AboutUOB/Pages/Registrar.aspx',
          label: 'Revised synthetic source',
          locator: 'Synthetic revision 3 locator',
        };
        await revise(
          {
            ...target,
            version: 3,
            title: 'Updated visible title',
            sectionId: child.id,
            sources: [
              { ...source, key: 'aa-b' },
              { ...source, key: 'a-ab' },
            ],
          },
          '## New evidence\n\nvisibleupdatedprobe\n',
        );
        const detail = await data('/articles/' + target.id);
        assert.equal(detail.version, 3);
        assert.equal(detail.sectionId, child.id);
        assert.deepEqual(detail.sources, [
          { ...source, key: 'a-ab' },
          { ...source, key: 'aa-b' },
        ]);
        const saved = await allPages(
          (cursor) => '/bookmarks' + (cursor ? '?cursor=' + cursor : ''),
          (r) => r,
        );
        assert.equal(saved.find((a) => a.articleId === target.id).version, 3);
        assert.equal(
          (
            await pool.query(
              'SELECT count(*)::int AS n FROM public.guide_article_source WHERE article_id=$1 AND version=1',
              [target.id],
            )
          ).rows[0].n,
          1,
        );
        for (const change of [
          { version: 4, publication: 'unpublished' },
          {
            version: 5,
            publication: 'published',
            validFrom: '9998-01-01T00:00:00Z',
          },
          {
            version: 6,
            publication: 'published',
            validUntil: '2001-01-01T00:00:00Z',
          },
        ]) {
          await revise(
            { ...target, ...change },
            'inactive revision evidence\n',
          );
          assert.equal((await request('/articles/' + target.id)).status, 404);
          assert.ok(
            !(
              await allPages(
                (cursor) => '/bookmarks' + (cursor ? '?cursor=' + cursor : ''),
                (r) => r,
              )
            ).some((a) => a.articleId === target.id),
          );
        }
        assert.equal(
          (
            await pool.query(
              'SELECT count(*)::int AS n FROM public.guide_bookmark WHERE user_id=$1 AND article_id=$2',
              [first.id, target.id],
            )
          ).rows[0].n,
          1,
        );
        assert.equal(
          (await request('/bookmarks/' + target.id, { method: 'PUT' })).status,
          404,
        );
        for (let n = 0; n < 2; n++)
          assert.equal(
            (await request('/bookmarks/' + target.id, { method: 'DELETE' }))
              .status,
            204,
          );
        assert.equal(
          (await request('/bookmarks/' + randomUUID(), { method: 'DELETE' }))
            .status,
          204,
        );
        assert.equal(
          (await request('/bookmarks/' + randomUUID(), { method: 'PUT' }))
            .status,
          404,
        );
      },
    );
    await t.test(
      'representative real query plans retain bounded SQL pages and use foundation search infrastructure',
      async () => {
        await pool.query('ANALYZE public.guide_article_revision');
        await pool.query('ANALYZE public.guide_article');
        await pool.query('ANALYZE public.guide_bookmark');
        const plans = {};
        const sectionAnchor = (
          await pool.query(guideArticlePageSql, [root.id, 'en', null, null, 21])
        ).rows[19];
        const searchAnchor = (
          await pool.query(guideSearchSql, [
            'en',
            'paginationprobe',
            null,
            null,
            21,
          ])
        ).rows[19];
        const bookmarkAnchor = (
          await pool.query(guideBookmarkPageSql, [first.id, null, null, 21])
        ).rows[19];
        for (const [name, sql, args] of [
          ['section', guideArticlePageSql, [root.id, 'en', null, null, 21]],
          ['search', guideSearchSql, ['en', 'paginationprobe', null, null, 21]],
          ['bookmarks', guideBookmarkPageSql, [first.id, null, null, 21]],
          [
            'section-next',
            guideArticlePageSql,
            [root.id, 'en', sectionAnchor.articleId, sectionAnchor.version, 21],
          ],
          [
            'search-next',
            guideSearchSql,
            [
              'en',
              'paginationprobe',
              searchAnchor.rank,
              searchAnchor.articleId,
              21,
            ],
          ],
          [
            'bookmarks-next',
            guideBookmarkPageSql,
            [first.id, bookmarkAnchor.savedAt, bookmarkAnchor.articleId, 21],
          ],
        ]) {
          const plan = (
            await pool.query(
              'EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) ' + sql,
              args,
            )
          ).rows[0]['QUERY PLAN'][0];
          plans[name] = plan;
          assert.equal(plan.Plan['Node Type'], 'Limit');
          assert.ok(plan.Plan['Actual Rows'] <= 21);
          assert.ok(Number.isFinite(plan['Execution Time']));
          t.diagnostic(
            `${name} query: ${plan['Execution Time']} ms; ${plan.Plan['Actual Rows']} rows (SQL limit 21).`,
          );
        }
        const index = (
          await pool.query(
            "SELECT indexdef FROM pg_indexes WHERE schemaname='public' AND indexname='guide_revision_search_idx'",
          )
        ).rows[0];
        assert.match(index.indexdef, /gin \(search_vector\)/);
        if (process.env.GUIDE_API_TEST_REPORTS === '1')
          await writeFile(
            join(tmpdir(), 'balamandian-guide-phase4-plans.json'),
            JSON.stringify(plans, null, 2),
          );
      },
    );
    if (process.env.GUIDE_API_TEST_REPORTS === '1')
      await writeFile(
        join(tmpdir(), 'balamandian-guide-phase4-examples.json'),
        JSON.stringify(examples, null, 2),
      );
  },
);
