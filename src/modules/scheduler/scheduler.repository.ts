import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import * as v from '../../shared/tool-validation.js';
import * as validators from './scheduler.validators.js';
import type {
  Semester,
  Snapshot,
  Offerings,
  MemberAcademic,
  ScheduleSnapshot,
  ScheduleOption,
} from './scheduler.types.js';
function stable(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value && typeof value === 'object')
    return (
      '{' +
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => JSON.stringify(k) + ':' + stable(v))
        .join(',') +
      '}'
    );
  return JSON.stringify(value);
}
const semesterCols = `id,label,phase,to_char(starts_on,'YYYY-MM-DD') AS "startsOn",to_char(ends_on,'YYYY-MM-DD') AS "endsOn",registration_opens_at AS "registrationOpensAt",registration_closes_at AS "registrationClosesAt",source,version`;
export class SchedulerRepository {
  constructor(readonly pool: Pool) {}
  async periodsFresh() {
    return Boolean(
      (
        await this.pool.query(
          "SELECT 1 FROM public.sis_academic_sync_state WHERE scope='semesters' AND last_success_at>CURRENT_TIMESTAMP-interval '5 minutes'",
        )
      ).rowCount,
    );
  }
  async importSemesters(rows: Semester[], markFresh = true) {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      for (const term of [...rows].sort((a, b) => a.id.localeCompare(b.id))) {
        const prior = (
          await c.query<Semester>(
            `SELECT ${semesterCols} FROM public.scheduler_semester WHERE id=$1 FOR UPDATE`,
            [term.id],
          )
        ).rows[0];
        const s = {
          ...term,
          registrationOpensAt:
            term.registrationOpensAt ?? prior?.registrationOpensAt ?? null,
          registrationClosesAt:
            term.registrationClosesAt ?? prior?.registrationClosesAt ?? null,
        };
        if (s.registrationOpensAt) {
          s.source = 'sis; application registration configuration';
          s.version = createHash('sha256')
            .update(stable({ ...s, version: undefined }))
            .digest('hex');
        }
        await c.query(
          `INSERT INTO public.scheduler_semester(id,label,phase,registration_opens_at,registration_closes_at,source,version,starts_on,ends_on) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(id) DO UPDATE SET label=$2,phase=$3,registration_opens_at=$4,registration_closes_at=$5,source=$6,version=$7,starts_on=$8,ends_on=$9,updated_at=CURRENT_TIMESTAMP`,
          [
            s.id,
            s.label,
            s.phase,
            s.registrationOpensAt,
            s.registrationClosesAt,
            s.source,
            s.version,
            s.startsOn ?? null,
            s.endsOn ?? null,
          ],
        );
      }
      if (markFresh)
        await c.query(
          "INSERT INTO public.sis_academic_sync_state(scope) VALUES('semesters') ON CONFLICT(scope) DO UPDATE SET last_success_at=CURRENT_TIMESTAMP",
        );
      await c.query('COMMIT');
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
  }
  async semesters() {
    return (
      await this.pool.query<Semester>(
        `SELECT ${semesterCols} FROM public.scheduler_semester ORDER BY CASE WHEN registration_opens_at<=CURRENT_TIMESTAMP AND registration_closes_at>CURRENT_TIMESTAMP THEN 0 WHEN phase='current' THEN 1 WHEN phase='past' THEN 2 ELSE 3 END,starts_on DESC NULLS LAST,registration_opens_at DESC NULLS LAST,id DESC`,
      )
    ).rows;
  }
  async semester(id: string) {
    const s = (
      await this.pool.query<Semester>(
        `SELECT ${semesterCols} FROM public.scheduler_semester WHERE id=$1`,
        [id],
      )
    ).rows[0];
    if (!s) v.missing();
    return s;
  }
  async snapshots(owner: string, semester: string) {
    const [o, m] = await Promise.all([
      this.pool.query<Snapshot<Offerings>>(
        'SELECT data,source,version,synced_at AS "syncedAt" FROM public.scheduler_offering_cache WHERE semester_id=$1',
        [semester],
      ),
      this.pool.query<Snapshot<MemberAcademic>>(
        'SELECT data,source,version,synced_at AS "syncedAt" FROM public.scheduler_member_cache WHERE user_id=$1 AND semester_id=$2',
        [owner, semester],
      ),
    ]);
    const offerings = o.rows[0],
      member = m.rows[0];
    if (offerings) offerings.data = validators.offerings(offerings.data);
    if (member) member.data = validators.member(member.data);
    return { offerings: offerings ?? null, member: member ?? null };
  }
  async cache(owner: string, semester: string, snapshot: ScheduleSnapshot) {
    for (const source of [snapshot.offerings, snapshot.member]) {
      v.text(source.source, 400, true);
      validators.code(source.version, 120);
      if (
        !(source.syncedAt instanceof Date) ||
        !Number.isFinite(source.syncedAt.getTime()) ||
        source.syncedAt.getTime() > Date.now() + 60000
      )
        v.invalid('Invalid academic source timestamp.');
    }
    const offers = validators.offerings(snapshot.offerings.data),
      member = validators.member(snapshot.member.data);
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(
        'SELECT id FROM public.scheduler_semester WHERE id=$1 FOR UPDATE',
        [semester],
      );
      const oldOffers = (
        await c.query<{ data: Offerings; version: string }>(
          'SELECT data,version FROM public.scheduler_offering_cache WHERE semester_id=$1',
          [semester],
        )
      ).rows[0];
      const oldMember = (
        await c.query<{ data: MemberAcademic; version: string }>(
          'SELECT data,version FROM public.scheduler_member_cache WHERE user_id=$1 AND semester_id=$2',
          [owner, semester],
        )
      ).rows[0];
      if (
        (oldOffers?.version === snapshot.offerings.version &&
          stable(oldOffers.data) !== stable(offers)) ||
        (oldMember?.version === snapshot.member.version &&
          stable(oldMember.data) !== stable(member))
      )
        v.conflict('Changed source data requires a new source version.');
      await c.query(
        'INSERT INTO public.scheduler_offering_cache(semester_id,data,source,version,synced_at) VALUES($1,$2,$3,$4,$5) ON CONFLICT(semester_id) DO UPDATE SET data=$2,source=$3,version=$4,synced_at=$5',
        [
          semester,
          offers,
          snapshot.offerings.source,
          snapshot.offerings.version,
          snapshot.offerings.syncedAt,
        ],
      );
      await c.query(
        'INSERT INTO public.scheduler_member_cache(user_id,semester_id,data,source,version,synced_at) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(user_id,semester_id) DO UPDATE SET data=$3,source=$4,version=$5,synced_at=$6',
        [
          owner,
          semester,
          member,
          snapshot.member.source,
          snapshot.member.version,
          snapshot.member.syncedAt,
        ],
      );
      if (member.registration === 'registered')
        await c.query(
          'DELETE FROM public.calendar_event WHERE user_id=$1 AND id IN (SELECT reminder_event_id FROM public.scheduler_draft WHERE user_id=$1 AND semester_id=$2)',
          [owner, semester],
        );
      await c.query('COMMIT');
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
  }
  async draft(owner: string, semester: string) {
    return (
      (
        await this.pool.query<{
          option: ScheduleOption;
          targetCredits: string;
          offeringVersion: string;
          memberVersion: string;
          semesterVersion: string;
          revision: number;
          updatedAt: Date;
        }>(
          `SELECT option,credit_target AS "targetCredits",offering_version AS "offeringVersion",member_version AS "memberVersion",semester_version AS "semesterVersion",revision,updated_at AS "updatedAt" FROM public.scheduler_draft WHERE user_id=$1 AND semester_id=$2`,
          [owner, semester],
        )
      ).rows[0] ?? null
    );
  }
  async save(
    owner: string,
    semester: string,
    option: ScheduleOption,
    versions: {
      offeringVersion: string;
      memberVersion: string;
      semesterVersion: string;
    },
    revision: number | null,
  ) {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(
        'SELECT id FROM public.scheduler_semester WHERE id=$1 FOR UPDATE',
        [semester],
      );
      const current = await c.query(
        "SELECT 1 FROM public.scheduler_semester s JOIN public.scheduler_offering_cache o ON o.semester_id=s.id JOIN public.scheduler_member_cache m ON m.semester_id=s.id AND m.user_id=$1 WHERE s.id=$2 AND s.version=$3 AND o.version=$4 AND m.version=$5 AND s.phase IN ('upcoming','current') AND s.registration_opens_at<=CURRENT_TIMESTAMP AND s.registration_closes_at>CURRENT_TIMESTAMP AND m.data->>'registration'='not_registered' AND m.data->>'studentRecord'='true' AND o.synced_at>CURRENT_TIMESTAMP-interval '24 hours' AND m.synced_at>CURRENT_TIMESTAMP-interval '24 hours'",
        [
          owner,
          semester,
          versions.semesterVersion,
          versions.offeringVersion,
          versions.memberVersion,
        ],
      );
      if (!current.rowCount)
        v.conflict(
          'Registration or source data changed. Refresh before saving.',
        );
      if (revision === null) {
        if (
          !(
            await c.query(
              'INSERT INTO public.scheduler_draft(user_id,semester_id,option,credit_target,offering_version,member_version,semester_version) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING',
              [
                owner,
                semester,
                option,
                option.credits,
                versions.offeringVersion,
                versions.memberVersion,
                versions.semesterVersion,
              ],
            )
          ).rowCount
        )
          v.conflict();
      } else if (
        !(
          await c.query(
            'UPDATE public.scheduler_draft SET option=$3,credit_target=$4,offering_version=$5,member_version=$6,semester_version=$7,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE user_id=$1 AND semester_id=$2 AND revision=$8',
            [
              owner,
              semester,
              option,
              option.credits,
              versions.offeringVersion,
              versions.memberVersion,
              versions.semesterVersion,
              revision,
            ],
          )
        ).rowCount
      )
        v.conflict();
      await c.query(
        `UPDATE public.calendar_event SET details=$3,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE user_id=$1 AND id IN (SELECT reminder_event_id FROM public.scheduler_draft WHERE user_id=$1 AND semester_id=$2)`,
        [
          owner,
          semester,
          'Draft only. Register in SIS; not enrolled. Courses: ' +
            option.courses
              .map((c) => c.courseId + ' / ' + c.bundle.id)
              .join(', '),
        ],
      );
      await c.query('COMMIT');
      return this.draft(owner, semester);
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
  }
  async registrationReminder(owner: string, semester: string, lead: number) {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const s = (
        await c.query<Semester>(
          `SELECT ${semesterCols} FROM public.scheduler_semester WHERE id=$1 FOR UPDATE`,
          [semester],
        )
      ).rows[0];
      if (
        !s ||
        !['upcoming', 'current'].includes(s.phase) ||
        !s.registrationOpensAt ||
        s.registrationOpensAt.getTime() > Date.now() ||
        !s.registrationClosesAt ||
        s.registrationClosesAt.getTime() - lead * 60000 <= Date.now()
      )
        v.conflict(
          'This reminder would be in the past or registration is unavailable.',
        );
      const valid = (
        await c.query<{ option: ScheduleOption }>(
          `SELECT d.option FROM public.scheduler_draft d JOIN public.scheduler_member_cache m ON m.user_id=d.user_id AND m.semester_id=d.semester_id JOIN public.scheduler_offering_cache o ON o.semester_id=d.semester_id WHERE d.user_id=$1 AND d.semester_id=$2 AND d.offering_version=o.version AND d.member_version=m.version AND d.semester_version=$3 AND m.data->>'registration'='not_registered' AND m.data->>'studentRecord'='true' AND m.synced_at>CURRENT_TIMESTAMP-interval '24 hours' AND o.synced_at>CURRENT_TIMESTAMP-interval '24 hours'`,
          [owner, semester, s.version],
        )
      ).rows[0];
      if (!valid)
        v.conflict('Save a current verified draft before adding a reminder.');
      const key = createHash('sha256')
        .update('registration/' + owner + '/' + semester)
        .digest('hex')
        .slice(0, 32);
      const details = `Draft only. Register through SIS; this is not enrollment. Courses: ${valid.option.courses.map((c) => c.courseId + ' / ' + c.bundle.id).join(', ')}`;
      const event = (
        await c.query<{ id: string }>(
          `INSERT INTO public.calendar_event(user_id,category,title,details,all_day,starts_at,ends_at,reminder_minutes,request_key) VALUES($1,'personal','Register draft in SIS (not enrolled)',$2,false,$3,$4,$5,$6) ON CONFLICT(user_id,request_key) DO UPDATE SET details=$2,starts_at=$3,ends_at=$4,reminder_minutes=$5,revision=calendar_event.revision+1,updated_at=CURRENT_TIMESTAMP RETURNING id`,
          [
            owner,
            details,
            s.registrationClosesAt,
            new Date(s.registrationClosesAt.getTime() + 60000),
            lead,
            key,
          ],
        )
      ).rows[0]!;
      await c.query(
        'UPDATE public.scheduler_draft SET reminder_event_id=$3 WHERE user_id=$1 AND semester_id=$2',
        [owner, semester, event.id],
      );
      await c.query('COMMIT');
      return {
        eventId: event.id,
        message:
          'Reminder saved for your draft. Register in SIS; you are not enrolled.',
      };
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
  }
  async deleteDraft(owner: string, semester: string, revision: number) {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(
        'SELECT id FROM public.scheduler_semester WHERE id=$1 FOR UPDATE',
        [semester],
      );
      const eligible = await c.query(
        `SELECT 1 FROM public.scheduler_semester s JOIN public.scheduler_member_cache m ON m.semester_id=s.id AND m.user_id=$1 WHERE s.id=$2 AND s.phase IN ('upcoming','current') AND s.registration_opens_at<=CURRENT_TIMESTAMP AND s.registration_closes_at>CURRENT_TIMESTAMP AND m.data->>'registration'='not_registered' AND m.data->>'studentRecord'='true' AND m.synced_at>CURRENT_TIMESTAMP-interval '24 hours'`,
        [owner, semester],
      );
      if (!eligible.rowCount)
        v.conflict(
          'Proposal changes are unavailable outside registration or after official registration.',
        );
      const row = (
        await c.query<{ reminder: string | null }>(
          'DELETE FROM public.scheduler_draft WHERE user_id=$1 AND semester_id=$2 AND revision=$3 RETURNING reminder_event_id AS reminder',
          [owner, semester, revision],
        )
      ).rows[0];
      if (!row) {
        const exists = (
          await c.query(
            'SELECT 1 FROM public.scheduler_draft WHERE user_id=$1 AND semester_id=$2',
            [owner, semester],
          )
        ).rowCount;
        if (!exists) v.missing();
        v.conflict();
      }
      if (row.reminder)
        await c.query(
          'DELETE FROM public.calendar_event WHERE user_id=$1 AND id=$2',
          [owner, row.reminder],
        );
      await c.query('COMMIT');
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
  }
}
