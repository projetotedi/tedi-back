import { Injectable } from "@nestjs/common";
import { EntityManager } from "typeorm";
import { EnrollmentScheduleConflictResponseDto } from "../dto/enrollment-schedule-conflict.response.dto";
import { ClassStatus } from "../enums/class-status.enum";
import { EnrollmentStatus } from "../enums/enrollment-status.enum";
import { ClassLessonsRegistry } from "./class-lessons.registry";
import { scheduleConflictsOf, StudentActiveClassRow } from "./enrollment-schedule-conflicts";

/** The statuses of `isActiveClass` (classes.service.ts), as the SQL below filters them. */
const ACTIVE_CLASS_STATUSES = [ClassStatus.PLANNED, ClassStatus.IN_PROGRESS] as const;

/**
 * The warning of a schedule conflict of the enrollment (RN-19, GUS-196, docs/ARCHITECTURE.md
 * section 19.1): which other active classes of the students enrolled now have a non-cancelled lesson
 * on the same day and at an overlapping time as a lesson of the class, from a day on. A warning, not
 * a refusal: it never throws for a conflict.
 *
 * The lessons live in `lessons`, so they come through the port `ClassLessonsRegistry` (no lesson
 * without a reader registered, so no conflict); the rule itself is the pure `scheduleConflictsOf`.
 * Nothing here takes a lock: it runs in the transaction of the enrollment, under the lock of the
 * class, and a plain SELECT never waits for a row lock.
 */
@Injectable()
export class EnrollmentScheduleConflictsService {
  constructor(private readonly classLessons: ClassLessonsRegistry) {}

  /**
   * The conflicts of `studentIds` (the students enrolled now in `classId`, in the order of the
   * body) with the lessons from `fromDate` on, with the `manager` of the transaction. Two queries at
   * most: the other active classes of the students, and one call to the port for the lessons of the
   * class and of those classes. No student, no query; no other active class, no lesson read.
   */
  async findConflicts(
    manager: EntityManager,
    classId: string,
    studentIds: readonly string[],
    fromDate: string,
  ): Promise<EnrollmentScheduleConflictResponseDto[]> {
    if (studentIds.length === 0) return [];

    const studentClasses = await this.findOtherActiveClasses(manager, classId, studentIds);
    if (studentClasses.length === 0) return [];

    const otherClassIds = new Set(studentClasses.map((row) => row.classId));
    const slots = await this.classLessons.findNonCancelledLessonSlots(
      [classId, ...otherClassIds],
      fromDate,
      manager,
    );
    return scheduleConflictsOf(classId, studentIds, studentClasses, slots);
  }

  /**
   * The classes other than `classId` where each student has an active enrollment that is not
   * removed, when the class is not removed, not archived and `planned` or `in_progress` (the
   * definition of `isActiveClass`, GUS-178). By edition (most recent first), code ignoring case and
   * id, the order of `currentClasses` (M14). No lock.
   */
  private findOtherActiveClasses(
    manager: EntityManager,
    classId: string,
    studentIds: readonly string[],
  ): Promise<StudentActiveClassRow[]> {
    return manager.query(
      `SELECT e.student_id AS "studentId", c.id AS "classId", c.code AS "classCode",
              c.name AS "className", ed.id AS "editionId", ed.name AS "editionName"
         FROM enrollments e
         JOIN classes c ON c.id = e.class_id
         JOIN editions ed ON ed.id = c.edition_id
        WHERE e.student_id = ANY($1::uuid[]) AND e.class_id <> $2 AND e.status = $3
          AND e.deleted_at IS NULL AND c.deleted_at IS NULL AND c.archived_at IS NULL
          AND c.status = ANY($4::classes_status_enum[])
        ORDER BY ed.name DESC, LOWER(c.code), c.id`,
      [[...studentIds], classId, EnrollmentStatus.ACTIVE, [...ACTIVE_CLASS_STATUSES]],
    );
  }
}
