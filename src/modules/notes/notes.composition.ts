import type { Pool } from 'pg';
import type { ManagedMedia } from '../../shared/managed-media.js';
import type { ProfileService } from '../profile/profile.service.js';
import { NotesRepository } from './notes.repository.js';
import { NotesService } from './notes.service.js';
export function createNotesDependencies(
  pool: Pool,
  profile: ProfileService,
  media?: ManagedMedia,
) {
  return {
    service: new NotesService(new NotesRepository(pool, media), profile),
  };
}
