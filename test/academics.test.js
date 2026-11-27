import { setTimeout, clearTimeout } from 'node:timers';
import { SisAdapter } from '../dist/integrations/sis/sis.adapter.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SisAcademicsAdapter,
  resultsFromGrades,
  semesterFromRow,
} from '../dist/integrations/sis/sis.academics.js';
import { planning } from '../dist/modules/scheduler/scheduler.service.js';
const grade = (extra = {}) => ({
  semester_id: 1,
  term: 'fall',
  academic_year: 2026,
  starts_on: '2026-09-01',
  ends_on: '2026-12-31',
  course_code: 'CS1',
  credits: '3',
  enrollment_status: 'completed',
  final_grade: '90',
  ...extra,
});
test('numeric SIS enrollments derive weighted results without new summary tables or publication timestamps', () => {
  const r = resultsFromGrades([
    grade(),
    grade({ course_code: 'CS2', credits: '4', final_grade: '80' }),
  ]);
  assert.equal(r.calculation, 'numeric_enrollments');
  assert.equal(r.summary.cgpa.weightedTotal, 590);
  assert.equal(r.summary.cgpa.countedCredits, 7);
  assert.equal(r.summary.cgpa.equivalent, 3.5);
  assert.equal('publishedAt' in r.summary, false);
  assert.equal(resultsFromGrades([]).summary, null);
});
test('multi-component enrollment is counted once; unsupported grades and repeated attempts are not guessed', () => {
  assert.equal(
    resultsFromGrades([grade(), grade()]).summary.cgpa.countedCredits,
    3,
  );
  assert.equal(
    resultsFromGrades([grade({ final_grade: 'A' })]).reason,
    'GRADE_DATA_INCOMPLETE',
  );
  assert.equal(
    resultsFromGrades([grade(), grade({ semester_id: 2 })]).reason,
    'REPEAT_POLICY_REQUIRED',
  );
  assert.equal(
    resultsFromGrades([grade(), grade({ final_grade: '80' })]).reason,
    'GRADE_DATA_INCOMPLETE',
  );
});
test('academic gateway has no database fallback and semester phase uses Beirut dates', async () => {
  await assert.rejects(new SisAcademicsAdapter(null).results('FIRST'), {
    code: 'ACADEMICS_UNAVAILABLE',
  });
  assert.equal(
    semesterFromRow(grade(), new Date('2026-08-31T22:30:00Z')).phase,
    'current',
  );
});
test('registration may be open during the current semester but never after registration or closure', () => {
  const s = {
      phase: 'current',
      registrationOpensAt: new Date(Date.now() - 60000),
      registrationClosesAt: new Date(Date.now() + 60000),
    },
    m = { data: { studentRecord: true, registration: 'not_registered' } };
  assert.equal(planning(s, m).enabled, true);
  assert.equal(
    planning(s, { data: { ...m.data, registration: 'registered' } }).enabled,
    false,
  );
  assert.equal(
    planning({ ...s, registrationClosesAt: new Date(0) }, m).enabled,
    false,
  );
});

test('saved summary gates authoritative student roles including mixed accounts, never assumes missing grades are zero', async () => {
  const { savedAcademicSummary } =
    await import('../dist/modules/profile/profile.academics.js');
  for (const roles of [['student'], ['advisor', 'student']]) {
    const result = savedAcademicSummary({
      account: { institutionalRoles: roles },
    });
    assert.equal(result.summary, null);
  }
  for (const roles of [[], ['advisor'], ['staff']])
    assert.throws(
      () => savedAcademicSummary({ account: { institutionalRoles: roles } }),
      { code: 'ACADEMICS_FORBIDDEN' },
    );
});
test('profile academic read stays inside private owner cache with no SIS refresh', async () => {
  const { ProfileService } =
    await import('../dist/modules/profile/profile.service.js');
  let calls = 0;
  const owner = { id: 'owned', sisUserId: 'FIRST' },
    saved = { availability: 'empty', source: 'sis', summary: null };
  const service = new ProfileService(
    {
      own: async (id) => {
        assert.equal(id, owner.id);
        return { account: { institutionalRoles: ['student'] } };
      },
      academics: async (id) => {
        assert.equal(id, owner.id);
        return saved;
      },
    },
    {},
    {
      results: async () => {
        calls++;
        throw Error('must not call');
      },
    },
  );
  assert.deepEqual(await service.academics(owner), saved);
  assert.equal(calls, 0);
});

test('academic HTTP transport uses server service authentication, bounded errors and encoded paths', async () => {
  const config = {
    sisBaseUrl: 'https://sis.example.invalid',
    sisServiceKey: 'test-only-service-token',
    sisTimeoutMs: 1000,
  };
  const seen = [];
  let response;
  const source = new SisAdapter(config, async (url, options) => {
    seen.push({ url: String(url), options });
    return response;
  });
  for (const status of [404, 501, 401, 403, 500, 429]) {
    response = globalThis.Response.json(
      {
        error: {
          code: 'SERVICE_UNAUTHORIZED',
          message: 'private upstream text',
        },
      },
      { status },
    );
    await assert.rejects(
      source.academicRecords('OWN/ID'),
      (e) =>
        e.status === (status === 429 ? 429 : 503) &&
        !e.message.includes('private upstream text'),
    );
  }
  response = globalThis.Response.json({ data: { items: [] } });
  await source.academicSemesters();
  response = globalThis.Response.json({ data: {} });
  await source.academicSnapshot('OWN/ID', '2');
  assert.ok(seen[0].url.endsWith('/members/OWN%2FID/academics/results'));
  assert.ok(
    seen
      .at(-1)
      .url.endsWith('/members/OWN%2FID/academics/semesters/2/snapshot'),
  );
  assert.ok(
    seen.every(
      ({ options: o }) =>
        o.method === 'GET' &&
        o.headers.Authorization === 'Bearer test-only-service-token' &&
        o.redirect === 'error' &&
        !o.body,
    ),
  );
  response = new globalThis.Response('x'.repeat(4 * 1024 * 1024 + 1), {
    headers: { 'Content-Type': 'application/json' },
  });
  await assert.rejects(source.academicSemesters(), {
    code: 'SIS_INVALID_RESPONSE',
  });
  const timeout = new SisAdapter(
    { ...config, sisTimeoutMs: 10 },
    (_url, options) =>
      new Promise((_resolve, reject) =>
        options.signal.addEventListener(
          'abort',
          () => reject(new Error('private host')),
          { once: true },
        ),
      ),
  );
  const keepAlive = setTimeout(() => {}, 100);
  try {
    await assert.rejects(timeout.academicSemesters(), {
      code: 'SIS_UNAVAILABLE',
    });
  } finally {
    clearTimeout(keepAlive);
  }
});
