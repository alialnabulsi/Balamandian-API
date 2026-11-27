import type { RequestHandler } from 'express';
import { authenticatedSession } from '../auth/auth.middleware.js';
import { NotesService } from './notes.service.js';
import * as v from './notes.validators.js';
export class NotesController {
  constructor(private readonly service: NotesService) {}
  eligible: RequestHandler = async (_req, res, next) => {
    await this.service.eligible(authenticatedSession(res.locals).user);
    next();
  };
  folders: RequestHandler = async (req, res) => {
    v.query(req.query);
    res.json({
      data: await this.service.folders(
        authenticatedSession(res.locals).user.id,
      ),
    });
  };
  createFolder: RequestHandler = async (req, res) => {
    v.query(req.query);
    res.status(201).json({
      data: await this.service.folder(
        authenticatedSession(res.locals).user.id,
        null,
        v.folder(req.body, true),
      ),
    });
  };
  updateFolder: RequestHandler = async (req, res) => {
    v.query(req.query);
    res.json({
      data: await this.service.folder(
        authenticatedSession(res.locals).user.id,
        v.id(req.params.folderId),
        v.folder(req.body, false),
      ),
    });
  };
  deleteFolder: RequestHandler = async (req, res) => {
    v.query(req.query);
    await this.service.deleteFolder(
      authenticatedSession(res.locals).user.id,
      v.id(req.params.folderId),
    );
    res.status(204).end();
  };
  list: RequestHandler = async (req, res) => {
    res.json({
      data: await this.service.list(
        authenticatedSession(res.locals).user.id,
        v.query(req.query, true),
      ),
    });
  };
  find: RequestHandler = async (req, res) => {
    v.query(req.query);
    res.json({
      data: await this.service.find(
        authenticatedSession(res.locals).user.id,
        v.id(req.params.noteId),
      ),
    });
  };
  create: RequestHandler = async (req, res) => {
    v.query(req.query);
    res.status(201).json({
      data: await this.service.save(
        authenticatedSession(res.locals).user.id,
        null,
        v.note(req.body, true),
      ),
    });
  };
  update: RequestHandler = async (req, res) => {
    v.query(req.query);
    res.json({
      data: await this.service.save(
        authenticatedSession(res.locals).user.id,
        v.id(req.params.noteId),
        v.note(req.body, false),
      ),
    });
  };
  delete: RequestHandler = async (req, res) => {
    v.query(req.query);
    const h = req.get('If-Match');
    if (!h || !/^"[1-9][0-9]*"$/.test(h))
      v.invalid('Supply the note revision in If-Match.');
    await this.service.delete(
      authenticatedSession(res.locals).user.id,
      v.id(req.params.noteId),
      v.revision(Number(h.slice(1, -1))),
    );
    res.status(204).end();
  };
  upload: RequestHandler = async (req, res) => {
    v.query(req.query);
    res.status(201).json({
      data: await this.service.upload(
        authenticatedSession(res.locals).user.id,
        v.id(req.params.noteId),
        req.get('X-Upload-Id'),
        req.get('Content-Type')?.split(';')[0],
        req.get('X-Filename'),
        req.body,
      ),
    });
  };
  download: RequestHandler = async (req, res) => {
    v.query(req.query);
    const a = await this.service.attachment(
      authenticatedSession(res.locals).user.id,
      v.id(req.params.noteId),
      v.id(req.params.attachmentId),
    );
    res
      .set(
        'Content-Disposition',
        `attachment; filename="${a.filename.replaceAll('"', '_')}"`,
      )
      .type(a.media_type)
      .send(a.bytes);
  };
  deleteAttachment: RequestHandler = async (req, res) => {
    v.query(req.query);
    await this.service.deleteAttachment(
      authenticatedSession(res.locals).user.id,
      v.id(req.params.noteId),
      v.id(req.params.attachmentId),
    );
    res.status(204).end();
  };
}
