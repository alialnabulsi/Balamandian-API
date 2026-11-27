import type { AppUser } from '../auth/auth.types.js';
import type { ProfileService } from '../profile/profile.service.js';
import {
  requireToolMember,
  requireOperator,
} from '../../shared/tools-access.js';
import { normalizePrivateUpload } from '../../shared/private-upload.js';
import { LostFoundRepository } from './lost-found.repository.js';
export class LostFoundService {
  constructor(
    readonly repository: LostFoundRepository,
    private readonly profiles: Pick<ProfileService, 'own'>,
  ) {}
  eligible(user: AppUser) {
    return requireToolMember(this.profiles, user);
  }
  async upload(
    owner: string,
    key: unknown,
    type: unknown,
    name: unknown,
    bytes: unknown,
  ) {
    return this.repository.upload(
      owner,
      await normalizePrivateUpload(key, type, name, bytes),
    );
  }
  process(actor: AppUser, id: string, status: 'under_review' | 'resolved') {
    requireOperator(actor.id, 'osa');
    return this.repository.transition(actor.id, id, status, true);
  }
  queue(actor: AppUser) {
    requireOperator(actor.id, 'osa');
    return this.repository.queue();
  }
}
