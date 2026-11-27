// Normalized institutional snapshot schema. The proposed SIS HTTP boundary is documented
// in docs/sis-tools-contract.md; no SIS database connection is permitted.
export interface Meeting {
  days: number[];
  startMinute: number;
  endMinute: number;
  startDate: string;
  endDate: string;
  weekInterval: 1 | 2;
  weekAnchor: string;
  location: string | null;
}
export interface Component {
  id: string;
  kind: string;
  label: string;
  meetings: Meeting[] | null;
}
export interface Bundle {
  id: string;
  components: Component[];
}
export interface OfferedCourse {
  id: string;
  title: string;
  credits: number;
  prerequisites: string[] | null;
  corequisites: string[] | null;
  requiredComponents: string[];
  bundles: Bundle[];
}
export interface Offerings {
  complete: boolean;
  courses: OfferedCourse[];
}
export interface MemberAcademic {
  studentRecord: boolean;
  registration: 'registered' | 'not_registered' | 'unknown';
  completed: string[];
  inProgress: string[];
  eligibility: Record<
    string,
    { status: 'eligible' | 'ineligible' | 'unknown'; reason: string | null }
  >;
  progress: { earnedCredits: number; requiredCredits: number } | null;
  actual:
    | {
        courseId: string;
        title: string;
        credits: number;
        components: Component[];
      }[]
    | null;
}
export interface ScheduleOption {
  key: string;
  credits: number;
  courses: {
    courseId: string;
    title: string;
    credits: number;
    bundle: Bundle;
  }[];
}
export interface Semester {
  startsOn?: string | null;
  endsOn?: string | null;
  id: string;
  label: string;
  phase: 'upcoming' | 'current' | 'past';
  registrationOpensAt: Date | null;
  registrationClosesAt: Date | null;
  source: string;
  version: string;
}
export interface Snapshot<T> {
  data: T;
  source: string;
  version: string;
  syncedAt: Date;
}
export interface ScheduleSnapshot {
  semester?: Semester;
  member: Snapshot<MemberAcademic>;
  offerings: Snapshot<Offerings>;
}
