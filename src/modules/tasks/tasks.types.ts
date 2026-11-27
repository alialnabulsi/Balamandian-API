export type TaskStatus = 'todo' | 'in_progress' | 'done';

export interface Task {
  id: string;
  title: string;
  details: string | null;
  status: TaskStatus;
  createdAt: string;
  updatedAt: string;
}

export interface CreateTask {
  title: string;
  details: string | null;
  status: TaskStatus;
}

export interface UpdateTask {
  title?: string;
  details?: string | null;
  status?: TaskStatus;
}

export interface TaskPageOptions {
  page: number;
  limit: number;
}

export interface TaskPageRows {
  items: Task[];
  total: number;
  completed: number;
}

export interface TaskPersistence {
  list(userId: string, options: TaskPageOptions): Promise<TaskPageRows>;
  find(userId: string, id: string): Promise<Task | undefined>;
  create(userId: string, input: CreateTask): Promise<Task>;
  update(
    userId: string,
    id: string,
    input: UpdateTask,
  ): Promise<Task | undefined>;
  delete(userId: string, id: string): Promise<boolean>;
}
