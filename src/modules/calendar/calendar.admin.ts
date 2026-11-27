import type { Pool } from 'pg';
import { requireOperator } from '../../shared/tools-access.js';
import * as v from '../../shared/tool-validation.js';
import { event } from './calendar.validators.js';
export async function importPublished(
  pool: Pool,
  actor: string,
  value: unknown,
  category: 'academic' | 'university',
) {
  requireOperator(actor, 'super');
  const f = v.fields(value, [
    'academicYear',
    'sourceUrl',
    'sourceLabel',
    'events',
  ]);
  const label = v.text(f.sourceLabel, 160, true)!,
    year = v.text(f.academicYear, 9);
  if (
    category === 'academic' &&
    (!year || !/^20[0-9]{2}-20[0-9]{2}$/.test(year))
  )
    v.invalid();
  if (typeof f.sourceUrl !== 'string') v.invalid();
  let url: URL;
  try {
    url = new URL(f.sourceUrl);
  } catch {
    v.invalid();
  }
  if (url.protocol !== 'https:' || url.username || url.password) v.invalid();
  if (!Array.isArray(f.events) || f.events.length < 1 || f.events.length > 500)
    v.invalid();
  const keys = new Set<string>();
  const rows = f.events.map((value: unknown) => {
    const e = v.fields(value, [
      'key',
      'title',
      'start',
      'end',
      'allDay',
      'details',
      'location',
    ]);
    const key = v.text(e.key, 120, true)!;
    if (keys.has(key)) v.invalid();
    keys.add(key);
    const { key: _key, ...body } = e;
    void _key;
    return { key, input: event({ ...body, requestKey: '0'.repeat(32) }) };
  });
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    for (const { key, input: e } of rows) {
      const changed = await c.query(
        `INSERT INTO public.calendar_event(category,title,details,location,all_day,start_date,end_date,starts_at,ends_at,source_key,source_url,academic_year,source_label) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT(source_key) DO UPDATE SET title=$2,details=$3,location=$4,all_day=$5,start_date=$6,end_date=$7,starts_at=$8,ends_at=$9,source_url=$11,academic_year=$12,source_label=$13,revision=calendar_event.revision+1,updated_at=CURRENT_TIMESTAMP WHERE calendar_event.category=$1`,
        [
          category,
          e.title,
          e.details,
          e.location,
          e.allDay,
          e.allDay ? e.start : null,
          e.allDay ? e.end : null,
          e.allDay ? null : e.start,
          e.allDay ? null : e.end,
          key,
          url.href,
          year,
          label,
        ],
      );
      if (!changed.rowCount)
        v.conflict('This source key belongs to another published category.');
    }
    await c.query(
      `INSERT INTO moderation.audit(subject,action,reason,details) VALUES ($1,$2,'Tools operator calendar import',jsonb_build_object('record',$3::text))`,
      [actor, 'calendar_import_' + category, year ?? label],
    );
    await c.query('COMMIT');
    return rows.length;
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}

export async function unpublish(pool: Pool, actor: string, id: string) {
  requireOperator(actor, 'super');
  v.uuid(id);
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    if (
      !(
        await c.query(
          'DELETE FROM public.calendar_event WHERE id=$1 AND user_id IS NULL',
          [id],
        )
      ).rowCount
    )
      v.missing();
    await c.query(
      "INSERT INTO moderation.audit(subject,action,reason,details) VALUES($1,'calendar_unpublish','Tools operator unpublish',jsonb_build_object('record',$2::text))",
      [actor, id],
    );
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}
