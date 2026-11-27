import { SisAcademicsAdapter } from './sis.academics.js';
import type {
  ScheduleSnapshot,
  Semester,
} from '../../modules/scheduler/scheduler.types.js';
export interface SisScheduleGateway {
  snapshot(sisUserId: string, semesterId: string): Promise<ScheduleSnapshot>;
  semesters?(): Promise<Semester[]>;
  refreshOnMutation?: boolean;
}
export class SisScheduleAdapter implements SisScheduleGateway {
  readonly refreshOnMutation: boolean;
  constructor(
    private readonly academics = new SisAcademicsAdapter(null),
    enabled = false,
  ) {
    this.refreshOnMutation = enabled;
  }
  snapshot(user: string, semester: string) {
    return this.academics.snapshot(user, semester);
  }
  semesters() {
    return this.academics.semesters();
  }
}
