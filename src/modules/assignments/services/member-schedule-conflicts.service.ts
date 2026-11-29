import { Injectable } from "@nestjs/common";
import { isUUID } from "class-validator";
import { DataSource } from "typeorm";
import { LessonsService, LessonStatus } from "@modules/lessons/services/lessons.service";
import { todayInAppTimeZone } from "@shared/dates/calendar-date";
import { Clock } from "@shared/dates/clock";
import { LessonAssignment } from "../entities/lesson-assignment.entity";
import { AssignmentStatus } from "../enums/assignment-status.enum";
import { countOverlappingPairs } from "./schedule-overlaps";

/**
 * The schedule conflicts of a member for another module (the record of the member, GUS-200): how
 * many pairs of her confirmed assignments overlap in time. An alert only (RF-052): nothing is
 * blocked and no assignment is refused here or anywhere. No lock, no transaction, no event.
 */
@Injectable()
export class MemberScheduleConflictsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly lessons: LessonsService,
    private readonly clock: Clock,
  ) {}

  /**
   * How many pairs of the CONFIRMED assignments of the person overlap (`countOverlappingPairs`: the
   * same day, half-open intervals), in lessons from today on (America/Sao_Paulo, by the day: a lesson
   * of today that already ended counts) that are not cancelled. A pending, declined, cancelled or
   * expired assignment does not count, and a past overlap does not either: the number is an alert
   * for what is still ahead.
   *
   * An id that is not a UUID answers 0 without a query (Postgres would answer 22P02), and a person
   * without a confirmed assignment answers 0 without reading lessons. Every confirmed assignment of
   * the person is read (`idx_lesson_assignments_person_id`, every semester: dozens to hundreds), and
   * their lessons in ONE call to `LessonsService.findLessonSummaries`.
   */
  async countScheduleConflicts(personId: string): Promise<number> {
    if (!isUUID(personId)) return 0;

    const assignments = await this.dataSource.manager.find(LessonAssignment, {
      select: { id: true, lessonId: true },
      where: { personId, status: AssignmentStatus.CONFIRMED },
    });
    if (assignments.length === 0) return 0;

    const today = todayInAppTimeZone(this.clock.now());
    const lessons = await this.lessons.findLessonSummaries(
      assignments.map((assignment) => assignment.lessonId),
    );

    return countOverlappingPairs(
      lessons.filter((lesson) => lesson.status !== LessonStatus.CANCELLED && lesson.date >= today),
    );
  }
}
