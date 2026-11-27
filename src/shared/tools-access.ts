import type { AppUser } from '../modules/auth/auth.types.js';
import type { ProfileService } from '../modules/profile/profile.service.js';
import { HttpError } from './http-error.js';
export async function requireToolMember(
  profiles: Pick<ProfileService, 'own'>,
  user: AppUser,
) {
  const p = await profiles.own(user);
  if (
    !p.account.institutionalRoles.some(
      (r) => r === 'student' || r === 'advisor',
    )
  )
    throw new HttpError(
      403,
      'TOOLS_FORBIDDEN',
      'This tool requires a student or advisor account.',
    );
}
export function requireOperator(
  userId: string,
  permission: 'osa' | 'super',
  env: NodeJS.ProcessEnv = process.env,
) {
  const ids = (env.TOOLS_SUPER_ADMIN_IDS ?? '').split(',').map((s) => s.trim());
  if (permission === 'osa')
    ids.push(
      ...(env.TOOLS_OSA_REVIEWER_IDS ?? '').split(',').map((s) => s.trim()),
    );
  if (!ids.includes(userId) || !/^[a-f0-9-]{36}$/i.test(userId))
    throw new HttpError(
      403,
      'ADMIN_FORBIDDEN',
      'Explicit tool administration authorization is required.',
    );
}
