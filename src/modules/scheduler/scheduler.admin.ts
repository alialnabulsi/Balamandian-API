import type { Semester } from './scheduler.types.js';
import type { Pool } from 'pg';
import { requireOperator } from '../../shared/tools-access.js';
import * as v from '../../shared/tool-validation.js';
import { code } from './scheduler.validators.js';
export async function configureSemester(
  pool: Pool,
  actor: string,
  value: unknown,
) {
  requireOperator(actor, 'super');
  const f = v.fields(value, [
    'id',
    'label',
    'phase',
    'registrationOpensAt',
    'registrationClosesAt',
    'source',
    'version',
  ]);
  const id = code(f.id),
    label = v.text(f.label, 120, true)!,
    source = v.text(f.source, 400, true)!,
    version = code(f.version, 120);
  if (f.phase !== 'upcoming' && f.phase !== 'current' && f.phase !== 'past')
    v.invalid();
  const instant = (x: unknown) => {
    if (x === null) return null;
    if (
      typeof x !== 'string' ||
      !/^20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?(Z|[+-]\d{2}:\d{2})$/.test(
        x,
      ) ||
      !Number.isFinite(Date.parse(x))
    )
      v.invalid();
    return new Date(x);
  };
  const opens = instant(f.registrationOpensAt),
    closes = instant(f.registrationClosesAt);
  if (
    (opens === null) !== (closes === null) ||
    (opens && closes && closes <= opens)
  )
    v.invalid();
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    // Serialize configuration changes with cache/draft saves. A source version is
    // immutable, so stale drafts cannot silently match a different registration window.
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [id]);
    const prior = (
      await c.query<Semester>(
        `SELECT id,label,phase,registration_opens_at AS "registrationOpensAt",registration_closes_at AS "registrationClosesAt",source,version FROM public.scheduler_semester WHERE id=$1 FOR UPDATE`,
        [id],
      )
    ).rows[0];
    if (
      prior?.version === version &&
      (prior.label !== label ||
        prior.phase !== f.phase ||
        prior.source !== source ||
        prior.registrationOpensAt?.getTime() !== opens?.getTime() ||
        prior.registrationClosesAt?.getTime() !== closes?.getTime())
    )
      v.conflict(
        'Changed semester configuration requires a new source version.',
      );
    await c.query(
      'INSERT INTO public.scheduler_semester(id,label,phase,registration_opens_at,registration_closes_at,source,version) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(id) DO UPDATE SET label=$2,phase=$3,registration_opens_at=$4,registration_closes_at=$5,source=$6,version=$7,updated_at=CURRENT_TIMESTAMP',
      [id, label, f.phase, opens, closes, source, version],
    );
    await c.query(
      "INSERT INTO moderation.audit(subject,action,reason,details) VALUES($1,'semester_configuration','Tools operator semester configuration',jsonb_build_object('record',$2::text))",
      [actor, id],
    );
    await c.query('COMMIT');
    return id;
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}
