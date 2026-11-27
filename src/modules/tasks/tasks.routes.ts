import { json, Router } from 'express';
import type { AuthService } from '../auth/auth.service.js';
import { sessionAuthentication } from '../auth/auth.middleware.js';
import { TaskController } from './tasks.controller.js';
import { TaskRateLimiter, jsonType, noBody } from './tasks.middleware.js';
import type { TaskService } from './tasks.service.js';

export function createTaskRouter(service: TaskService, auth: AuthService) {
  const router = Router();
  const controller = new TaskController(service);
  const mutation = new TaskRateLimiter().middleware();
  const body = json({ limit: '16kb', strict: true, inflate: false });
  router.use(sessionAuthentication(auth), controller.eligible);
  router.get('/', noBody, controller.list);
  router.get('/:taskId', noBody, controller.find);
  router.post('/', mutation, jsonType, body, controller.create);
  router.patch('/:taskId', mutation, jsonType, body, controller.update);
  router.delete('/:taskId', mutation, noBody, controller.delete);
  return router;
}
