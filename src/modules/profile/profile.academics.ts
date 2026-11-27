import { HttpError } from '../../shared/http-error.js';
import type { OwnProfile } from './profile.types.js';

// The deployed SIS member/verify contracts contain identity metadata only.
// Do not manufacture a period, scale, counted credits, or a sync timestamp.
export function savedAcademicSummary(profile: OwnProfile) {
  if (!profile.account.institutionalRoles.includes('student')) {
    throw new HttpError(
      403,
      'ACADEMICS_FORBIDDEN',
      'Academic results are available only to student accounts.',
    );
  }
  return {
    availability: 'unavailable' as const,
    reason: 'SIS_RESULTS_NOT_PROVIDED' as const,
    source: 'sis' as const,
    syncedAt: null,
    summary: null,
  };
}
