import type { Pool } from 'pg';
import type {
  CreateTask,
  Task,
  TaskPageOptions,
  TaskPersistence,
  TaskStatus,
  UpdateTask,
} from './tasks.types.js';

interface TaskRow {
  id: string;
  title: string;
  details: string | null;
  status: TaskStatus;
  created_at: Date;
  updated_at: Date;
}

const columns = 'id, title, details, status, created_at, updated_at';

function dto(row: TaskRow): Task {
  return {
    id: row.id,
    title: row.title,
    details: row.details,
    status: row.status,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export class TaskRepository implements TaskPersistence {
  constructor(private readonly pool: Pool) {}

  async list(userId: string, options: TaskPageOptions) {
    // Page and global progress share one statement snapshot, including empty pages.
    const result = await this.pool.query<
      TaskRow & { total: string; completed: string }
    >(
      `SELECT totals.total, totals.completed, page.*
       FROM (SELECT count(*) AS total, count(*) FILTER (WHERE status='done') AS completed
             FROM public.user_task WHERE user_id=$1) totals
       LEFT JOIN LATERAL (
         SELECT ${columns} FROM public.user_task WHERE user_id=$1
         ORDER BY created_at ASC, id ASC LIMIT $2 OFFSET $3
       ) page ON true
       ORDER BY page.created_at ASC, page.id ASC`,
      [userId, options.limit, (options.page - 1) * options.limit],
    );
    return {
      items: result.rows.filter((row) => row.id != null).map(dto),
      total: Number(result.rows[0]?.total ?? 0),
      completed: Number(result.rows[0]?.completed ?? 0),
    };
  }

  async find(userId: string, id: string) {
    const result = await this.pool.query<TaskRow>(
      `SELECT ${columns} FROM public.user_task WHERE user_id=$1 AND id=$2`,
      [userId, id],
    );
    return result.rows[0] ? dto(result.rows[0]) : undefined;
  }

  async create(userId: string, input: CreateTask) {
    const result = await this.pool.query<TaskRow>(
      `INSERT INTO public.user_task (user_id, title, details, status)
       VALUES ($1,$2,$3,$4) RETURNING ${columns}`,
      [userId, input.title, input.details, input.status],
    );
    return dto(result.rows[0]!);
  }

  async update(userId: string, id: string, input: UpdateTask) {
    const result = await this.pool.query<TaskRow>(
      `UPDATE public.user_task SET
         title=COALESCE($3,title),
         details=CASE WHEN $4 THEN $5::text ELSE details END,
         status=COALESCE($6,status),
         updated_at=GREATEST(clock_timestamp(), updated_at)
       WHERE user_id=$1 AND id=$2 RETURNING ${columns}`,
      [
        userId,
        id,
        input.title ?? null,
        Object.hasOwn(input, 'details'),
        input.details ?? null,
        input.status ?? null,
      ],
    );
    return result.rows[0] ? dto(result.rows[0]) : undefined;
  }

  async delete(userId: string, id: string) {
    const result = await this.pool.query(
      'DELETE FROM public.user_task WHERE user_id=$1 AND id=$2',
      [userId, id],
    );
    return result.rowCount === 1;
  }
}
