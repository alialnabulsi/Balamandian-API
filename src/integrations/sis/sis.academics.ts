import process from 'node:process';
import { createHash } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { HttpError } from '../../shared/http-error.js';
import type {
  Semester,
  ScheduleSnapshot,
  Component,
  Meeting,
  Offerings,
  MemberAcademic,
} from '../../modules/scheduler/scheduler.types.js';
import {
  member as validateMember,
  offerings as validateOfferings,
} from '../../modules/scheduler/scheduler.validators.js';

export interface AcademicMetric {
  average: number | null;
  equivalent: number | null;
  countedCredits: number;
  weightedTotal: number;
}
export interface AcademicResults {
  availability: 'available' | 'empty';
  source: 'sis';
  syncedAt: string;
  reason?: string;
  calculation?: 'numeric_enrollments';
  summary: {
    semesterId: string;
    semesterLabel: string;
    gpa: AcademicMetric;
    cgpa: AcademicMetric;
    earnedCredits: number;
  } | null;
}
export interface AcademicGateway {
  results(user: string): Promise<AcademicResults>;
}
interface Term {
  semester_id: number;
  term: string;
  academic_year: number;
  starts_on: string | null;
  ends_on: string | null;
}
interface Grade extends Term {
  course_code: string;
  credits: string;
  enrollment_status: string;
  final_grade: string | null;
}
interface Section {
  section_id: string;
  course_code: string;
  name: string;
  credits: string;
  section_number: string;
  capacity: number;
  occupied: string;
  time_zone: string;
}
interface Slot {
  meeting_id: string;
  section_id: string;
  meeting_type: string;
  weekday: string;
  local_start: string;
  local_end: string;
  room_code: string | null;
}
const hash = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
const label = (s: Term) =>
  s.term[0]!.toUpperCase() + s.term.slice(1) + ' ' + s.academic_year;
const weekdays = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
];
const termColumns =
  "semester_id,term,academic_year,to_char(starts_on,'YYYY-MM-DD') AS starts_on,to_char(ends_on,'YYYY-MM-DD') AS ends_on";
function unavailable(): never {
  throw new HttpError(
    503,
    'ACADEMICS_UNAVAILABLE',
    'SIS academic data could not be read. Please retry.',
  );
}

