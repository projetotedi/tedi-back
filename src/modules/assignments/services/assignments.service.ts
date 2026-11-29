import { Injectable } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { DataSource, EntityManager } from "typeorm";
import { LessonListingService } from "@modules/lessons/services/lesson-listing.service";
import { LessonsService, LessonStatus } from "@modules/lessons/services/lessons.service";
import { PersonRefDto } from "@modules/people/dto/person-ref.response.dto";
import { MembersService } from "@modules/people/services/members.service";
import { PeopleService } from "@modules/people/services/people.service";
import { todayInAppTimeZone } from "@shared/dates/calendar-date";
import { Clock } from "@shared/dates/clock";
import { AuthUser } from "@shared/decorators/auth-user.type";
import { AUDITABLE_ACTION_EVENT, AuditableAction } from "@shared/events/auditable-action.event";
import { Permission } from "@shared/permissions/permission.enum";
import { PermissionPolicy } from "@shared/permissions/permission.policy";
import { CreateAssignmentDto } from "../dto/create-assignment.dto";
import { LessonAssignmentResponseDto } from "../dto/lesson-assignment.response.dto";
import { MemberAssignmentResponseDto } from "../dto/member-assignment.response.dto";
import { LessonAssignment } from "../entities/lesson-assignment.entity";
import { AssignmentRole } from "../enums/assignment-role.enum";
import { AssignmentSource } from "../enums/assignment-source.enum";
import { AssignmentStatus } from "../enums/assignment-status.enum";
import { buildAssignmentAuditEvent } from "./assignment-audit";
import {
  ACTIVE_UNIQUE_INDEX,
  CONFIRMED_TEACHER_UNIQUE_INDEX,
  hasActiveAssignment,
  LESSON_FOREIGN_KEY,
  PERSON_FOREIGN_KEY,
  violatedConstraint,
} from "./assignment-constraints";
import {
  assignmentNotActive,
  assignmentNotFound,
  assignmentNotPending,
  classNotActive,
  duplicateRoleInLesson,
  lessonCancelled,
  lessonNotFound,
  lessonTeacherTaken,
  memberInactive,
  memberNotFound,
  memberNotFoundInBody,
} from "./assignment-errors";
import {
  toLessonAssignmentResponse,
  toMemberAssignmentResponse,
} from "./assignment-response.mapper";
import { isExpiredApplication, statusAsOf } from "./assignment-status";

type ConfirmOutcome =
  | { changed: false; assignment: LessonAssignment }
  | { changed: true; assignment: LessonAssignment };

type CancelOutcome =
  | { changed: false; assignment: LessonAssignment }
  | { changed: true; assignment: LessonAssignment; previousStatus: AssignmentStatus };

/**
 * Assignments (alocações) of members to lessons, as teacher or monitor: make one, list those of a
 * lesson, confirm and cancel one, and list those of a member (RF-047, RF-048, RF-049, RF-050).
 * Applications (`source` `application`), refusing one (`declined`) and the "my lessons" of the
 * member are another card (GUS-160).
 *
 * Every write runs in a transaction and the audit event goes out after the commit, only when
 * something changed. The lesson is read through `LessonsService` (the lessons of the list of a
 * member, with their class, through `LessonListingService`) and the member through
 * `MembersService`: this module touches no table of another one. The note of an assignment is free
 * text (RNF-13): it is never in an event, and only who can manage assignments (`assignments.create`)
 * reads it. The writes need that permission already; the list of a lesson, which every profile
 * reads, asks the `PermissionPolicy` and answers `note: null` to the others.
 *
 * The two rules that two requests at the same time could break are held by partial unique indexes
 * (docs/ARCHITECTURE.md section 15): one active assignment per member in a lesson, and one
 * confirmed teacher per lesson. The pre-checks answer first, with the business error; the
 * violation of the index (23505) is mapped to the same one when a request races past them.
 *
 * Locks, always in this order, so no two writes wait for each other in a circle:
 * - making one: the lesson FOR SHARE, then the class FOR SHARE, then the member FOR SHARE, then
 *   (in a lesson before today only) the update of an application of the member that expired, then
 *   the insert;
 * - confirming one: the assignment FOR UPDATE, then the lesson FOR SHARE, then the member FOR SHARE,
 *   then the update;
 * - cancelling one: the assignment FOR UPDATE (and, for a pending application, the lesson read
 *   without a lock).
 * The FOR SHARE on the lesson conflicts with the FOR UPDATE that `LessonsService` takes to edit,
 * cancel or reschedule, so nobody is assigned to a lesson that was cancelled a moment before; the
 * FOR SHARE on the class conflicts with the FOR UPDATE that `ClassesService` takes to update or
 * archive, so nobody is assigned to a lesson whose class was just archived or finished; the FOR
 * SHARE on the member conflicts with the FOR UPDATE that the change of access takes, so nobody is
 * assigned to a member whose access was disabled a moment before. Shared locks do not conflict
 * with each other, so two assignments to the same lesson, or of the same member, do not wait for
 * one another. `classes` and `people` never lock an assignment; the cancellation of a lesson holds
 * its assignments FOR KEY SHARE before it locks the lesson (`LessonCancellationHandlerService`), so
 * there is no wait in a circle.
 */
