import { ConfirmedAssignment } from "@modules/assignments/services/confirmed-staff.service";
import { LessonSummary } from "@modules/lessons/services/lessons.service";
import { PersonRefDto } from "@modules/people/dto/person-ref.response.dto";
import { AuthUser } from "@shared/decorators/auth-user.type";
import { Permission } from "@shared/permissions/permission.enum";
import { PermissionPolicy } from "@shared/permissions/permission.policy";
import { MemberAttendanceCorrectionResponseDto } from "../dto/member-attendance-correction.response.dto";
import { MemberAttendanceHistoryItemResponseDto } from "../dto/member-attendance-history-item.response.dto";
import { MemberAttendanceResponseDto } from "../dto/member-attendance.response.dto";
import { MemberAttendanceCorrection } from "../entities/member-attendance-correction.entity";
import { MemberAttendance } from "../entities/member-attendance.entity";

/**
 * Whether the caller sees the reasons of the corrections (free text that may carry health data,
 * RNF-13). It is the decision of the policy for the caller, made once per request, and it has no
 * default on purpose: every caller decides. A reason that is hidden answers null, which is also what
 * a correction without a reason answers.
 */
export interface ReasonVisibility {
  canSeeReasons: boolean;
}

/**
 * The reasons are for whoever can correct attendance, in any scope: directors, coordination and the
 * superadmin. A member signs the attendance of her monitors but does not correct it, so she does not
 * read why it was corrected (GUS-180, D4). The rest of a correction (from, to, who and when) is
 * shown to every caller, as `confirmedBy` and `confirmedAt` are.
 */
export function reasonVisibilityOf(policy: PermissionPolicy, actor: AuthUser): ReasonVisibility {
  return { canSeeReasons: policy.scopeOf(actor, Permission.ATTENDANCE_CORRECT) !== "none" };
}

/** The id and the name of a person, or null when she is not among the people read (removed). */
function personRefOf(
  peopleById: ReadonlyMap<string, PersonRefDto>,
  personId: string,
): PersonRefDto | null {
  const person = peopleById.get(personId);
  return person === undefined ? null : { id: person.id, name: person.name };
}

function toMemberAttendanceCorrectionResponse(
  correction: MemberAttendanceCorrection,
  peopleById: ReadonlyMap<string, PersonRefDto>,
  { canSeeReasons }: ReasonVisibility,
): MemberAttendanceCorrectionResponseDto {
  return {
    id: correction.id,
    fromStatus: correction.fromStatus,
    toStatus: correction.toStatus,
    reason: canSeeReasons ? correction.reason : null,
    correctedBy: personRefOf(peopleById, correction.correctedById),
    correctedAt: correction.createdAt,
  };
}

/** The corrections of the attendance rows, by row, each list in the order they came in. */
export function correctionsByAttendanceOf(
  corrections: readonly MemberAttendanceCorrection[],
): Map<string, MemberAttendanceCorrection[]> {
  const byRow = new Map<string, MemberAttendanceCorrection[]>();
  for (const correction of corrections) {
    const list = byRow.get(correction.memberAttendanceId);
    if (list === undefined) byRow.set(correction.memberAttendanceId, [correction]);
    else list.push(correction);
  }
  return byRow;
}

/**
 * A confirmed assignment of a lesson with the attendance of its member, field by field: `row` is
 * the attendance of the PERSON in the lesson (null while not signed), whatever assignment signed it,
 * and `corrections` are the ones of that row, the oldest first (always empty for an unsigned one).
 * The reasons go out only when `canSeeReasons`.
 */
export function toMemberAttendanceResponse(
  assignment: ConfirmedAssignment,
  row: MemberAttendance | null,
  corrections: readonly MemberAttendanceCorrection[],
  peopleById: ReadonlyMap<string, PersonRefDto>,
  visibility: ReasonVisibility,
): MemberAttendanceResponseDto {
  return {
    assignmentId: assignment.id,
    person: personRefOf(peopleById, assignment.personId),
    role: assignment.role,
    status: row === null ? null : row.status,
    confirmedBy: row === null ? null : personRefOf(peopleById, row.confirmedById),
    confirmedAt: row === null ? null : row.confirmedAt,
    hourEntryId: row === null ? null : row.hourEntryId,
    corrections:
      row === null
        ? []
        : corrections.map((correction) =>
            toMemberAttendanceCorrectionResponse(correction, peopleById, visibility),
          ),
  };
}

/**
 * An item of the history of a member: the lesson (what says which one it is and when), the status,
 * when it was signed and the corrections of the row, the oldest first. Nothing of the class, of who
 * signed or of the hours. The reasons go out only when `canSeeReasons`.
 */
export function toMemberAttendanceHistoryItem(
  row: MemberAttendance,
  lesson: LessonSummary,
  corrections: readonly MemberAttendanceCorrection[],
  peopleById: ReadonlyMap<string, PersonRefDto>,
  visibility: ReasonVisibility,
): MemberAttendanceHistoryItemResponseDto {
  return {
    lesson: {
      id: lesson.id,
      title: lesson.title,
      date: lesson.date,
      startTime: lesson.startTime,
      endTime: lesson.endTime,
    },
    status: row.status,
    confirmedAt: row.confirmedAt,
    corrections: corrections.map((correction) =>
      toMemberAttendanceCorrectionResponse(correction, peopleById, visibility),
    ),
  };
}
