import * as v from '../../shared/tool-validation.js';
import { dateOnly } from '../calendar/calendar.time.js';
import type {
  Component,
  MemberAcademic,
  Offerings,
  OfferedCourse,
} from './scheduler.types.js';
export function code(value: unknown, max = 64): string {
  const s = v.text(value, max, true)!;
  if (!/^[a-zA-Z0-9._:/ -]+$/.test(s)) v.invalid();
  return s;
}
export function credit(value: unknown) {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value <= 0 ||
    value > 36 ||
    Math.abs(Math.round(value * 100) - value * 100) > 0.000001
  )
    v.invalid();
  return value;
}
export function generation(value: unknown) {
  const f = v.fields(value, [
    'candidateIds',
    'targetCredits',
    'offeringVersion',
    'memberVersion',
    'semesterVersion',
  ]);
  if (
    !Array.isArray(f.candidateIds) ||
    f.candidateIds.length < 1 ||
    f.candidateIds.length > 24
  )
    v.invalid('Select 1 to 24 candidate courses.');
  const candidateIds = f.candidateIds.map((x) => code(x));
  if (new Set(candidateIds).size !== candidateIds.length) v.invalid();
  return {
    candidateIds,
    targetCredits: credit(f.targetCredits),
    offeringVersion: code(f.offeringVersion, 120),
    memberVersion: code(f.memberVersion, 120),
    semesterVersion: code(f.semesterVersion, 120),
  };
}
const array = (value: unknown, max = 1000): unknown[] => {
  if (!Array.isArray(value) || value.length > max) v.invalid();
  return value as unknown[];
};
const codes = (value: unknown) => array(value).map((x) => code(x));
export function components(value: unknown): Component[] {
  return array(value, 20).map((x) => {
    const f = v.fields(x, ['id', 'kind', 'label', 'meetings']);
    return {
      id: code(f.id),
      kind: code(f.kind),
      label: v.text(f.label, 160, true)!,
      meetings:
        f.meetings === null
          ? null
          : array(f.meetings, 30).map((x) => {
              const m = v.fields(x, [
                'days',
                'startMinute',
                'endMinute',
                'startDate',
                'endDate',
                'weekInterval',
                'weekAnchor',
                'location',
              ]);
              const days = array(m.days, 7);
              if (
                !days.length ||
                days.some(
                  (d) =>
                    typeof d !== 'number' ||
                    !Number.isInteger(d) ||
                    d < 1 ||
                    d > 7,
                ) ||
                new Set(days).size !== days.length ||
                !Number.isInteger(m.startMinute) ||
                !Number.isInteger(m.endMinute) ||
                Number(m.startMinute) < 0 ||
                Number(m.endMinute) > 1440 ||
                Number(m.endMinute) <= Number(m.startMinute) ||
                (m.weekInterval !== 1 && m.weekInterval !== 2)
              )
                v.invalid();
              const startDate = dateOnly(m.startDate),
                endDate = dateOnly(m.endDate),
                weekAnchor = dateOnly(m.weekAnchor);
              if (
                endDate < startDate ||
                Date.parse(endDate) - Date.parse(startDate) > 366 * 86400000 ||
                new Date(weekAnchor).getUTCDay() !== 1
              )
                v.invalid();
              return {
                days: days as number[],
                startMinute: Number(m.startMinute),
                endMinute: Number(m.endMinute),
                startDate,
                endDate,
                weekInterval: m.weekInterval,
                weekAnchor,
                location: v.text(m.location, 200),
              };
            }),
    };
  });
}
export function offerings(value: unknown): Offerings {
  if (JSON.stringify(value).length > 4194304)
    v.invalid('Academic cache is too large.');
  const f = v.fields(value, ['complete', 'courses']);
  if (typeof f.complete !== 'boolean') v.invalid();
  const courses: OfferedCourse[] = array(f.courses, 1000).map((x) => {
    const c = v.fields(x, [
      'id',
      'title',
      'credits',
      'prerequisites',
      'corequisites',
      'requiredComponents',
      'bundles',
    ]);
    return {
      id: code(c.id),
      title: v.text(c.title, 200, true)!,
      credits: c.credits === 0 ? 0 : credit(c.credits),
      prerequisites: c.prerequisites === null ? null : codes(c.prerequisites),
      corequisites: c.corequisites === null ? null : codes(c.corequisites),
      requiredComponents: codes(c.requiredComponents),
      bundles: array(c.bundles, 200).map((x) => {
        const b = v.fields(x, ['id', 'components']);
        const parts = components(b.components);
        if (parts.reduce((n, c) => n + (c.meetings?.length ?? 0), 0) > 60)
          v.invalid('Section bundle has too many meeting intervals.');
        return { id: code(b.id), components: parts };
      }),
    };
  });
  if (
    new Set(courses.map((c) => c.id)).size !== courses.length ||
    courses.some(
      (c) =>
        !c.requiredComponents.length ||
        new Set(c.bundles.map((b) => b.id)).size !== c.bundles.length,
    )
  )
    v.invalid();
  return { complete: f.complete, courses };
}
export function member(value: unknown): MemberAcademic {
  const f = v.fields(value, [
    'studentRecord',
    'registration',
    'completed',
    'inProgress',
    'eligibility',
    'progress',
    'actual',
  ]);
  if (
    typeof f.studentRecord !== 'boolean' ||
    !['registered', 'not_registered', 'unknown'].includes(
      String(f.registration),
    )
  )
    v.invalid();
  const raw = v.fields(f.eligibility, Object.keys(f.eligibility ?? {})),
    eligibility: MemberAcademic['eligibility'] = {};
  if (Object.keys(raw).length > 1000) v.invalid();
  for (const [id, x] of Object.entries(raw)) {
    code(id);
    const e = v.fields(x, ['status', 'reason']);
    if (
      e.status !== 'eligible' &&
      e.status !== 'ineligible' &&
      e.status !== 'unknown'
    )
      v.invalid();
    eligibility[id] = { status: e.status, reason: v.text(e.reason, 1000) };
  }
  let progress: MemberAcademic['progress'] = null;
  if (f.progress !== null) {
    const p = v.fields(f.progress, ['earnedCredits', 'requiredCredits']);
    if (
      typeof p.earnedCredits !== 'number' ||
      typeof p.requiredCredits !== 'number' ||
      !Number.isFinite(p.earnedCredits) ||
      !Number.isFinite(p.requiredCredits) ||
      p.earnedCredits < 0 ||
      p.requiredCredits <= 0
    )
      v.invalid();
    progress = {
      earnedCredits: p.earnedCredits,
      requiredCredits: p.requiredCredits,
    };
  }
  return {
    studentRecord: f.studentRecord,
    registration: f.registration as MemberAcademic['registration'],
    completed: codes(f.completed),
    inProgress: codes(f.inProgress),
    eligibility,
    progress,
    actual:
      f.actual === null
        ? null
        : array(f.actual, 40).map((x) => {
            const a = v.fields(x, [
              'courseId',
              'title',
              'credits',
              'components',
            ]);
            return {
              courseId: code(a.courseId),
              title: v.text(a.title, 160, true)!,
              credits: a.credits === 0 ? 0 : credit(a.credits),
              components: components(a.components),
            };
          }),
  };
}