@Injectable()
export class AssignmentsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly eventEmitter: EventEmitter2,
    private readonly clock: Clock,
    private readonly lessons: LessonsService,
    private readonly listing: LessonListingService,
    private readonly members: MembersService,
    private readonly people: PeopleService,
    private readonly policy: PermissionPolicy,
  ) {}

  /**
   * Assigns a member to a lesson, as teacher or monitor, `pending` or already `confirmed` (RF-047).
   * The assignment is `direct` and its author is the actor. With `confirmed`, `reviewedById` is the
   * actor and `reviewedAt` is now: whoever made it already confirmed is who decided it.
   *
   * Errors, in the order they are answered: 400 VALIDATION_FAILED (the DTO), 404 LESSON_NOT_FOUND,
   * 409 LESSON_CANCELLED (a cancelled lesson does not happen), 409 CLASS_NOT_ACTIVE (the class is
   * archived, completed or cancelled), 400 MEMBER_NOT_FOUND (the `personId` is in the body, so it is
   * not a 404; a student is not a member), 409 MEMBER_INACTIVE (no access, or a registration that is
   * still pending or was rejected), 409 DUPLICATE_ROLE_IN_LESSON (the member already holds an active
   * place in the lesson, as the same role or as the other one, RN-01) and 409 LESSON_TEACHER_TAKEN
   * (a teacher asked confirmed while the lesson already has a confirmed one, RN-02). Several
   * pending teachers are fine: they are candidates.
   *
   * The lesson, its class and the member are locked FOR SHARE until the commit, so none of them can
   * be cancelled, archived/finished or disabled between the checks and the insert. Past the
   * pre-checks, the partial unique indexes have the last word: their violations are mapped to the
   * same two 409.
   *
   * In a lesson before today, a pending application of the same member expired (GUS-179), but it is
   * still stored as pending and holds her place in the index: the direct assignment writes it
   * `expired` before the pre-checks, so the record of who was there after the fact (A12) is not
   * refused as DUPLICATE_ROLE_IN_LESSON.
   *
   * Emits LESSON_ASSIGNMENT_EXPIRED (when an application gave its place up) and then
   * LESSON_ASSIGNMENT_CREATED after the commit, without the note.
   */
  async create(
    lessonId: string,
    dto: CreateAssignmentDto,
    actorId: string,
  ): Promise<LessonAssignmentResponseDto> {
    const now = this.clock.now();
    const today = todayInAppTimeZone(now);

    const created = await this.runInTransaction(async (manager) => {
      const lesson = await this.lessons.getLessonWithClassActivity(lessonId, manager, {
        forShare: true,
      });
      if (lesson === null) throw lessonNotFound();
      if (lesson.status === LessonStatus.CANCELLED) throw lessonCancelled();
      if (!lesson.classActive) throw classNotActive();

      const member = await this.members.getMemberSummary(dto.personId, manager, {
        forShare: true,
      });
      if (member === null) throw memberNotFoundInBody();
      if (!member.active) throw memberInactive();

      const expired =
        lesson.date < today
          ? await this.expireApplicationOf(manager, lesson.id, member.id, now)
          : null;

      if (await hasActiveAssignment(manager, lesson.id, member.id)) {
        throw duplicateRoleInLesson();
      }
      const confirmed = dto.status === AssignmentStatus.CONFIRMED;
      if (
        confirmed &&
        dto.role === AssignmentRole.TEACHER &&
        (await this.hasConfirmedTeacher(manager, lesson.id))
      ) {
        throw lessonTeacherTaken();
      }

      const assignment = await manager.save(
        manager.create(LessonAssignment, {
          lessonId: lesson.id,
          personId: member.id,
          role: dto.role,
          status: dto.status,
          source: AssignmentSource.DIRECT,
          note: dto.note ?? null,
          createdById: actorId,
          reviewedById: confirmed ? actorId : null,
          reviewedAt: confirmed ? now : null,
          cancelledById: null,
          cancelledAt: null,
        }),
      );

      return { assignment, expired, person: { id: member.id, name: member.name } };
    });

    const { assignment, expired } = created;
    if (expired !== null) {
      this.emit(
        AuditableAction.LESSON_ASSIGNMENT_EXPIRED,
        actorId,
        expired.id,
        { status: AssignmentStatus.PENDING },
        {
          status: AssignmentStatus.EXPIRED,
          lessonId: expired.lessonId,
          personId: expired.personId,
          role: expired.role,
          statusReason: null,
        },
      );
    }
    this.emit(AuditableAction.LESSON_ASSIGNMENT_CREATED, actorId, assignment.id, null, {
      lessonId: assignment.lessonId,
      personId: assignment.personId,
      role: assignment.role,
      status: assignment.status,
      source: assignment.source,
    });

    return this.toWriteResponse(assignment, created.person);
  }

  /**
   * The assignments of a lesson, every status (a cancelled, declined or expired one is history, and
   * the front tells them apart by `status`), each with the id and the name of the member. A pending
   * application of a lesson before today is answered as `expired` (`statusAsOf`, GUS-179). Ordered
   * by role (the teacher first), then by the stored status in the order of the enum (pending,
   * confirmed, declined, cancelled, expired), then by when it was made, then by id. Not paginated:
   * a lesson has a few people. 404 LESSON_NOT_FOUND for an id that is not a lesson.
   *
   * Every profile reads the list (`lessons.view`), but the note of an assignment is free text that
   * can hold personal data (RNF-13): the items come with `note: null` unless the actor can manage
   * assignments. That is asked of the `PermissionPolicy` (`assignments.create`), not read from the
   * role, so a change of the matrix changes who reads the note.
   *
   * A plain read: no transaction, no lock and no event. The names come from ONE call to
   * `PeopleService.findRefsByIds`; a person that was removed is `person: null`.
   */
  async listByLesson(lessonId: string, actor: AuthUser): Promise<LessonAssignmentResponseDto[]> {
    const lesson = await this.lessons.getLessonSummary(lessonId);
    if (lesson === null) throw lessonNotFound();

    const visibility = { canSeeNote: this.policy.can(actor, Permission.ASSIGNMENTS_CREATE) };
    const today = todayInAppTimeZone(this.clock.now());

    const assignments = await this.dataSource.getRepository(LessonAssignment).find({
      where: { lessonId: lesson.id },
      order: { role: "ASC", status: "ASC", createdAt: "ASC", id: "ASC" },
    });
    if (assignments.length === 0) return [];

    const people = await this.people.findRefsByIds(
      assignments.map((assignment) => assignment.personId),
    );
    const peopleById = new Map(people.map((person) => [person.id, person]));

    return assignments.map((assignment) =>
      toLessonAssignmentResponse(
        assignment,
        peopleById.get(assignment.personId) ?? null,
        visibility,
        statusAsOf(assignment, lesson, today),
      ),
    );
  }

  /**
   * Confirms a pending assignment: the member becomes staff of the lesson, and the coverage counts
   * her from now on (F5.4). Who confirms it and when go to `reviewedById` and `reviewedAt`. Refusing
   * a pending one is the review of the applications (GUS-160).
   *
   * Confirming an assignment that is already confirmed is a no-op that answers 200: no write and no
   * event, and the lesson and the member are not even looked at. Otherwise, errors, in the order
   * they are answered: 404 ASSIGNMENT_NOT_FOUND, 409 ASSIGNMENT_NOT_PENDING (a declined, cancelled
   * or expired one is final), 409 LESSON_CANCELLED, 409 ASSIGNMENT_NOT_PENDING (an application of a
   * lesson before today expired, GUS-179; a pending direct assignment is still confirmed after the
   * lesson, A12), 409 MEMBER_INACTIVE (her access was disabled while the assignment waited) and 409
   * LESSON_TEACHER_TAKEN (another teacher was confirmed while this one waited, RN-02).
   *
   * The assignment is locked FOR UPDATE until the commit, so two confirmations (or a confirmation
   * and a cancellation) of it are serialized; the lesson and the member are locked FOR SHARE after
   * it. Past the pre-check, the unique index of the confirmed teacher has the last word.
   *
   * Emits LESSON_ASSIGNMENT_CONFIRMED after the commit, only when it was confirmed now.
   */
  async confirm(assignmentId: string, actorId: string): Promise<LessonAssignmentResponseDto> {
    const now = this.clock.now();
    const today = todayInAppTimeZone(now);

    const outcome = await this.runInTransaction(async (manager): Promise<ConfirmOutcome> => {
      const assignment = await this.loadAssignment(manager, assignmentId);
      if (assignment.status === AssignmentStatus.CONFIRMED) return { changed: false, assignment };
      if (assignment.status !== AssignmentStatus.PENDING) throw assignmentNotPending();

      const lesson = await this.lessons.getLessonSummary(assignment.lessonId, manager, {
        forShare: true,
      });
      if (lesson === null) {
        throw new Error(
          `Lesson ${assignment.lessonId} of assignment ${assignment.id} was not found, but the foreign key requires it.`,
        );
      }
      if (lesson.status === LessonStatus.CANCELLED) throw lessonCancelled();
      if (isExpiredApplication(assignment, lesson, today)) throw assignmentNotPending();

      const member = await this.members.getMemberSummary(assignment.personId, manager, {
        forShare: true,
      });
      // A person that is no longer a member (gone, or with neither role nor profile) cannot be
      // confirmed either: she is as inactive as one whose access was disabled.
      if (member === null || !member.active) throw memberInactive();

      if (
        assignment.role === AssignmentRole.TEACHER &&
        (await this.hasConfirmedTeacher(manager, assignment.lessonId))
      ) {
        throw lessonTeacherTaken();
      }

      assignment.status = AssignmentStatus.CONFIRMED;
      assignment.reviewedById = actorId;
      assignment.reviewedAt = now;
      // The instant of the confirmation is the one of the update, as in the cancellation of a
      // lesson. Left alone, the table would fill updated_at with its own CURRENT_TIMESTAMP.
      assignment.updatedAt = now;
      await manager.save(assignment);

      return { changed: true, assignment };
    });

    const { assignment } = outcome;
    if (outcome.changed) {
      this.emit(
        AuditableAction.LESSON_ASSIGNMENT_CONFIRMED,
        actorId,
        assignment.id,
        { status: AssignmentStatus.PENDING },
        {
          status: AssignmentStatus.CONFIRMED,
          reviewedAt: now,
          lessonId: assignment.lessonId,
          personId: assignment.personId,
          role: assignment.role,
        },
      );
    }

    return this.toWriteResponse(assignment, await this.personRefOf(assignment.personId));
  }

  /**
   * Cancels an assignment that is pending or confirmed: status `cancelled`, with the instant and who
   * did it. The row stays (nothing is deleted), the member is free to be assigned to the lesson
   * again with a new assignment, and the coverage stops counting her. It has no body and no reason.
   * Cancelling the lesson already cancels its assignments (GUS-179), so on a cancelled lesson this
   * is a no-op, or what ends an assignment of a lesson cancelled before that card.
   *
   * Cancelling an assignment that is already cancelled is a no-op that answers 200: no write and no
   * event, and the first instant stays. Otherwise, errors: 404 ASSIGNMENT_NOT_FOUND and 409
   * ASSIGNMENT_NOT_ACTIVE (a declined one was never in place, and an expired one is final: stored
   * as expired, or a pending application of a lesson before today, `isExpiredApplication`).
   *
   * The assignment is locked FOR UPDATE until the commit, so two cancellations of it are serialized
   * and the second one finds it cancelled. Only for a pending application, the lesson is read
   * without a lock, to know whether it expired. `cancelledAt` and `updatedAt` are the same instant,
   * read once from the clock.
   *
   * Emits LESSON_ASSIGNMENT_CANCELLED after the commit, only when it was cancelled now.
   */
  async cancel(assignmentId: string, actorId: string): Promise<LessonAssignmentResponseDto> {
    const now = this.clock.now();

    const outcome = await this.runInTransaction(async (manager): Promise<CancelOutcome> => {
      const assignment = await this.loadAssignment(manager, assignmentId);
      if (assignment.status === AssignmentStatus.CANCELLED) return { changed: false, assignment };
      if (
        assignment.status === AssignmentStatus.DECLINED ||
        assignment.status === AssignmentStatus.EXPIRED ||
        (await this.hasExpiredWithLesson(manager, assignment, now))
      ) {
        throw assignmentNotActive();
      }

      const previousStatus = assignment.status;
      assignment.status = AssignmentStatus.CANCELLED;
      assignment.cancelledAt = now;
      assignment.cancelledById = actorId;
      // The instant of the cancellation is the one of the update, as in the cancellation of a
      // lesson. Left alone, the table would fill updated_at with its own CURRENT_TIMESTAMP.
      assignment.updatedAt = now;
      await manager.save(assignment);

      return { changed: true, assignment, previousStatus };
    });

    const { assignment } = outcome;
    if (outcome.changed) {
      this.emit(
        AuditableAction.LESSON_ASSIGNMENT_CANCELLED,
        actorId,
        assignment.id,
        { status: outcome.previousStatus },
        {
          status: AssignmentStatus.CANCELLED,
          cancelledAt: now,
          lessonId: assignment.lessonId,
          personId: assignment.personId,
          role: assignment.role,
        },
      );
    }

    return this.toWriteResponse(assignment, await this.personRefOf(assignment.personId));
  }

  /**
   * The assignments of a member, every status, each with the lesson it is for (id, title, day,
   * times, status and class of the lesson, GUS-200) and why the system ended it (`statusReason`,
   * GUS-179); a pending application of a lesson before today is answered as `expired`. The latest
   * lesson first: by day, then by start time, both descending, then the newest assignment first. Not
   * paginated, and without the course of the lesson. The lessons and their classes come from ONE
   * call to `LessonListingService.findAgendaByIds`, which reads any status and the archived classes
   * too.
   *
   * 404 MEMBER_NOT_FOUND for an id that is not a member: unknown, malformed, or a person with neither
   * an access role nor a member profile. That comes BEFORE the scope check. Scope (`members.view`):
   * coordination reads every member; a director only a member of the own department, otherwise 403
   * FORBIDDEN_SCOPE. The department of the TARGET is the one of the APPROVED profile (the same rule
   * as the member record), so a director without department is outside the scope of everybody.
   *
   * A plain read: no transaction, no lock and no event.
   */
  async listByMember(personId: string, actor: AuthUser): Promise<MemberAssignmentResponseDto[]> {
    const member = await this.members.getMemberSummary(personId);
    if (member === null) throw memberNotFound();

    this.policy.assertCan(actor, Permission.MEMBERS_VIEW, {
      personId: member.id,
      departmentIds: member.departmentIds,
    });

    const assignments = await this.dataSource
      .getRepository(LessonAssignment)
      .find({ where: { personId: member.id } });
    if (assignments.length === 0) return [];

    const agenda = await this.listing.findAgendaByIds(
      assignments.map((assignment) => assignment.lessonId),
    );
    const lessonsById = new Map(agenda.map((lesson) => [lesson.id, lesson]));
    const today = todayInAppTimeZone(this.clock.now());

    // An assignment whose lesson is gone (a lesson is never deleted, so this is a row of the past
    // that the lessons no longer answer for) has nothing to show, and is left out.
    return assignments
      .flatMap((assignment) => {
        const lesson = lessonsById.get(assignment.lessonId);
        return lesson === undefined ? [] : [{ assignment, lesson }];
      })
      .sort(
        (a, b) =>
          b.lesson.date.localeCompare(a.lesson.date) ||
          b.lesson.startTime.localeCompare(a.lesson.startTime) ||
          b.assignment.createdAt.getTime() - a.assignment.createdAt.getTime() ||
          a.assignment.id.localeCompare(b.assignment.id),
      )
      .map(({ assignment, lesson }) => toMemberAssignmentResponse(assignment, lesson, today));
  }

  /**
   * Runs the work in a transaction and turns the constraint violations that mean a business error
   * into it: a second active assignment of the member in the lesson and a second confirmed teacher
   * (409, which the pre-checks normally answer first, but two requests at the same time pass them
   * together), and a member or a lesson that does not exist (which the lookups with a lock normally
   * answer first). They are the safety net, in case the rows move under the checks.
   */
  private async runInTransaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    try {
      return await this.dataSource.transaction(work);
    } catch (error) {
      throw this.mapConstraintError(error);
    }
  }

  /**
   * Whether the assignment is a pending application that expired with its lesson
   * (`isExpiredApplication`). The lesson is read without a lock, and only for a pending
   * application: no other assignment depends on its lesson to be cancelled.
   */
  private async hasExpiredWithLesson(
    manager: EntityManager,
    assignment: LessonAssignment,
    now: Date,
  ): Promise<boolean> {
    if (
      assignment.status !== AssignmentStatus.PENDING ||
      assignment.source !== AssignmentSource.APPLICATION
    ) {
      return false;
    }
    const lesson = await this.lessons.getLessonSummary(assignment.lessonId, manager);
    if (lesson === null) {
      throw new Error(
        `Lesson ${assignment.lessonId} of assignment ${assignment.id} was not found, but the foreign key requires it.`,
      );
    }
    return isExpiredApplication(assignment, lesson, todayInAppTimeZone(now));
  }

  /**
   * The pending application of the member in the lesson, written `expired` so a direct assignment
   * can take her place (`create`, in a lesson before today only), or null when she has none. It is
   * a plain UPDATE, with no FOR UPDATE first: nothing can decide an application that expired, and
   * the FOR KEY SHARE of the cancellation of a lesson does not conflict with it.
   */
  private async expireApplicationOf(
    manager: EntityManager,
    lessonId: string,
    personId: string,
    now: Date,
  ): Promise<LessonAssignment | null> {
    const application = await manager.findOne(LessonAssignment, {
      where: {
        lessonId,
        personId,
        source: AssignmentSource.APPLICATION,
        status: AssignmentStatus.PENDING,
      },
    });
    if (application === null) return null;

    const { affected } = await manager.update(
      LessonAssignment,
      { id: application.id, status: AssignmentStatus.PENDING },
      { status: AssignmentStatus.EXPIRED, updatedAt: now },
    );
    return affected === 0 ? null : application;
  }

  /** The assignment, locked FOR UPDATE until the end of the transaction. */
  private async loadAssignment(manager: EntityManager, id: string): Promise<LessonAssignment> {
    const assignment = await manager.findOne(LessonAssignment, {
      where: { id },
      lock: { mode: "pessimistic_write" },
    });
    if (assignment === null) throw assignmentNotFound();

    return assignment;
  }

  /** Whether the lesson already has a confirmed teacher. */
  private hasConfirmedTeacher(manager: EntityManager, lessonId: string): Promise<boolean> {
    return manager.exists(LessonAssignment, {
      where: { lessonId, role: AssignmentRole.TEACHER, status: AssignmentStatus.CONFIRMED },
    });
  }

  /**
   * The answer of a write (make, confirm, cancel). The three routes need `assignments.create`, which
   * is exactly what lets the actor read the note, so it is shown: it is the note she wrote, or the one
   * of the assignment she is deciding about. The reads do not go through here: they ask the policy.
   */
  private toWriteResponse(
    assignment: LessonAssignment,
    person: PersonRefDto | null,
  ): LessonAssignmentResponseDto {
    return toLessonAssignmentResponse(assignment, person, { canSeeNote: true });
  }

  /**
   * The id and the name of the member of an assignment, read after the transaction has ended: it is
   * the contract of `PeopleService.findRefsByIds`, which takes no `manager`, and a read of another
   * connection must not wait inside a transaction that holds one. Null when the person is gone.
   */
  private async personRefOf(personId: string): Promise<PersonRefDto | null> {
    const [person] = await this.people.findRefsByIds([personId]);
    return person ?? null;
  }

  /** Turns the violations of the constraints of `lesson_assignments` into their business error. */
  private mapConstraintError(error: unknown): unknown {
    const violation = violatedConstraint(error);
    if (violation === null) return error;
    const { code, constraint } = violation;

    if (code === "23505" && constraint === ACTIVE_UNIQUE_INDEX) {
      return duplicateRoleInLesson();
    }
    if (code === "23505" && constraint === CONFIRMED_TEACHER_UNIQUE_INDEX) {
      return lessonTeacherTaken();
    }
    if (code === "23503" && constraint === PERSON_FOREIGN_KEY) {
      return memberNotFoundInBody();
    }
    if (code === "23503" && constraint === LESSON_FOREIGN_KEY) {
      return lessonNotFound();
    }
    return error;
  }

  private emit(
    action: AuditableAction,
    actorId: string,
    targetId: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown>,
  ): void {
    this.eventEmitter.emit(
      AUDITABLE_ACTION_EVENT,
      buildAssignmentAuditEvent({
        action,
        actorId,
        assignmentId: targetId,
        before,
        after,
        occurredAt: this.clock.now(),
      }),
    );
  }
}
