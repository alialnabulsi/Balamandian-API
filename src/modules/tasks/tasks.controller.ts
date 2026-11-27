import type { RequestHandler } from 'express';
import { authenticatedSession } from '../auth/auth.middleware.js';
import type { TaskService } from './tasks.service.js';
import * as validate from './tasks.validators.js';

export class TaskController {
  constructor(private readonly service: TaskService) {}

  eligible: RequestHandler = async (_req, res, next) => {
    await this.service.requireEligible(authenticatedSession(res.locals).user);
    next();
  };
  list: RequestHandler = async (req, res) => {
    res.json({
      data: await this.service.list(
        authenticatedSession(res.locals).user.id,
        validate.query(req.query, true),
      ),
    });
  };
  find: RequestHandler = async (req, res) => {
    validate.query(req.query);
    res.json({
      data: await this.service.find(
        authenticatedSession(res.locals).user.id,
        validate.taskId(req.params.taskId),
      ),
    });
  };
  create: RequestHandler = async (req, res) => {
    validate.query(req.query);
    res.status(201).json({
      data: await this.service.create(
        authenticatedSession(res.locals).user.id,
        validate.create(req.body),
      ),
    });
  };
  update: RequestHandler = async (req, res) => {
    validate.query(req.query);
    res.json({
      data: await this.service.update(
        authenticatedSession(res.locals).user.id,
        validate.taskId(req.params.taskId),
        validate.update(req.body),
      ),
    });
  };
  delete: RequestHandler = async (req, res) => {
    validate.query(req.query);
    await this.service.delete(
      authenticatedSession(res.locals).user.id,
      validate.taskId(req.params.taskId),
    );
    res.status(204).end();
  };
}
