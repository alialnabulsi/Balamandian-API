import { performance } from 'node:perf_hooks';
import type {
  Bundle,
  Meeting,
  MemberAcademic,
  Offerings,
  ScheduleOption,
  OfferedCourse,
} from './scheduler.types.js';
export interface GenerationLimits {
  maxResults: number;
  maxNodes: number;
  maxMilliseconds: number;
  now: () => number;
}
export const defaultLimits: GenerationLimits = {
  maxResults: 30,
  maxNodes: 100000,
  maxMilliseconds: 200,
  now: () => performance.now(),
};
const units = (n: number) => Math.round(n * 100);
function occurs(meeting: Meeting, day: number) {
  const d = new Date(day),
    weekday = d.getUTCDay() || 7;
  if (!meeting.days.includes(weekday)) return false;
  const week = Math.floor((day - Date.parse(meeting.weekAnchor)) / 604800000);
  return (
    ((week % meeting.weekInterval) + meeting.weekInterval) %
      meeting.weekInterval ===
    0
  );
}
export function meetingsConflict(a: Meeting, b: Meeting) {
  if (a.startMinute >= b.endMinute || b.startMinute >= a.endMinute)
    return false;
  const first = Math.max(Date.parse(a.startDate), Date.parse(b.startDate)),
    last = Math.min(Date.parse(a.endDate), Date.parse(b.endDate));
  for (let d = first; d <= Math.min(last, first + 13 * 86400000); d += 86400000)
    if (occurs(a, d) && occurs(b, d)) return true;
  return false;
}
export function completeBundle(course: OfferedCourse, bundle: Bundle) {
  return (
    course.requiredComponents.every((k) =>
      bundle.components.some((c) => c.kind === k),
    ) &&
    bundle.components.length > 0 &&
    new Set(bundle.components.map((c) => c.id)).size ===
      bundle.components.length &&
    bundle.components.every((c) => c.meetings !== null && c.meetings.length > 0)
  );
}
export function bundleConflict(a: Bundle, b: Bundle) {
  return a.components.some((x) =>
    x.meetings!.some((m) =>
      b.components.some((y) => y.meetings!.some((n) => meetingsConflict(m, n))),
    ),
  );
}
function internallyConflicts(bundle: Bundle) {
  if (
    bundle.components.some((c) =>
      c.meetings!.some((a, i) =>
        c.meetings!.slice(i + 1).some((b) => meetingsConflict(a, b)),
      ),
    )
  )
    return true;
  return bundle.components.some((a, i) =>
    bundle.components
      .slice(i + 1)
      .some((b) =>
        a.meetings!.some((m) =>
          b.meetings!.some((n) => meetingsConflict(m, n)),
        ),
      ),
  );
}
export function generateSchedules(
  offerings: Offerings,
  member: MemberAcademic,
  pool: string[],
  target: number,
  overrides: Partial<GenerationLimits> = {},
) {
  const limits = { ...defaultLimits, ...overrides },
    started = limits.now();
  let nodes = 0,
    truncated = false,
    incomplete = !offerings.complete;
  const reasons: string[] = [];
  const courses = pool
    .map((id) => offerings.courses.find((c) => c.id === id))
    .filter((c): c is OfferedCourse => {
      if (!c) {
        incomplete = true;
        reasons.push('A selected course is missing from the source.');
        return false;
      }
      return true;
    })
    .sort((a, b) => a.id.localeCompare(b.id));
  const eligible = courses.filter((c) => {
    if (limits.now() - started >= limits.maxMilliseconds) {
      truncated = true;
      return false;
    }
    const e = member.eligibility[c.id];
    if (
      !e ||
      e.status === 'unknown' ||
      c.prerequisites === null ||
      c.corequisites === null
    ) {
      incomplete = true;
      reasons.push(`${c.id}: eligibility or requirements are unverified.`);
      return false;
    }
    if (
      e.status !== 'eligible' ||
      member.completed.includes(c.id) ||
      member.inProgress.includes(c.id) ||
      c.prerequisites.some((p) => !member.completed.includes(p))
    ) {
      reasons.push(
        `${c.id}: ${e.reason ?? 'requirements are not satisfied or the course is already taken.'}`,
      );
      return false;
    }
    return true;
  });
  const choices = eligible.map((c) => {
    const bundles = c.bundles
      .filter((b) => {
        if (limits.now() - started >= limits.maxMilliseconds) {
          truncated = true;
          return false;
        }
        if (!completeBundle(c, b)) {
          incomplete = true;
          return false;
        }
        return !internallyConflicts(b);
      })
      .sort((a, b) => a.id.localeCompare(b.id));
    if (!c.bundles.length) incomplete = true;
    return { course: c, bundles };
  });
  const suffix = Array<number>(choices.length + 1).fill(0);
  for (let i = choices.length - 1; i >= 0; i--)
    suffix[i] = suffix[i + 1]! + units(choices[i]!.course.credits);
  const results: ScheduleOption[] = [],
    seen = new Set<string>(),
    selected: { course: OfferedCourse; bundle: Bundle }[] = [];
  function walk(index: number, credits: number) {
    if (truncated) return;
    if (
      ++nodes > limits.maxNodes ||
      limits.now() - started >= limits.maxMilliseconds
    ) {
      truncated = true;
      return;
    }
    if (credits === units(target) && index === choices.length) {
      const ids = new Set(selected.map((s) => s.course.id));
      if (
        selected.some((s) =>
          s.course.corequisites!.some(
            (k) => !ids.has(k) && !member.completed.includes(k),
          ),
        )
      )
        return;
      const key = JSON.stringify(
        selected.map((s) => [s.course.id, s.bundle.id]),
      );
      if (!seen.has(key)) {
        if (results.length >= limits.maxResults) {
          truncated = true;
          return;
        }
        seen.add(key);
        results.push({
          key,
          credits: credits / 100,
          courses: selected.map((s) => ({
            courseId: s.course.id,
            title: s.course.title,
            credits: s.course.credits,
            bundle: s.bundle,
          })),
        });
      }
      return;
    }
    if (
      index >= choices.length ||
      credits > units(target) ||
      credits + suffix[index]! < units(target)
    )
      return;
    const { course, bundles } = choices[index]!;
    // Include/exclude explores credit-target subsets rather than forcing every candidate.
    for (const bundle of bundles) {
      if (selected.some((s) => bundleConflict(bundle, s.bundle))) continue;
      selected.push({ course, bundle });
      walk(index + 1, credits + units(course.credits));
      selected.pop();
      if (truncated) return;
    }
    walk(index + 1, credits);
  }
  walk(0, 0);
  return {
    outcome: truncated
      ? 'truncated'
      : incomplete
        ? 'incomplete_data'
        : results.length
          ? 'complete'
          : 'no_solution',
    options: results,
    nodes,
    reasons: [...new Set(reasons)],
    message: truncated
      ? 'Search stopped at a configured limit; more options may exist.'
      : incomplete
        ? 'Some source information is missing. Shown options use verified data only; the search is not exhaustive.'
        : results.length
          ? 'Verified combinations found.'
          : 'No valid combination matches the exact credit target in this candidate pool.',
  };
}
