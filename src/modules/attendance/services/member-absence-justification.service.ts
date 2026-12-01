import { Injectable } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { DataSource } from "typeorm";
import { LessonsService, LessonStatus } from "@modules/lessons/services/lessons.service";
import { Clock } from "@shared/dates/clock";
import { AuthUser } from "@shared/decorators/auth-user.type";
import {
  AUDITABLE_ACTION_EVENT,
  AuditableAction,
  AuditableActionEvent,
} from "@shared/events/auditable-action.event";
import { JustifyAbsenceDto } from "../dto/justify-absence.dto";
import { MemberAttendanceResponseDto } from "../dto/member-attendance.response.dto";
import { MemberAttendance } from "../entities/member-attendance.entity";
import { MemberAttendanceStatus } from "../enums/member-attendance-status.enum";
import {
  lessonCancelled,
  memberAttendanceNotAbsent,
  memberAttendanceNotFound,
  selfAbsenceJustificationNotAllowed,
} from "./attendance-errors";
import { memberAttendanceLockKey } from "./member-attendance-lock";
import {
  MEMBER_ATTENDANCE_TARGET_TYPE,
  MemberAttendanceService,
} from "./member-attendance.service";

/** What the transaction did: the lesson to read back, and the audit event when something changed. */
interface JustifyOutcome {
  lessonId: string;
  auditEvent: AuditableActionEvent | null;
}

/**
 * MEMBER_ABSENCE_JUSTIFIED of a justification, new or replaced: whether the absence was justified
 * before, and which fields changed (`justificationReason`, `justificationNote`), never their values:
 * the reason and the note may be health data (RNF-13).
 */
function justifiedAuditOf(
  before: MemberAttendance,
  changedFields: readonly string[],
  actorId: string,
  now: Date,
): AuditableActionEvent {
  const event = new AuditableActionEvent();
  event.actorId = actorId;
  event.action = AuditableAction.MEMBER_ABSENCE_JUSTIFIED;
  event.targetType = MEMBER_ATTENDANCE_TARGET_TYPE;
  event.targetId = before.id;
  event.before = { justified: before.justificationReason !== null };
  event.after = { justified: true, justifiedAt: now, changedFields: [...changedFields] };
  event.occurredAt = now;
  return event;
}

/**
 * The justification of an absence of a member, teacher or monitor (GUS-200), the mirror of the one
 * of a student (S8): why, an optional note, who and when. The status does not change: a justified
 * absence is still an absence, in the totals too, and generates no hours (RN-03; Q5.4, decision J1
 * of docs/ARCHITECTURE.md section 18.2). Who may is attendance.correct (directors, coordination and
 * the superadmin), the guard of the route decides; and nobody justifies her own absence.
 *
 * It locks in the order of the PUT of the list of the lesson (P11), so the two wait for each other
 * in line and never in a circle: a plain read of the attendance (to find its lesson), the lesson FOR
 * SHARE (it conflicts with the FOR UPDATE of the cancellation of the lesson), the advisory lock of
 * the attendance of the lesson (`memberAttendanceLockKey`, the one of the PUT), then the attendance
 * itself FOR UPDATE, read again under the locks. One transaction with one `now` from the Clock, and
 * the audit event goes out after the commit, only when something changed.
 */
@Injectable()
export class MemberAbsenceJustificationService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly eventEmitter: EventEmitter2,
    private readonly clock: Clock,
    private readonly lessons: LessonsService,
    private readonly memberAttendance: MemberAttendanceService,
  ) {}

  /**
   * `PATCH /member-attendance/:id/justify`: justifies an absence of a member, or replaces its
   * justification (reason, note, who and when). The same reason and note again is a no-op (no
   * write, no event). `confirmedBy` and `confirmedAt` stay: they are of the signature.
   *
   * Errors, in the order they are answered: 404 MEMBER_ATTENDANCE_NOT_FOUND, 403
   * SELF_ATTENDANCE_NOT_ALLOWED (the absence of the actor herself, in any letter case of her id), 409
   * LESSON_CANCELLED and 409 MEMBER_ATTENDANCE_NOT_ABSENT (read under the locks).
   *
   * Answers the list of the lesson read after the commit, as the PUT does: the justification shows
   * there, since whoever justifies can correct. Emits MEMBER_ABSENCE_JUSTIFIED after the commit,
   * with the names of the fields that changed and never their values.
   */
  async justify(
    requestedId: string,
    dto: JustifyAbsenceDto,
    actor: AuthUser,
  ): Promise<MemberAttendanceResponseDto[]> {
    const now = this.clock.now();
    const note = dto.note ?? null;

    const outcome = await this.dataSource.transaction(async (manager): Promise<JustifyOutcome> => {
      const peek = await manager.findOne(MemberAttendance, { where: { id: requestedId } });
      if (peek === null) throw memberAttendanceNotFound();
      if (peek.personId === actor.id.toLowerCase()) throw selfAbsenceJustificationNotAllowed();

      const lesson = await this.lessons.getLessonSummary(peek.lessonId, manager, {
        forShare: true,
      });
      if (lesson === null) {
        throw new Error(
          `Lesson ${peek.lessonId} of the member attendance ${peek.id} was not found, but the foreign key requires it.`,
        );
      }
      if (lesson.status === LessonStatus.CANCELLED) throw lessonCancelled();

      await manager.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        memberAttendanceLockKey(lesson.id),
      ]);
      const row = await manager.findOne(MemberAttendance, {
        where: { id: peek.id },
        lock: { mode: "pessimistic_write" },
      });
      if (row === null) {
        throw new Error(`The member attendance ${peek.id} is gone under the lock of its lesson.`);
      }
      if (row.status !== MemberAttendanceStatus.ABSENT) throw memberAttendanceNotAbsent();

      const changedFields = [
        ...(row.justificationReason === dto.reason ? [] : ["justificationReason"]),
        ...(row.justificationNote === note ? [] : ["justificationNote"]),
      ];
      if (changedFields.length === 0) return { lessonId: lesson.id, auditEvent: null };

      await manager.update(
        MemberAttendance,
        { id: row.id },
        {
          justificationReason: dto.reason,
          justificationNote: note,
          justifiedById: actor.id,
          justifiedAt: now,
          updatedAt: now,
        },
      );
      return {
        lessonId: lesson.id,
        auditEvent: justifiedAuditOf(row, changedFields, actor.id, now),
      };
    });

    if (outcome.auditEvent !== null) {
      this.eventEmitter.emit(AUDITABLE_ACTION_EVENT, outcome.auditEvent);
    }
    return this.memberAttendance.listByLesson(outcome.lessonId, actor);
  }
}
