import { normalizePrivateUpload } from '../../shared/private-upload.js';
import type { AppUser } from '../auth/auth.types.js';
import type { ProfileService } from '../profile/profile.service.js';
import { HttpError } from '../../shared/http-error.js';
import { NotesRepository } from './notes.repository.js';
import * as v from './notes.validators.js';
export class NotesService {
  constructor(
    private readonly repository: NotesRepository,
    private readonly profiles: Pick<ProfileService, 'own'>,
  ) {}
  async eligible(user: AppUser) {
    const p = await this.profiles.own(user);
    if (
      !p.account.institutionalRoles.some(
        (r) => r === 'student' || r === 'advisor',
      )
    )
      throw new HttpError(
        403,
        'NOTES_FORBIDDEN',
        'My Notes is available to student and advisor accounts.',
      );
  }
  folders(owner: string) {
    return this.repository.folders(owner);
  }
  folder(owner: string, id: string | null, input: ReturnType<typeof v.folder>) {
    return this.repository.folder(owner, id, input);
  }
  deleteFolder(owner: string, id: string) {
    return this.repository.deleteFolder(owner, id);
  }
  list(owner: string, options: ReturnType<typeof v.query>) {
    return this.repository.list(owner, options);
  }
  find(owner: string, id: string) {
    return this.repository.find(owner, id);
  }
  save(owner: string, id: string | null, input: ReturnType<typeof v.note>) {
    return this.repository.save(owner, id, input);
  }
  delete(owner: string, id: string, revision: number) {
    return this.repository.delete(owner, id, revision);
  }
  attachment(owner: string, note: string, id: string) {
    return this.repository.attachment(owner, note, id);
  }
  deleteAttachment(owner: string, note: string, id: string) {
    return this.repository.deleteAttachment(owner, note, id);
  }
  async upload(
    owner: string,
    note: string,
    key: unknown,
    type: unknown,
    filename: unknown,
    raw: unknown,
  ) {
    const file = await normalizePrivateUpload(key, type, filename, raw);
    return this.repository.upload(
      owner,
      note,
      file.key,
      file.hash,
      file.filename,
      file.mediaType,
      file.bytes,
    );
  }
}
