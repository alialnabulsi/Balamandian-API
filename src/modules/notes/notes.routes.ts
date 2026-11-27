import { Router, json, raw } from 'express';
import type { AuthService } from '../auth/auth.service.js';
import { sessionAuthentication } from '../auth/auth.middleware.js';
import { jsonType, noBody } from '../tasks/tasks.middleware.js';
import { ProfileRateLimiter } from '../profile/profile.middleware.js';
import { NotesService } from './notes.service.js';
import { NotesController } from './notes.controller.js';
export function createNotesRouter(service: NotesService, auth: AuthService) {
  const r = Router(),
    c = new NotesController(service),
    mutation = new ProfileRateLimiter(180, 60000).middleware();
  const body = json({ limit: '600kb', strict: true, inflate: false });
  r.use(
    sessionAuthentication(auth),
    c.eligible,
    new ProfileRateLimiter(600, 60000).middleware(),
  );
  r.get('/folders', noBody, c.folders);
  r.post('/folders', mutation, jsonType, body, c.createFolder);
  r.patch('/folders/:folderId', mutation, jsonType, body, c.updateFolder);
  r.delete('/folders/:folderId', mutation, noBody, c.deleteFolder);
  r.get('/', noBody, c.list);
  r.post('/', mutation, jsonType, body, c.create);
  r.get('/:noteId', noBody, c.find);
  r.patch('/:noteId', mutation, jsonType, body, c.update);
  r.delete('/:noteId', mutation, noBody, c.delete);
  r.post(
    '/:noteId/attachments',
    mutation,
    raw({
      type: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'],
      limit: '5mb',
      inflate: false,
    }),
    c.upload,
  );
  r.get('/:noteId/attachments/:attachmentId', noBody, c.download);
  r.delete(
    '/:noteId/attachments/:attachmentId',
    mutation,
    noBody,
    c.deleteAttachment,
  );
  return r;
}
