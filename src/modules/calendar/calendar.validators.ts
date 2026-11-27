import * as v from '../../shared/tool-validation.js';
import { dateOnly, campusInstant } from './calendar.time.js';
export const leads = [0, 5, 15, 30, 60, 1440, 10080];
export function lead(value: unknown) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'number' || !leads.includes(value))
    v.invalid('Choose an available reminder lead time.');
  return value;
}
export function event(value: unknown, update = false) {
  const f = v.fields(value, [
    'title',
    'details',
    'location',
    'allDay',
    'start',
    'end',
    'reminderMinutes',
    ...(update ? ['revision'] : ['requestKey']),
  ]);
  if (typeof f.allDay !== 'boolean') v.invalid();
  const start = f.allDay
      ? dateOnly(f.start)
      : campusInstant(f.start).toISOString(),
    end = f.allDay ? dateOnly(f.end) : campusInstant(f.end).toISOString();
  if (end <= start || Date.parse(end) - Date.parse(start) > 366 * 86400000)
    v.invalid('End must be after start, within one year.');
  if (
    update &&
    (!Number.isSafeInteger(f.revision) ||
      Number(f.revision) < 1 ||
      Number(f.revision) >= 2147483647)
  )
    v.invalid();
  return {
    title: v.text(f.title, 160, true)!,
    details: v.text(f.details, 4000),
    location: v.text(f.location, 200),
    allDay: f.allDay,
    start,
    end,
    reminderMinutes: lead(f.reminderMinutes),
    revision: update ? Number(f.revision) : null,
    requestKey: update ? null : v.requestKey(f.requestKey),
  };
}
export function range(value: unknown) {
  const f = v.fields(value, ['from', 'to']);
  const from = dateOnly(f.from),
    to = dateOnly(f.to);
  if (to <= from || Date.parse(to) - Date.parse(from) > 93 * 86400000)
    v.invalid('Choose a range of at most 93 days.');
  return { from, to };
}
export type EventInput = ReturnType<typeof event>;
