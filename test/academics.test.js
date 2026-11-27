import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SisAcademicsAdapter,
  resultsFromGrades,
  semesterFromRow,
  createSisAcademicPool,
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
test('read-only academic adapter rolls back safely, bounds errors and has no academic HTTP endpoint', async () => {
  const statements = [];
  let released = false;
  const api = new SisAcademicsAdapter({
    connect: async () => ({
      query: async (text, params) => {
        statements.push({ text, params });
        if (text.includes('FROM public.student')) return { rows: [] };
        return { rows: [] };
      },
      release: () => (released = true),
    }),
  });
  assert.equal((await api.results('FIRST')).reason, 'NO_STUDENT_RECORD');
  assert.equal(
    statements[0].text,
    'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY',
  );
  assert.deepEqual(statements[1].params, ['FIRST']);
  assert.equal(released, true);
  await assert.rejects(new SisAcademicsAdapter(null).results('FIRST'), {
    code: 'ACADEMICS_UNAVAILABLE',
  });
  assert.equal(createSisAcademicPool({}), null);
  assert.throws(() =>
    createSisAcademicPool({ SIS_DATABASE_URL: 'https://invalid.test' }),
  );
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
