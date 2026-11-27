import assert from 'node:assert/strict';
import test from 'node:test';
import {
  generateSchedules,
  meetingsConflict,
} from '../dist/modules/scheduler/scheduler.generator.js';
import { offerings as validateOfferings } from '../dist/modules/scheduler/scheduler.validators.js';
import { campusInstant } from '../dist/modules/calendar/calendar.time.js';
const meeting = (start = 540, end = 600, days = [1], extra = {}) => ({
  days,
  startMinute: start,
  endMinute: end,
  startDate: '2027-01-04',
  endDate: '2027-05-28',
  weekInterval: 1,
  weekAnchor: '2027-01-04',
  location: null,
  ...extra,
});
const bundle = (id = 'A', meetings = [meeting()]) => ({
  id,
  components: [{ id, kind: 'lecture', label: id, meetings }],
});
const course = (id, credits, bundles = [bundle(id)]) => ({
  id,
  title: id,
  credits,
  bundles,
  prerequisites: [],
  corequisites: [],
  requiredComponents: ['lecture'],
});
const academic = (ids) => ({
  studentRecord: true,
  registration: 'not_registered',
  completed: [],
  inProgress: [],
  eligibility: Object.fromEntries(
    ids.map((id) => [id, { status: 'eligible', reason: null }]),
  ),
  progress: null,
  actual: [],
});
function generate(
  courses,
  target,
  opts = {},
  member = academic(courses.map((c) => c.id)),
) {
  return generateSchedules(
    { complete: true, courses },
    member,
    courses.map((c) => c.id),
    target,
    { maxMilliseconds: 10000, ...opts },
  );
}
test('credit subsets, unequal course loads, real sections and deterministic options', () => {
  const courses = [
    course('A', 3, [
      bundle('A1', [meeting(540, 600)]),
      bundle('A2', [meeting(600, 660)]),
    ]),
    course('B', 4, [bundle('B1', [meeting(700, 760)])]),
    course('C', 2, [bundle('C1', [meeting(800, 860)])]),
    course('D', 1, [bundle('D1', [meeting(900, 960)])]),
  ];
  const r = generate(courses, 5);
  assert.equal(r.outcome, 'complete');
  assert.ok(
    r.options.some((o) => o.courses.map((c) => c.courseId).join(',') === 'A,C'),
  );
  assert.ok(
    r.options.some((o) => o.courses.map((c) => c.courseId).join(',') === 'B,D'),
  );
  assert.ok(r.options.every((o) => o.credits === 5 && o.courses.length === 2));
  assert.equal(new Set(r.options.map((o) => o.key)).size, r.options.length);
  assert.deepEqual(generate(courses, 5).options, r.options);
});
test('all required linked components, verified prerequisites/corequisites and completed exclusions', () => {
  const a = course('A', 3, [
    {
      id: 'linked',
      components: [
        {
          id: 'lecture',
          kind: 'lecture',
          label: 'Lecture',
          meetings: [meeting()],
        },
        { id: 'lab', kind: 'lab', label: 'Lab', meetings: [meeting(600, 660)] },
      ],
    },
  ]);
  a.requiredComponents = ['lecture', 'lab'];
  a.corequisites = ['B'];
  a.prerequisites = ['PRE'];
  const b = course('B', 1, [bundle('B', [meeting(700, 760)])]);
  const member = academic(['A', 'B']);
  assert.equal(generate([a, b], 4, {}, member).outcome, 'no_solution');
  member.completed = ['PRE'];
  const valid = generate([a, b], 4, {}, member);
  assert.equal(valid.options.length, 1);
  assert.equal(valid.options[0].courses[0].bundle.components.length, 2);
  assert.equal(generate([a, b], 3, {}, member).options.length, 0);
  member.eligibility.A = {
    status: 'ineligible',
    reason: 'Program restriction',
  };
  assert.equal(generate([a, b], 4, {}, member).options.length, 0);
});
test('time/day/date and alternating-week conflicts; adjacency is allowed', () => {
  assert.ok(!meetingsConflict(meeting(540, 600), meeting(600, 660)));
  assert.ok(meetingsConflict(meeting(), meeting(550, 610)));
  assert.ok(!meetingsConflict(meeting(), meeting(550, 610, [2])));
  assert.ok(
    !meetingsConflict(
      meeting(),
      meeting(550, 610, [1], {
        startDate: '2027-06-01',
        endDate: '2027-06-30',
      }),
    ),
  );
  assert.ok(
    !meetingsConflict(
      meeting(540, 600, [1], { weekInterval: 2 }),
      meeting(540, 600, [1], { weekInterval: 2, weekAnchor: '2027-01-11' }),
    ),
  );
  assert.ok(
    meetingsConflict(
      meeting(540, 600, [1], { endDate: '2027-01-04' }),
      meeting(550, 610, [1], { startDate: '2027-01-04' }),
    ),
  );
});
test('unknown timing/eligibility/components is incomplete, never conflict-free', () => {
  const a = course('A', 3, [bundle('A', null)]);
  assert.equal(generate([a], 3).outcome, 'incomplete_data');
  a.bundles = [bundle()];
  a.requiredComponents = ['lecture', 'lab'];
  assert.equal(generate([a], 3).outcome, 'incomplete_data');
  a.requiredComponents = ['lecture'];
  a.prerequisites = null;
  assert.equal(generate([a], 3).outcome, 'incomplete_data');
});
test('no solution is distinct from node, time and result caps', () => {
  const a = course('A', 3);
  assert.equal(generate([a], 4).outcome, 'no_solution');
  assert.equal(generate([a], 3, { maxNodes: 1 }).outcome, 'truncated');
  let now = 0;
  assert.equal(
    generate([a], 3, { now: () => now++, maxMilliseconds: 1 }).outcome,
    'truncated',
  );
  a.bundles = [bundle('one'), bundle('two')];
  const capped = generate([a], 3, { maxResults: 1 });
  assert.equal(capped.outcome, 'truncated');
  assert.equal(capped.options.length, 1);
});
test('validated source rejects malformed meetings; Beirut uses DST, rejects gaps/folds', () => {
  const a = course('A', 3);
  a.bundles[0].components[0].meetings[0].endMinute = 500;
  assert.throws(() => validateOfferings({ complete: true, courses: [a] }));
  assert.equal(
    campusInstant('2027-01-15T10:00').toISOString(),
    '2027-01-15T08:00:00.000Z',
  );
  assert.equal(
    campusInstant('2027-07-15T10:00').toISOString(),
    '2027-07-15T07:00:00.000Z',
  );
  assert.throws(() => campusInstant('2027-03-28T00:30'));
  assert.throws(() => campusInstant('2027-10-30T23:30'));
});