/** Explicit user-approved exception: SELECT-only access to the unchanged SIS schema. */
export function createSisAcademicPool(
  environment: NodeJS.ProcessEnv = process.env,
): Pool | null {
  const value = environment.SIS_DATABASE_URL;
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw Error('SIS_DATABASE_URL must be a PostgreSQL connection URL.');
  }
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !url.hostname ||
    url.pathname.length < 2
  )
    throw Error('SIS_DATABASE_URL must identify the existing SIS database.');
  const pool = new Pool({
    connectionString: value,
    max: 2,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30000,
    statement_timeout: 5000,
    query_timeout: 6000,
    idle_in_transaction_session_timeout: 10000,
    options: '-c default_transaction_read_only=on',
    application_name: 'balamandian-sis-reader',
  });
  pool.on('error', () =>
    console.error('SIS academic connection is unavailable.'),
  );
  return pool;
}
export function semesterFromRow(row: Term, now = new Date()): Semester {
  const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Beirut',
    }).format(now),
    start = row.starts_on,
    end = row.ends_on;
  if (!start || !end) unavailable();
  const value = {
    id: String(row.semester_id),
    label: label(row),
    startsOn: start,
    endsOn: end,
    phase:
      start > today
        ? ('upcoming' as const)
        : end < today
          ? ('past' as const)
          : ('current' as const),
    registrationOpensAt: null,
    registrationClosesAt: null,
    source: 'sis',
  };
  return { ...value, version: hash(value) };
}
// Same numeric-average equivalence convention as the existing Flutter calculator.
function equivalent(average: number) {
  for (const [minimum, gpa] of [
    [93, 4],
    [90, 3.9],
    [87, 3.7],
    [84, 3.5],
    [82, 3.3],
    [80, 3],
    [77, 2.7],
    [74, 2.5],
    [72, 2.3],
    [70, 2],
    [67, 1.7],
    [64, 1.5],
    [62, 1.3],
    [60, 1],
    [40, 0],
  ])
    if (Math.floor(average) >= minimum!) return gpa!;
  return 0;
}
export function resultsFromGrades(
  rows: Grade[],
  syncedAt = new Date().toISOString(),
): AcademicResults {
  const empty = (reason: string): AcademicResults => ({
    availability: 'empty',
    source: 'sis',
    syncedAt,
    reason,
    summary: null,
  });
  if (!rows.length) return empty('NO_GRADED_COURSES');
  const courses = new Map<string, Grade[]>();
  for (const row of rows) {
    const key = row.semester_id + '/' + row.course_code;
    const list = courses.get(key) ?? [];
    list.push(row);
    courses.set(key, list);
  }
  const seen = new Set<string>(),
    counted: { row: Grade; grade: number; credits: number }[] = [];
  for (const all of courses.values()) {
    const row = all[0]!,
      credits = Number(row.credits);
    if (credits === 0) continue;
    if (seen.has(row.course_code)) return empty('REPEAT_POLICY_REQUIRED');
    seen.add(row.course_code);
    const grades = [
      ...new Set(
        all
          .map((r) => r.final_grade?.trim())
          .filter((g): g is string => Boolean(g)),
      ),
    ];
    if (grades.length !== 1 || !/^\d+(?:\.\d+)?$/.test(grades[0]!))
      return empty('GRADE_DATA_INCOMPLETE');
    const grade = Number(grades[0]);
    if (
      !Number.isFinite(grade) ||
      grade < 40 ||
      grade > 100 ||
      !Number.isFinite(credits) ||
      credits <= 0
    )
      return empty('GRADE_DATA_INCOMPLETE');
    if (new Set(all.map((r) => r.enrollment_status)).size !== 1)
      return empty('GRADE_DATA_INCOMPLETE');
    counted.push({ row, grade, credits });
  }
  if (!counted.length) return empty('NO_GRADED_COURSES');
  const newest = [...counted].sort(
    (a, b) =>
      b.row.academic_year - a.row.academic_year ||
      ['fall', 'summer', 'spring'].indexOf(a.row.term) -
        ['fall', 'summer', 'spring'].indexOf(b.row.term),
  )[0]!.row;
  const metric = (values: typeof counted): AcademicMetric => {
    const countedCredits = values.reduce((n, x) => n + x.credits, 0),
      weightedTotal = values.reduce((n, x) => n + x.credits * x.grade, 0),
      average = weightedTotal / countedCredits;
    return {
      average,
      equivalent: equivalent(average),
      countedCredits,
      weightedTotal,
    };
  };
  return {
    availability: 'available',
    source: 'sis',
    syncedAt,
    calculation: 'numeric_enrollments',
    summary: {
      semesterId: String(newest.semester_id),
      semesterLabel: label(newest),
      gpa: metric(
        counted.filter((x) => x.row.semester_id === newest.semester_id),
      ),
      cgpa: metric(counted),
      earnedCredits: counted
        .filter((x) => x.row.enrollment_status === 'completed')
        .reduce((n, x) => n + x.credits, 0),
    },
  };
}
function components(section: Section, slots: Slot[], term: Term): Component[] {
  const groups = new Map<string, Slot[]>();
  for (const slot of slots.filter((m) => m.section_id === section.section_id)) {
    const list = groups.get(slot.meeting_type) ?? [];
    list.push(slot);
    groups.set(slot.meeting_type, list);
  }
  if (!groups.size)
    return [
      {
        id: section.section_id,
        kind: 'unknown',
        label: section.section_number,
        meetings: null,
      },
    ];
  return [...groups].map(([kind, values]) => {
    let meetings: Meeting[] | null = null;
    if (term.starts_on && term.ends_on && section.time_zone === 'Asia/Beirut') {
      const first = new Date(term.starts_on + 'T00:00:00Z');
      first.setUTCDate(first.getUTCDate() - ((first.getUTCDay() + 6) % 7));
      const minute = (s: string) =>
        Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
      meetings = values.map((m) => ({
        days: [weekdays.indexOf(m.weekday) + 1],
        startMinute: minute(m.local_start),
        endMinute: minute(m.local_end),
        startDate: term.starts_on!,
        endDate: term.ends_on!,
        weekInterval: 1,
        weekAnchor: first.toISOString().slice(0, 10),
        location: m.room_code,
      }));
    }
    return {
      id: section.section_id + '.' + kind,
      kind,
      label: section.section_number,
      meetings,
    };
  });
}
export class SisAcademicsAdapter implements AcademicGateway {
  constructor(private readonly pool: Pool | null) {}
  private async read<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
    let c: PoolClient | undefined;
    try {
      if (!this.pool) unavailable();
      c = await this.pool.connect();
      await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const result = await run(c);
      await c.query('COMMIT');
      return result;
    } catch (error) {
      await c?.query('ROLLBACK').catch(() => undefined);
      if (error instanceof HttpError) throw error;
      return unavailable();
    } finally {
      c?.release();
    }
  }
  private async student(c: PoolClient, id: string) {
    return (
      (
        await c.query<{ academic_status: string }>(
          "SELECT s.academic_status FROM public.student s JOIN public.sis_user u ON u.user_id=s.user_id WHERE s.user_id=$1 AND u.account_status='active'",
          [id],
        )
      ).rows[0] ?? null
    );
  }
  // Same bounded catalog contract as the shared HTTP adapter, using original SIS tables.
  async catalog(
    kind: 'courses' | 'departments',
    after: string | null,
  ): Promise<Record<string, unknown>> {
    if (
      after !== null &&
      (after.length < 1 ||
        after.length > 20 ||
        (kind === 'departments' && !/^[1-9][0-9]{0,9}$/.test(after)))
    )
      unavailable();
    return this.read(async (c) => {
      const rows =
        kind === 'departments'
          ? (
              await c.query<{
                id: number;
                code: string;
                name: string;
                faculty: string;
              }>(
                `SELECT d.department_id AS id,d.department_code AS code,d.name,f.faculty_code AS faculty FROM public.department d JOIN public.faculty f ON f.faculty_id=d.faculty_id WHERE ($1::bigint IS NULL OR d.department_id>$1) ORDER BY d.department_id LIMIT 81`,
                [after],
              )
            ).rows
          : (
              await c.query<{
                code: string;
                name: string;
                departmentIds: number[];
              }>(
                `SELECT c.course_code AS code,c.name,coalesce(array_agg(DISTINCT p.department_id ORDER BY p.department_id) FILTER(WHERE p.department_id IS NOT NULL),'{}'::integer[]) AS "departmentIds" FROM public.course c LEFT JOIN public.program_course pc ON pc.course_code=c.course_code LEFT JOIN public.program p ON p.program_id=pc.program_id WHERE ($1::text IS NULL OR c.course_code>$1) GROUP BY c.course_code,c.name ORDER BY c.course_code LIMIT 81`,
                [after],
              )
            ).rows;
      const more = rows.length > 80,
        items = rows.slice(0, 80),
        last = items.at(-1);
      return {
        items,
        next:
          more && last ? ('id' in last ? String(last.id) : last.code) : null,
      };
    });
  }
  async results(user: string): Promise<AcademicResults> {
    return this.read(async (c) => {
      if (!(await this.student(c, user)))
        return {
          availability: 'empty',
          source: 'sis',
          syncedAt: new Date().toISOString(),
          reason: 'NO_STUDENT_RECORD',
          summary: null,
        };
      const rows = (
        await c.query<Grade>(
          `SELECT s.semester_id,t.term,t.academic_year,to_char(t.starts_on,'YYYY-MM-DD') AS starts_on,to_char(t.ends_on,'YYYY-MM-DD') AS ends_on,s.course_code,c.credits,e.enrollment_status,e.final_grade FROM public.enrollment e JOIN public.section s USING(section_id) JOIN public.course c USING(course_code) JOIN public.semester t USING(semester_id) WHERE e.student_user_id=$1 AND e.enrollment_status IN ('completed','failed') ORDER BY t.academic_year,t.term,s.course_code,s.section_id LIMIT 10001`,
          [user],
        )
      ).rows;
      if (rows.length > 10000) unavailable();
      return resultsFromGrades(rows);
    });
  }
  async semesters(): Promise<Semester[]> {
    return this.read(async (c) =>
      (
        await c.query<Term>(
          `SELECT ${termColumns} FROM public.semester WHERE starts_on BETWEEN DATE '2000-01-01' AND DATE '2099-12-31' AND ends_on BETWEEN starts_on AND DATE '2099-12-31' ORDER BY starts_on DESC,semester_id DESC LIMIT 100`,
        )
      ).rows.map((r) => semesterFromRow(r)),
    );
  }
  async snapshot(user: string, id: string): Promise<ScheduleSnapshot> {
    if (!this.pool) unavailable();
    if (!/^[1-9][0-9]{0,8}$/.test(id))
      throw new HttpError(
        404,
        'RECORD_NOT_FOUND',
        'This SIS semester is unavailable.',
      );
    return this.read(async (c) => {
      const term = (
        await c.query<Term>(
          `SELECT ${termColumns} FROM public.semester WHERE semester_id=$1`,
          [id],
        )
      ).rows[0];
      if (!term)
        throw new HttpError(
          404,
          'RECORD_NOT_FOUND',
          'This SIS semester is unavailable.',
        );
      const semester = semesterFromRow(term),
        student = await this.student(c, user);
      const plan = (
        await c.query<{ course_code: string }>(
          "SELECT DISTINCT pc.course_code FROM public.program_course pc JOIN public.student_program sp USING(program_id) WHERE sp.student_user_id=$1 AND sp.program_status='active'",
          [user],
        )
      ).rows.map((r) => r.course_code);
      const history = (
        await c.query<{
          course_code: string;
          semester_id: number;
          enrollment_status: string;
        }>(
          "SELECT DISTINCT s.course_code,s.semester_id,e.enrollment_status FROM public.enrollment e JOIN public.section s USING(section_id) WHERE e.student_user_id=$1 AND e.enrollment_status NOT IN ('dropped','withdrawn')",
          [user],
        )
      ).rows;
      const holds = Number(
        (
          await c.query<{ count: string }>(
            'SELECT count(*) FROM public.student_hold WHERE student_user_id=$1 AND placed_at<=CURRENT_TIMESTAMP AND (released_at IS NULL OR released_at>CURRENT_TIMESTAMP)',
            [user],
          )
        ).rows[0]!.count,
      );
      const sections = (
        await c.query<Section>(
          "SELECT s.section_id,s.course_code,s.section_number,s.capacity,c.name,c.credits,cp.time_zone,(SELECT count(*) FROM public.enrollment e WHERE e.section_id=s.section_id AND e.enrollment_status IN ('enrolled','incomplete')) AS occupied FROM public.section s JOIN public.course c USING(course_code) JOIN public.campus cp USING(campus_id) WHERE s.semester_id=$1 ORDER BY s.course_code,s.section_id",
          [id],
        )
      ).rows;
      const slots = (
        await c.query<Slot>(
          "SELECT m.meeting_id,m.section_id,m.meeting_type,m.weekday,to_char(m.starts_at,'HH24:MI') AS local_start,to_char(m.ends_at,'HH24:MI') AS local_end,m.room_code FROM public.section_meeting m JOIN public.section s USING(section_id) WHERE s.semester_id=$1 ORDER BY m.section_id,m.meeting_id",
          [id],
        )
      ).rows;
      const requirements = (
        await c.query<{
          course_code: string;
          required_course_code: string;
          requirement_kind: string;
        }>(
          'SELECT course_code,required_course_code,requirement_kind FROM public.course_prerequisite ORDER BY course_code,required_course_code',
        )
      ).rows;
      const enrolled = (
        await c.query<{ section_id: string }>(
          "SELECT e.section_id FROM public.enrollment e JOIN public.section s USING(section_id) WHERE e.student_user_id=$1 AND s.semester_id=$2 AND e.enrollment_status NOT IN ('dropped','withdrawn')",
          [user, id],
        )
      ).rows.map((r) => r.section_id);
      const completed = [
          ...new Set(
            history
              .filter((r) => r.enrollment_status === 'completed')
              .map((r) => r.course_code),
          ),
        ].sort(),
        inProgress = [
          ...new Set(
            history
              .filter(
                (r) =>
                  ['enrolled', 'incomplete'].includes(r.enrollment_status) &&
                  r.semester_id !== Number(id),
              )
              .map((r) => r.course_code),
          ),
        ].sort();
      const eligibility: MemberAcademic['eligibility'] = {};
      const courses = [...new Set(sections.map((s) => s.course_code))].map(
        (course) => {
          const all = sections.filter((s) => s.course_code === course),
            first = all[0]!,
            mapped = all.map((s) => ({
              id: s.section_id,
              components: components(s, slots, term),
            })),
            kinds = [
              ...new Set(
                mapped.flatMap((b) => b.components.map((c) => c.kind)),
              ),
            ].sort();
          const bundles = mapped.filter(
              (b, index) => Number(all[index]!.occupied) < all[index]!.capacity,
            ),
            prerequisites = requirements
              .filter(
                (r) =>
                  r.course_code === course &&
                  r.requirement_kind === 'prerequisite',
              )
              .map((r) => r.required_course_code),
            corequisites = requirements
              .filter(
                (r) =>
                  r.course_code === course &&
                  r.requirement_kind === 'corequisite',
              )
              .map((r) => r.required_course_code);
          let status: 'eligible' | 'ineligible' | 'unknown' = 'eligible',
            reason: string | null = null;
          if (!student || !plan.length) {
            status = 'unknown';
            reason = 'No active student study plan is available.';
          } else if (!plan.includes(course)) {
            status = 'ineligible';
            reason = 'Outside your active study plan.';
          } else if (student.academic_status !== 'active' || holds) {
            status = 'ineligible';
            reason =
              'Academic status or a registration hold prevents planning.';
          } else if (
            completed.includes(course) ||
            inProgress.includes(course)
          ) {
            status = 'ineligible';
            reason = 'Already completed or in progress.';
          } else if (prerequisites.some((p) => !completed.includes(p))) {
            status = 'ineligible';
            reason = 'Prerequisites are not completed.';
          } else if (!bundles.length) {
            status = 'ineligible';
            reason = 'All sections are full.';
          } else if (
            mapped.some(
              (b) =>
                b.components.length !== kinds.length ||
                b.components.some((c) => !c.meetings),
            )
          ) {
            status = 'unknown';
            reason = 'Section meeting groups are incomplete or ambiguous.';
          }
          eligibility[course] = { status, reason };
          return {
            id: course,
            title: first.name,
            credits: Number(first.credits),
            prerequisites,
            corequisites,
            requiredComponents: kinds,
            bundles,
          };
        },
      );
      const actual = student
        ? [
            ...new Set(
              sections
                .filter((s) => enrolled.includes(s.section_id))
                .map((s) => s.course_code),
            ),
          ].map((course) => {
            const list = sections.filter(
              (s) =>
                s.course_code === course && enrolled.includes(s.section_id),
            );
            return {
              courseId: course,
              title: list[0]!.name,
              credits: Number(list[0]!.credits),
              components: list.flatMap((s) => components(s, slots, term)),
            };
          })
        : null;
      const member: MemberAcademic = validateMember({
          studentRecord: student !== null,
          registration: student
            ? enrolled.length
              ? 'registered'
              : 'not_registered'
            : 'unknown',
          completed,
          inProgress,
          eligibility,
          progress: null,
          actual,
        }),
        offers: Offerings = validateOfferings({ complete: true, courses }),
        syncedAt = new Date();
      return {
        semester,
        member: {
          data: member,
          source: 'sis',
          version: hash(member),
          syncedAt,
        },
        offerings: {
          data: offers,
          source: 'sis',
          version: hash(offers),
          syncedAt,
        },
      };
    });
  }
}
