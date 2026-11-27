import type { AppUser } from '../auth/auth.types.js';
import type { ProfileService } from '../profile/profile.service.js';
import { requireToolMember } from '../../shared/tools-access.js';
import { CalendarRepository } from './calendar.repository.js';
export class CalendarService {
  constructor(
    readonly repository: CalendarRepository,
    private readonly profiles: Pick<ProfileService, 'own'>,
  ) {}
  eligible(user: AppUser) {
    return requireToolMember(this.profiles, user);
  }
}
