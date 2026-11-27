import type { Pool } from 'pg';
import * as v from '../../shared/tool-validation.js';
import { localMinute, reminderAt } from './calendar.time.js';
import type { EventInput } from './calendar.validators.js';
export interface CalendarEvent {
  id: string;
  category: 'academic' | 'university' | 'personal';
  title: string;
  details: string | null;
  location: string | null;
  allDay: boolean;
  startDate: string | null;
  endDate: string | null;
  startsAt: Date | null;
  endsAt: Date | null;
  sourceUrl: string | null;
  sourceLabel: string | null;
  academicYear: string | null;
  revision: number;
  reminderMinutes: number | null;
  updatedAt: Date;
}
const cols = `e.id,e.category,e.title,e.details,e.location,e.all_day AS "allDay",to_char(e.start_date,'YYYY-MM-DD') AS "startDate",to_char(e.end_date,'YYYY-MM-DD') AS "endDate",e.starts_at AS "startsAt",e.ends_at AS "endsAt",e.source_url AS "sourceUrl",e.source_label AS "sourceLabel",e.academic_year AS "academicYear",e.revision,e.updated_at AS "updatedAt"`;
export function present(e: CalendarEvent) {
  return {
    ...e,
    start: e.allDay ? e.startDate : localMinute(e.startsAt!),
    end: e.allDay ? e.endDate : localMinute(e.endsAt!),
    timezone: 'Asia/Beirut',
    reminderAt: reminderAt(e, e.reminderMinutes),
  };
}
export class CalendarRepository {
  constructor(private readonly pool: Pool) {}
  async list(owner: string | null, from: string, to: string) {
    const r = await this.pool.query<CalendarEvent>(
      `SELECT ${cols},CASE WHEN e.category='personal' THEN e.reminder_minutes ELSE r.lead_minutes END AS "reminderMinutes" FROM public.calendar_event e LEFT JOIN public.calendar_reminder r ON r.event_id=e.id AND r.user_id=$1 WHERE ${owner ? '(e.user_id=$1 OR e.user_id IS NULL)' : "e.category='academic'"} AND ((e.all_day AND e.start_date<$3::date AND e.end_date>$2::date) OR (NOT e.all_day AND e.starts_at<($3::date::timestamp AT TIME ZONE 'Asia/Beirut') AND e.ends_at>($2::date::timestamp AT TIME ZONE 'Asia/Beirut'))) ORDER BY COALESCE(e.starts_at,e.start_date::timestamp AT TIME ZONE 'Asia/Beirut'),e.id LIMIT 5001`,
      [owner, from, to],
    );
    if (r.rows.length > 5000) v.invalid('Too many events in this range.');
    return r.rows.map(present);
  }
  async read(owner: string | null, id: string) {
    const row = (
      await this.pool.query<CalendarEvent>(
        `SELECT ${cols},CASE WHEN e.category='personal' THEN e.reminder_minutes ELSE r.lead_minutes END AS "reminderMinutes" FROM public.calendar_event e LEFT JOIN public.calendar_reminder r ON r.event_id=e.id AND r.user_id=$1 WHERE e.id=$2 AND ${owner ? '(e.user_id=$1 OR e.user_id IS NULL)' : "e.category='academic'"}`,
        [owner, id],
      )
    ).rows[0];
    if (!row) v.missing();
    return present(row);
  }
  async save(owner: string, id: string | null, input: EventInput) {
    const params = [
      owner,
      input.title,
      input.details,
      input.location,
      input.allDay,
      input.allDay ? input.start : null,
      input.allDay ? input.end : null,
      input.allDay ? null : input.start,
      input.allDay ? null : input.end,
      input.reminderMinutes,
    ];
    if (id) {
      const result = await this.pool.query(
        `UPDATE public.calendar_event SET title=$2,details=$3,location=$4,all_day=$5,start_date=$6,end_date=$7,starts_at=$8,ends_at=$9,reminder_minutes=$10,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE user_id=$1 AND id=$11 AND category='personal' AND revision=$12`,
        [...params, id, input.revision],
      );
      if (!result.rowCount) {
        await this.own(owner, id);
        v.conflict();
      }
    } else {
      const inserted = await this.pool.query<{ id: string }>(
        `INSERT INTO public.calendar_event(user_id,category,title,details,location,all_day,start_date,end_date,starts_at,ends_at,reminder_minutes,request_key) VALUES ($1,'personal',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT(user_id,request_key) DO NOTHING RETURNING id`,
        [...params, input.requestKey],
      );
      id =
        inserted.rows[0]?.id ??
        (
          await this.pool.query<{ id: string }>(
            `SELECT id FROM public.calendar_event WHERE user_id=$1 AND request_key=$2`,
            [owner, input.requestKey],
          )
        ).rows[0]!.id;
    }
    const saved = await this.read(owner, id);
    if (
      input.revision === null &&
      (saved.title !== input.title ||
        saved.details !== input.details ||
        saved.location !== input.location ||
        saved.allDay !== input.allDay ||
        saved.reminderMinutes !== input.reminderMinutes ||
        (saved.allDay
          ? saved.start !== input.start || saved.end !== input.end
          : saved.startsAt!.toISOString() !== input.start ||
            saved.endsAt!.toISOString() !== input.end))
    )
      v.conflict('This creation key was already used with different content.');
    return saved;
  }
  private async own(owner: string, id: string) {
    if (
      !(
        await this.pool.query(
          "SELECT id FROM public.calendar_event WHERE user_id=$1 AND id=$2 AND category='personal'",
          [owner, id],
        )
      ).rowCount
    )
      v.missing();
  }
  async delete(owner: string, id: string, revision: number) {
    const result = await this.pool.query(
      "DELETE FROM public.calendar_event WHERE user_id=$1 AND id=$2 AND revision=$3 AND category='personal'",
      [owner, id, revision],
    );
    if (!result.rowCount) {
      await this.own(owner, id);
      v.conflict();
    }
  }
  async optIn(owner: string, id: string, minutes: number | null) {
    const e = await this.read(owner, id);
    if (e.category === 'personal') v.invalid('Use the personal event editor.');
    if (minutes === null)
      await this.pool.query(
        'DELETE FROM public.calendar_reminder WHERE user_id=$1 AND event_id=$2',
        [owner, id],
      );
    else
      await this.pool.query(
        'INSERT INTO public.calendar_reminder(user_id,event_id,lead_minutes) VALUES ($1,$2,$3) ON CONFLICT(user_id,event_id) DO UPDATE SET lead_minutes=$3,updated_at=CURRENT_TIMESTAMP',
        [owner, id, minutes],
      );
    return this.read(owner, id);
  }
  async reminders(owner: string) {
    const r = await this.pool.query<CalendarEvent>(
      `SELECT ${cols},CASE WHEN e.category='personal' THEN e.reminder_minutes ELSE r.lead_minutes END AS "reminderMinutes" FROM public.calendar_event e LEFT JOIN public.calendar_reminder r ON r.event_id=e.id AND r.user_id=$1 WHERE (e.user_id=$1 AND e.reminder_minutes IS NOT NULL) OR (e.user_id IS NULL AND r.lead_minutes IS NOT NULL) ORDER BY e.id LIMIT 2001`,
      [owner],
    );
    if (r.rows.length > 2000) v.invalid('Too many reminders.');
    return r.rows
      .map(present)
      .filter((e) => Date.parse(e.reminderAt!) > Date.now());
  }
}
