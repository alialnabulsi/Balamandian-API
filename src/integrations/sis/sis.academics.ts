import { createHash } from 'node:crypto';
import { HttpError } from '../../shared/http-error.js';
import type { SisAdapter } from './sis.adapter.js';
import type {
  Semester,
  ScheduleSnapshot,
} from '../../modules/scheduler/scheduler.types.js';
import {
  member as validateMember,
  offerings as validateOfferings,
} from '../../modules/scheduler/scheduler.validators.js';
import { dateOnly } from '../../modules/calendar/calendar.time.js';
import * as v from '../../shared/tool-validation.js';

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
const hash = (value: unknown) =>
  createHash('sha256')
    .update(
      JSON.stringify(value, (_key, item: unknown) =>
        item && typeof item === 'object' && !Array.isArray(item)
          ? Object.fromEntries(
              Object.entries(item).sort(([a], [b]) => a.localeCompare(b)),
            )
          : item,
      ),
    )
    .digest('hex');
const label = (s: Term) =>
  s.term[0]!.toUpperCase() + s.term.slice(1) + ' ' + s.academic_year;
function unavailable(): never {
  throw new HttpError(
    503,
    'ACADEMICS_UNAVAILABLE',
    'University academic data is currently unavailable. Please retry.',
  );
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

/** HTTP-only institutional boundary. No database connection or SQL belongs here. */
type AcademicHttpSource = Pick<
  SisAdapter,
  'academicRecords' | 'academicSemesters' | 'academicSnapshot'
>;
function integer(value: unknown, min: number, max: number) {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  )
    v.invalid();
  return value;
}
function rows(value: unknown, max: number) {
  if (!Array.isArray(value) || value.length > max) v.invalid();
  return value as unknown[];
}
function term(value: unknown, allowMissingDates = false): Term {
  const f = v.fields(value, [
    'id',
    'term',
    'academicYear',
    'startsOn',
    'endsOn',
    'registrationOpensAt',
    'registrationClosesAt',
  ]);
  if (!['fall', 'spring', 'summer'].includes(String(f.term))) v.invalid();
  const start =
      allowMissingDates && f.startsOn === null ? null : dateOnly(f.startsOn),
    end = allowMissingDates && f.endsOn === null ? null : dateOnly(f.endsOn);
  if (start && end && end < start) v.invalid();
  return {
    semester_id: integer(f.id, 1, 2147483647),
    term: f.term as string,
    academic_year: integer(f.academicYear, 2000, 2099),
    starts_on: start,
    ends_on: end,
  };
}
function instant(value: unknown) {
  if (value === null) return null;
  if (
    typeof value !== 'string' ||
    !/^20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(
      value,
    ) ||
    !Number.isFinite(Date.parse(value))
  )
    v.invalid();
  dateOnly(value.slice(0, 10));
  return new Date(value);
}
function semesterDto(value: unknown): Semester {
  const r = term(value),
    f = value as Record<string, unknown>,
    base = semesterFromRow(r);
  const opens = instant(f.registrationOpensAt),
    closes = instant(f.registrationClosesAt);
  if (
    (opens === null) !== (closes === null) ||
    (opens && closes && closes <= opens)
  )
    v.invalid();
  const s = {
    ...base,
    registrationOpensAt: opens,
    registrationClosesAt: closes,
  };
  return { ...s, version: hash({ ...s, version: undefined }) };
}
function gradeDto(value: unknown): Grade {
  const f = v.fields(value, [
    'semesterId',
    'term',
    'academicYear',
    'startsOn',
    'endsOn',
    'courseCode',
    'credits',
    'enrollmentStatus',
    'finalGrade',
  ]);
  const semester = term(
    {
      id: f.semesterId,
      term: f.term,
      academicYear: f.academicYear,
      startsOn: f.startsOn,
      endsOn: f.endsOn,
    },
    true,
  );
  if (
    typeof f.credits !== 'number' ||
    !Number.isFinite(f.credits) ||
    f.credits < 0 ||
    f.credits > 36 ||
    !['completed', 'failed'].includes(String(f.enrollmentStatus))
  )
    v.invalid();
  if (f.finalGrade !== null && typeof f.finalGrade !== 'string') v.invalid();
  return {
    ...semester,
    course_code: v.text(f.courseCode, 20, true)!,
    credits: String(f.credits),
    enrollment_status: f.enrollmentStatus as string,
    final_grade: v.text(f.finalGrade, 40),
  };
}
export class SisAcademicsAdapter implements AcademicGateway {
  constructor(private readonly source: AcademicHttpSource | null) {}
  private async read<T>(
    request: (source: AcademicHttpSource) => Promise<Record<string, unknown>>,
    parse: (value: Record<string, unknown>) => T,
  ): Promise<T> {
    if (!this.source) unavailable();
    const value = await request(this.source);
    try {
      return parse(value);
    } catch {
      throw new HttpError(
        502,
        'SIS_INVALID_RESPONSE',
        'The institutional academic service returned an invalid response.',
      );
    }
  }
  results(user: string): Promise<AcademicResults> {
    return this.read(
      (s) => s.academicRecords(user),
      (value) => {
        const f = v.fields(value, ['userId', 'studentRecord', 'grades']);
        if (f.userId !== user || typeof f.studentRecord !== 'boolean')
          v.invalid();
        const grades = rows(f.grades, 10000).map(gradeDto);
        if (!f.studentRecord) {
          if (grades.length) v.invalid();
          return {
            availability: 'empty',
            source: 'sis',
            syncedAt: new Date().toISOString(),
            reason: 'NO_STUDENT_RECORD',
            summary: null,
          };
        }
        return resultsFromGrades(grades);
      },
    );
  }
  semesters(): Promise<Semester[]> {
    return this.read(
      (s) => s.academicSemesters(),
      (value) => {
        const f = v.fields(value, ['items']);
        const terms = rows(f.items, 100).map(semesterDto);
        if (new Set(terms.map((s) => s.id)).size !== terms.length) v.invalid();
        return terms;
      },
    );
  }
  snapshot(user: string, id: string): Promise<ScheduleSnapshot> {
    if (!this.source)
      return Promise.reject(
        new HttpError(
          503,
          'ACADEMICS_UNAVAILABLE',
          'University academic data is currently unavailable. Please retry.',
        ),
      );
    if (!/^[1-9][0-9]{0,9}$/.test(id) || Number(id) > 2147483647)
      return Promise.reject(
        new HttpError(
          404,
          'RECORD_NOT_FOUND',
          'This SIS semester is unavailable.',
        ),
      );
    return this.read(
      (s) => s.academicSnapshot(user, id),
      (value) => {
        const f = v.fields(value, [
          'userId',
          'semesterId',
          'semester',
          'member',
          'offerings',
        ]);
        if (
          f.userId !== user ||
          integer(f.semesterId, 1, 2147483647) !== Number(id)
        )
          v.invalid();
        const semester = semesterDto(f.semester);
        if (semester.id !== id) v.invalid();
        const member = validateMember(f.member),
          offerings = validateOfferings(f.offerings),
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
            data: offerings,
            source: 'sis',
            version: hash(offerings),
            syncedAt,
          },
        };
      },
    );
  }
}
