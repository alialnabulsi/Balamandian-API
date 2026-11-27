import type { Pool } from 'pg';
import {
  invalid,
  lockMembers,
  missing,
  transaction,
} from '../community/community.shared.js';
import {
  academicSpace,
  allowsAudio,
  restricted,
  touchThread,
} from '../messaging/messaging.policy.js';
import {
  appendEvent,
  attachImages,
} from '../messaging/messaging.repository.js';

export class AcademicSpaces {
  constructor(private readonly pool: Pool) {}

  async capabilities(viewer: string) {
    const result = await this.pool.query<{ student: boolean }>(
      `SELECT 'student'=ANY(roles) AS student FROM public.user_profile WHERE user_id=$1`,
      [viewer],
    );
    return { canCreateRoom: result.rows[0]?.student === true };
  }

  async courses(search: string, after: string | null) {
    const { rows } = await this.pool.query<{ code: string }>(
      `SELECT c.code,c.name,
      COALESCE((SELECT string_agg(d.name,', ' ORDER BY d.name) FROM public.academic_course_department x
        JOIN public.academic_department d ON d.id=x.department_id WHERE x.course_code=c.code),'') AS department
      FROM public.academic_course c WHERE c.active AND ($2::text IS NULL OR c.code>$2)
        AND (strpos(lower(c.code||' '||c.name),lower($1))>0 OR EXISTS(
          SELECT 1 FROM public.academic_course_department x JOIN public.academic_department d ON d.id=x.department_id
          WHERE x.course_code=c.code AND strpos(lower(d.name||' '||d.code),lower($1))>0))
      ORDER BY c.code LIMIT 31`,
      [search, after],
    );
    return {
      items: rows.slice(0, 30),
      next: rows.length > 30 ? rows[29]!.code : null,
    };
  }

  async discovery(
    viewer: string,
    kind: 'channel' | 'study',
    search: string,
    cursor: string | null,
    id: string | null = null,
  ) {
    const { rows } = await this.pool.query<{
      id: string;
      kind: 'channel' | 'study';
    }>(
      `SELECT c.id,c.kind,c.title,c.description,
      d.name AS department, d.code AS "departmentCode",co.code AS "courseCode",co.name AS "courseName",
      COALESCE((SELECT string_agg(d2.name,', ' ORDER BY d2.name) FROM public.academic_course_department x
        JOIN public.academic_department d2 ON d2.id=x.department_id WHERE x.course_code=c.course_code), d.name) AS affiliation,
      COALESCE(m.state='active',false) AS joined,m.removed_at IS NULL AS "canJoin",c.send_policy AS "sendPolicy",
      (SELECT count(*)::int FROM public.chat_member own WHERE own.conversation_id=c.id AND own.state='active') AS "memberCount",
      CASE WHEN icon.id IS NOT NULL THEN jsonb_build_object('id',icon.id,'width',icon.width,'height',icon.height) END AS image
      FROM public.chat_conversation c LEFT JOIN public.academic_department d ON d.id=c.department_id
      LEFT JOIN public.academic_course co ON co.code=c.course_code
      LEFT JOIN public.chat_member m ON m.conversation_id=c.id AND m.user_id=$1
      LEFT JOIN public.community_media icon ON icon.chat_group_id=c.id AND icon.ready
      WHERE c.kind=$2 AND c.closed_at IS NULL AND ($5::uuid IS NULL OR c.id=$5)
        AND ($4::uuid IS NULL OR (c.activity_at,c.id)<((SELECT activity_at FROM public.chat_conversation WHERE id=$4),$4))
        AND (strpos(lower(concat_ws(' ',c.title,d.name,d.code,co.code,co.name)),lower($3))>0 OR EXISTS(
          SELECT 1 FROM public.academic_course_department x JOIN public.academic_department d2 ON d2.id=x.department_id
          WHERE x.course_code=c.course_code AND strpos(lower(d2.name||' '||d2.code),lower($3))>0))
      ORDER BY c.activity_at DESC,c.id DESC LIMIT 31`,
      [viewer, kind, search, cursor, id],
    );
    return {
      items: rows
        .slice(0, 30)
        .map((row) => ({ ...row, audioEligible: allowsAudio(row.kind) })),
      next: rows.length > 30 ? rows[29]!.id : null,
    };
  }

  async create(
    viewer: string,
    id: string,
    course: string,
    title: string,
    description: string,
    image: string | null,
  ) {
    return transaction(this.pool, async (db) => {
      await lockMembers(db, viewer);
      const existing = await db.query(
        `SELECT 1 FROM public.chat_conversation
        WHERE id=$1 AND initiator_id=$2 AND kind='study' AND course_code=$3 AND closed_at IS NULL`,
        [id, viewer, course],
      );
      if (existing.rowCount) return { id };
      const student = await db.query(
        `SELECT 1 FROM public.user_profile WHERE user_id=$1 AND 'student'=ANY(roles) FOR SHARE`,
        [viewer],
      );
      if (!student.rowCount)
        restricted('Only verified students can create study rooms.');
      const valid = await db.query(
        'SELECT 1 FROM public.academic_course WHERE code=$1 AND active FOR SHARE',
        [course],
      );
      if (!valid.rowCount)
        invalid('Select a current course from the university catalog.');
      const result = await db.query(
        `INSERT INTO public.chat_conversation(id,kind,course_code,title,description,initiator_id)
        VALUES($1,'study',$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
        [id, course, title, description, viewer],
      );
      if (!result.rowCount)
        invalid('That room identifier has already been used.');
      await db.query(
        "INSERT INTO public.chat_member(conversation_id,user_id,role) VALUES ($1,$2,'owner')",
        [id, viewer],
      );
      if (image) await attachImages(db, viewer, [image], id, 'chat_group_id');
      await appendEvent(db, id, 'The study room opened');
      return { id };
    });
  }

  async join(viewer: string, id: string) {
    return transaction(this.pool, async (db) => {
      await lockMembers(db, viewer);
      const { rows } = await db.query<{
        kind: 'channel' | 'study';
        seq: string;
      }>(
        `SELECT kind,last_seq::text AS seq FROM public.chat_conversation
        WHERE id=$1 AND kind IN ('channel','study') AND closed_at IS NULL FOR UPDATE`,
        [id],
      );
      if (!rows[0] || !academicSpace(rows[0].kind)) missing();
      const membership = (
        await db.query<{ state: string; removed_at: Date | null }>(
          `SELECT state,removed_at FROM public.chat_member
        WHERE conversation_id=$1 AND user_id=$2`,
          [id, viewer],
        )
      ).rows[0];
      if (membership?.state === 'active') return { id };
      if (membership?.removed_at)
        restricted('Membership was revoked by an administrator.');
      await db.query(
        `INSERT INTO public.chat_member(conversation_id,user_id,read_seq,delivered_seq,announcement_read_seq) VALUES($1,$2,$3,$3,$3)
        ON CONFLICT(conversation_id,user_id) DO UPDATE SET state='active',archived=false,marked_unread=false,
        read_seq=excluded.read_seq,delivered_seq=excluded.delivered_seq,announcement_read_seq=excluded.announcement_read_seq`,
        [id, viewer, rows[0].seq],
      );
      await touchThread(db, id);
      return { id };
    });
  }
}
