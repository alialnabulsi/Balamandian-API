import { invalid } from '../../shared/tool-validation.js';
export const campusZone = 'Asia/Beirut';
const formatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: campusZone,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
export function localMinute(date: Date) {
  const parts = Object.fromEntries(
    formatter.formatToParts(date).map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}
export function dateOnly(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^20[0-9]{2}-[0-9]{2}-[0-9]{2}$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    invalid('Use a valid date between 2000 and 2099.');
  return value;
}
export function campusInstant(value: unknown): Date {
  if (
    typeof value !== 'string' ||
    !/^20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}$/.test(value)
  )
    invalid('Use a valid campus date and time.');
  dateOnly(value.slice(0, 10));
  const naive = new Date(value + 'Z');
  if (!Number.isFinite(naive.getTime())) invalid();
  const offsets = new Set<number>();
  for (const h of [-36, -24, 0, 24, 36]) {
    const sample = new Date(naive.getTime() + h * 3600000);
    offsets.add(Date.parse(localMinute(sample) + 'Z') - sample.getTime());
  }
  const candidates = [...offsets]
    .map((offset) => new Date(naive.getTime() - offset))
    .filter((d) => localMinute(d) === value);
  if (candidates.length !== 1)
    invalid(
      'This campus time is ambiguous or does not exist during a daylight-saving change. Choose another time.',
    );
  return candidates[0]!;
}
export function reminderAt(
  event: { allDay: boolean; startDate: string | null; startsAt: Date | null },
  lead: number | null,
) {
  if (lead === null) return null;
  const start = event.allDay
    ? campusInstant(event.startDate! + 'T09:00')
    : event.startsAt!;
  return new Date(start.getTime() - lead * 60000).toISOString();
}
