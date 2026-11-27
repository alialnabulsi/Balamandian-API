import type { AppUser } from '../auth/auth.types.js';
import type { ProfileService } from '../profile/profile.service.js';
import type { SisScheduleGateway } from '../../integrations/sis/sis.schedule.js';
import { requireToolMember } from '../../shared/tools-access.js';
import * as v from '../../shared/tool-validation.js';
import { SchedulerRepository } from './scheduler.repository.js';
import { generateSchedules } from './scheduler.generator.js';
import { generation, code } from './scheduler.validators.js';
import type { Semester, Snapshot } from './scheduler.types.js';
function stale<T>(snapshot: Snapshot<T> | null) {
  return !snapshot || Date.now() - snapshot.syncedAt.getTime() > 86400000;
}
export function planning(
  s: Semester,
  member: Awaited<ReturnType<SchedulerRepository['snapshots']>>['member'],
) {
  if (!member)
    return {
      enabled: false,
      reason: 'Authoritative student and registration data is unavailable.',
    };
  if (!member.data.studentRecord)
    return {
      enabled: false,
      reason: 'This account has no applicable student academic record.',
    };
  if (member.data.registration === 'registered')
    return {
      enabled: false,
      reason:
        'Already registered. View the actual SIS timetable; proposal changes are disabled, including add/drop.',
    };
  if (member.data.registration === 'unknown')
    return {
      enabled: false,
      reason: 'Registration status has not been verified.',
    };
  if (
    !['upcoming', 'current'].includes(s.phase) ||
    !s.registrationOpensAt ||
    !s.registrationClosesAt ||
    s.registrationOpensAt.getTime() > Date.now() ||
    s.registrationClosesAt.getTime() <= Date.now()
  )
    return {
      enabled: false,
      reason:
        'Planning is available only during the configured registration period for this semester.',
    };
  return {
    enabled: true,
    reason: 'Registration is open and the student is not registered.',
  };
}
export class SchedulerService {
  constructor(
    readonly repository: SchedulerRepository,
    private readonly profiles: Pick<ProfileService, 'own'>,
    private readonly sis: SisScheduleGateway,
  ) {}
  eligible(user: AppUser) {
    return requireToolMember(this.profiles, user);
  }
  async overview(user: AppUser | string, force = false) {
    void user;
    if (
      this.sis.refreshOnMutation &&
      this.sis.semesters &&
      (force || !(await this.repository.periodsFresh()))
    ) {
      try {
        await this.repository.importSemesters(await this.sis.semesters());
      } catch (e) {
        if (!(await this.repository.semesters()).length) throw e;
      }
    }
    const semesters = await this.repository.semesters();
    return {
      semesters,
      missingCapabilities: [],
      message: semesters.length
        ? null
        : 'No academic semesters with usable dates are available in SIS.',
    };
  }
  async cached(user: AppUser, id: string) {
    await this.repository.semester(id);
    const cached = await this.repository.snapshots(user.id, id);
    if (this.sis.refreshOnMutation && (!cached.member || !cached.offerings))
      return this.refresh(user, id);
    return this.read(user.id, id);
  }
  async read(owner: string, id: string) {
    const semester = await this.repository.semester(id),
      snapshots = await this.repository.snapshots(owner, id),
      draft = await this.repository.draft(owner, id),
      eligibility = planning(semester, snapshots.member);
    const sourceStale = stale(snapshots.offerings) || stale(snapshots.member);
    return {
      semester,
      ...snapshots,
      draft,
      planning: {
        enabled:
          eligibility.enabled && !sourceStale && snapshots.offerings !== null,
        reason:
          eligibility.enabled && sourceStale
            ? 'Verified source data is missing or older than 24 hours. Refresh before planning.'
            : eligibility.reason,
      },
      sourceStale,
      draftStale:
        draft !== null &&
        (draft.offeringVersion !== snapshots.offerings?.version ||
          draft.memberVersion !== snapshots.member?.version ||
          draft.semesterVersion !== semester.version),
      actual: snapshots.member?.data.actual ?? null,
      missingCapabilities: [],
    };
  }
  async refresh(user: AppUser, id: string) {
    await this.repository.semester(id);
    const snapshot = await this.sis.snapshot(user.sisUserId, id);
    if (snapshot.semester)
      await this.repository.importSemesters([snapshot.semester], false);
    await this.repository.cache(user.id, id, snapshot);
    return this.read(user.id, id);
  }
  async generate(owner: string, id: string, value: unknown, user?: AppUser) {
    if (user && this.sis.refreshOnMutation) await this.refresh(user, id);
    const input = generation(value),
      view = await this.read(owner, id);
    if (!view.planning.enabled) v.conflict(view.planning.reason);
    if (
      input.offeringVersion !== view.offerings!.version ||
      input.memberVersion !== view.member!.version ||
      input.semesterVersion !== view.semester.version
    )
      v.conflict('Source data changed. Refresh and select courses again.');
    return generateSchedules(
      view.offerings!.data,
      view.member!.data,
      input.candidateIds,
      input.targetCredits,
    );
  }
  async save(owner: string, id: string, value: unknown, user?: AppUser) {
    if (user && this.sis.refreshOnMutation) await this.refresh(user, id);
    const f = v.fields(value, [
      'courseBundles',
      'targetCredits',
      'offeringVersion',
      'memberVersion',
      'semesterVersion',
      'revision',
    ]);
    if (
      !Array.isArray(f.courseBundles) ||
      !f.courseBundles.length ||
      f.courseBundles.length > 24
    )
      v.invalid();
    const pairs = f.courseBundles.map((x: unknown) => {
      const p = v.fields(x, ['courseId', 'bundleId']);
      return { courseId: code(p.courseId), bundleId: code(p.bundleId) };
    });
    if (new Set(pairs.map((p) => p.courseId)).size !== pairs.length)
      v.invalid();
    const input = generation({
      candidateIds: pairs.map((p) => p.courseId),
      targetCredits: f.targetCredits,
      offeringVersion: f.offeringVersion,
      memberVersion: f.memberVersion,
      semesterVersion: f.semesterVersion,
    });
    const view = await this.read(owner, id);
    if (!view.planning.enabled) v.conflict(view.planning.reason);
    if (
      input.offeringVersion !== view.offerings!.version ||
      input.memberVersion !== view.member!.version ||
      input.semesterVersion !== view.semester.version
    )
      v.conflict();
    const restricted = {
      ...view.offerings!.data,
      courses: view
        .offerings!.data.courses.filter((c) =>
          pairs.some((p) => p.courseId === c.id),
        )
        .map((c) => ({
          ...c,
          bundles: c.bundles.filter((b) =>
            pairs.some((p) => p.courseId === c.id && p.bundleId === b.id),
          ),
        })),
    };
    const result = generateSchedules(
      restricted,
      view.member!.data,
      input.candidateIds,
      input.targetCredits,
    );
    const option = result.options.find(
      (o) => o.courses.length === pairs.length,
    );
    if (!option)
      v.conflict(
        'This proposal no longer satisfies the verified requirements.',
      );
    const revision = f.revision === null ? null : Number(f.revision);
    if (
      revision !== null &&
      (typeof f.revision !== 'number' ||
        !Number.isSafeInteger(revision) ||
        revision < 1 ||
        revision >= 2147483647)
    )
      v.invalid();
    const draft = await this.repository.save(
      owner,
      id,
      option,
      input,
      revision,
    );
    return {
      draft,
      message:
        'Draft saved. You must register these courses through SIS. Saving has not enrolled you.',
    };
  }
  async deleteDraft(user: AppUser, id: string, revision: number) {
    if (this.sis.refreshOnMutation) await this.refresh(user, id);
    await this.repository.deleteDraft(user.id, id, revision);
  }
}
