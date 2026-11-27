import type { AppUser } from '../auth/auth.types.js';
import type { ProfileService } from '../profile/profile.service.js';
import { HttpError } from '../../shared/http-error.js';
import type {
  CreateTask,
  TaskPageOptions,
  TaskPersistence,
  UpdateTask,
} from './tasks.types.js';

function found<T>(value: T | undefined): T {
  if (value === undefined)
    throw new HttpError(404, 'TASK_NOT_FOUND', 'This task is unavailable.');
  return value;
}

export class TaskService {
  constructor(
    private readonly repository: TaskPersistence,
    private readonly profiles: Pick<ProfileService, 'own'>,
  ) {}

  async requireEligible(user: AppUser) {
    // Reuse persisted SIS identity and existing recoverable legacy hydration.
    // No role is accepted from request fields, tokens or public-profile labels.
    const profile = await this.profiles.own(user);
    if (
      !profile.account.institutionalRoles.some(
        (role) => role === 'student' || role === 'advisor',
      )
    ) {
      throw new HttpError(
        403,
        'TASKS_FORBIDDEN',
        'To-do Planner is available to student and advisor accounts.',
      );
    }
  }

  async list(userId: string, options: TaskPageOptions) {
    const rows = await this.repository.list(userId, options);
    const totalPages = Math.ceil(rows.total / options.limit);
    return {
      items: rows.items,
      pagination: {
        ...options,
        totalItems: rows.total,
        totalPages,
        hasNextPage: options.page < totalPages,
        hasPreviousPage: options.page > 1,
      },
      progress: {
        totalTasks: rows.total,
        completedTasks: rows.completed,
        percentage:
          rows.total === 0
            ? 0
            : Math.round((rows.completed / rows.total) * 10000) / 100,
      },
    };
  }

  async find(userId: string, id: string) {
    return found(await this.repository.find(userId, id));
  }

  create(userId: string, input: CreateTask) {
    return this.repository.create(userId, input);
  }

  async update(userId: string, id: string, input: UpdateTask) {
    return found(await this.repository.update(userId, id, input));
  }

  async delete(userId: string, id: string) {
    if (!(await this.repository.delete(userId, id))) found(undefined);
  }
}
