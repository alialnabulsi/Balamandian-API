# SIS academic HTTP handoff for Ali

Status: proposed client contract, awaiting Ali's confirmation and SIS-API implementation.
No SIS branch, server, schema or deployed database is changed by this checkpoint.

## Mandatory boundary

Flutter calls Balamandian-API with the application's bearer session. Balamandian-API
calls SIS-API over HTTPS using the existing server-only
`Authorization: Bearer <SIS_SERVICE_API_KEY>`. Only SIS-API queries SIS PostgreSQL.
Balamandian-API uses only its own PostgreSQL database for caches and personal data.
`SIS_DATABASE_URL` is no longer used. Every user path below is derived from the
verified app session's SIS user ID, never supplied by a mobile request body.

All endpoints are GET, reject writes, and return JSON `{data: ...}` or the existing
`{error:{code,message}}` envelope. SIS service authentication, active-member checks
and existing input validation apply. Invalid/missing service credentials are not
end-user session expiry. Never return credentials, connection strings or unrelated
members' data. Missing implementations are integration unavailability, not empty data.

## Required endpoints

| Endpoint under /api/v1                                      | Data and purpose                                                                                                          |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `/catalog/departments?after=<cursor>`                       | Existing catalog: `{items:[{id:number,code:string,name:string,faculty:string}],next:string\|null}`.                       |
| `/catalog/courses?after=<cursor>`                           | Existing catalog: `{items:[{code:string,name:string,departmentIds:number[]}],next:string\|null}`.                         |
| `/academics/semesters`                                      | `{items:Semester[]}`; at most 100 usable real semesters, deterministic order.                                             |
| `/members/:userId/academics/results`                        | `{userId:string,studentRecord:boolean,grades:Grade[]}` for that member; at most 10000 completed/failed records.           |
| `/members/:userId/academics/semesters/:semesterId/snapshot` | `{userId:string,semesterId:number,semester:Semester,member:MemberAcademic,offerings:Offerings}` for that member and term. |

The two catalog routes already have a consumer in the accepted Community code but
are absent from the inspected original SIS checkout. Keep their existing shapes:
80 records per page, opaque next cursor at most 20 characters, no repeated cursor,
positive integer department IDs, code length at most 20, department name at most
150, faculty code at most 20, course name at most 200. Empty departments must not
deactivate a previously populated application catalog.

## Semester and grade fields

```typescript
type Semester = {
  id: number; // positive PostgreSQL integer
  term: 'fall' | 'spring' | 'summer';
  academicYear: number; // 2000 through 2099
  startsOn: string;
  endsOn: string; // real YYYY-MM-DD, end >= start
  registrationOpensAt: string | null;
  registrationClosesAt: string | null;
};
type Grade = {
  semesterId: number;
  term: 'fall' | 'spring' | 'summer';
  academicYear: number;
  startsOn: string | null;
  endsOn: string | null;
  courseCode: string; // nonblank, at most 20 characters
  credits: number; // 0 through 36; numeric, never a numeric string
  enrollmentStatus: 'completed' | 'failed';
  finalGrade: string | null; // raw source grade, at most 40 characters
};
```

Registration dates must both be null when not supplied by authoritative SIS data;
otherwise both are explicit-offset ISO instants with closing after opening. Do not
guess a registration window from term dates. Existing trusted application-side
registration configuration remains preserved when SIS supplies null dates.

No student record is `{studentRecord:false,grades:[]}`; no graded courses is
`{studentRecord:true,grades:[]}`. Do not invent GPA values. The app backend retains
its existing numeric-grade calculation and manual-entry fallback; results are
labelled `numeric_enrollments`, not official published registrar GPA. Duplicate
section components, incomplete grades and repeated attempts retain existing
conservative handling. Official GPA/policy support needs a separately confirmed
institutional contract, not a guessed conversion or repeat rule.

## Schedule and study plan snapshot

```typescript
type Meeting = {
  days: number[]; // distinct ISO weekdays 1 through 7
  startMinute: number;
  endMinute: number; // integers, 0 <= start < end <= 1440
  startDate: string;
  endDate: string; // real dates, interval at most 366 days
  weekInterval: 1 | 2;
  weekAnchor: string; // real Monday YYYY-MM-DD
  location: string | null; // at most 200 characters
};
type Component = {
  id: string;
  kind: string;
  label: string;
  meetings: Meeting[] | null; // null means unknown; never invent meeting times
};
type Bundle = { id: string; components: Component[] };
type Offerings = {
  complete: boolean;
  courses: {
    id: string;
    title: string;
    credits: number;
    prerequisites: string[] | null;
    corequisites: string[] | null;
    requiredComponents: string[];
    bundles: Bundle[];
  }[];
};
type MemberAcademic = {
  studentRecord: boolean;
  registration: 'registered' | 'not_registered' | 'unknown';
  completed: string[];
  inProgress: string[];
  eligibility: Record<
    string,
    {
      status: 'eligible' | 'ineligible' | 'unknown';
      reason: string | null;
    }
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
};
```

Eligibility must come from the member's active study plan, completed/in-progress
courses, actual prerequisites/corequisites, academic status, holds and real section
availability. Unknown information stays unknown. Bundles represent valid complete
section/component choices; full or inconsistent choices must not be advertised as
available. Actual enrollment determines registered status. Proposals never enroll
students. Progress stays null unless authoritative required-credit totals exist.

Existing client bounds are in `src/modules/scheduler/scheduler.validators.ts`:
identifiers at most 64 characters, course titles at most 200, at most 1000 offered
courses and eligibility entries, 200 bundles per course, 60 meeting intervals per
bundle, and 40 actual registered courses. Credit values allow zero-credit courses
and otherwise follow the existing two-decimal cap of 36. Missing required fields
and wrong JSON types are rejected. The complete JSON response is bounded to 4 MiB
and the existing SIS timeout (maximum 15 seconds); split the contract by agreement
if actual data cannot fit these bounds rather than returning a truncated complete
snapshot.

Balamandian-API validates both returned owner and semester against its request,
normalizes through the existing validators, computes stable cache versions from
validated content and uses retrieval time as syncedAt. Neither wrong-owner data
nor malformed/failed responses may overwrite saved caches.

## Coordination

The endpoint proposal is assigned to Ali in [SIS-API issue 1](https://github.com/alialnabulsi/SIS-API/issues/1). Confirmation, implementation and rollout remain pending. No branch or deployment is changed by this handoff.

## Existing features and data ownership

The current member identity/academic profile route `/members/:userId` remains
unchanged. Personal tasks, notes, Lost and Found reports, personal calendar events,
app-published calendar content, reminder preferences and schedule proposals remain
in Balamandian-API's database. There is no SIS database adapter or URL fallback.
Empty SIS source data is accepted as data unavailability; no development seed is
required. Ali owns endpoint implementation and any shared deployment coordination.
