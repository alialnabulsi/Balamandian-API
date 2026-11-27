import type { Pool } from 'pg';
import type { ProfileService } from '../profile/profile.service.js';
import { TaskRepository } from './tasks.repository.js';
import { TaskService } from './tasks.service.js';

export function createTaskDependencies(pool: Pool, profiles: ProfileService) {
  return { service: new TaskService(new TaskRepository(pool), profiles) };
}
