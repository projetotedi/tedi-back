import { Injectable, OnModuleInit } from "@nestjs/common";
import { isUUID } from "class-validator";
import { DataSource, EntityManager } from "typeorm";
import {
  ClassLessonSlot,
  ClassLessonsReader,
  ClassLessonsRegistry,
} from "@modules/classes/services/class-lessons.registry";
import { Lesson } from "../entities/lesson.entity";
import { LessonStatus } from "../enums/lesson-status.enum";

/**
 * The reader of the lessons of a class: the implementation, in `lessons`, of the port that
 * `classes` defines (`ClassLessonsReader`). It plugs itself in the `ClassLessonsRegistry` when the
 * module starts, and from then on `ClassesService.update` refuses to shorten a period when
 * non-cancelled lessons fall outside it (GUS-195), and the enrollment warns of a schedule conflict
 * with the lessons of the other classes of a student (GUS-196).
 *
 * Nothing here takes a lock: the callers pass the `manager` of their transaction, where they
 * already hold the class row `FOR UPDATE`, while lesson writes lock the class `FOR SHARE`.
 */
@Injectable()
export class ClassLessonsReaderService implements ClassLessonsReader, OnModuleInit {
  constructor(
    private readonly dataSource: DataSource,
    private readonly registry: ClassLessonsRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  /**
   * Counts non-cancelled lessons of `classId` whose `date` falls outside `[startDate, endDate]`.
   * An id that is not a UUID has no lessons. Soft-deleted lessons are excluded by TypeORM.
   */
  async countNonCancelledOutsidePeriod(
    classId: string,
    startDate: string,
    endDate: string,
    manager?: EntityManager,
  ): Promise<number> {
    if (!isUUID(classId)) return 0;

    const source = manager ?? this.dataSource.manager;
    return source
      .getRepository(Lesson)
      .createQueryBuilder("lesson")
      .where("lesson.classId = :classId", { classId })
      .andWhere("lesson.status <> :cancelled", { cancelled: LessonStatus.CANCELLED })
      .andWhere("(lesson.date < :startDate OR lesson.date > :endDate)", { startDate, endDate })
      .getCount();
  }

  /**
   * The non-cancelled lessons of the classes with `date >= fromDate`, in one query, as slots ("HH:mm"
   * through the transformer of the entity). The ids are deduplicated and the ones that are not a
   * UUID have no lessons; with none left there is no query. Soft-deleted lessons are excluded by
   * TypeORM. `lesson.id` is selected because `getMany` tells the rows apart by the primary key:
   * without it the lessons would collapse into one.
   */
  async findNonCancelledLessonSlots(
    classIds: readonly string[],
    fromDate: string,
    manager?: EntityManager,
  ): Promise<ClassLessonSlot[]> {
    const ids = [...new Set(classIds)].filter((id) => isUUID(id));
    if (ids.length === 0) return [];

    const source = manager ?? this.dataSource.manager;
    const lessons = await source
      .getRepository(Lesson)
      .createQueryBuilder("lesson")
      .select(["lesson.id", "lesson.classId", "lesson.date", "lesson.startTime", "lesson.endTime"])
      .where("lesson.classId IN (:...ids)", { ids })
      .andWhere("lesson.status <> :cancelled", { cancelled: LessonStatus.CANCELLED })
      .andWhere("lesson.date >= :fromDate", { fromDate })
      .getMany();

    return lessons.map((lesson) => ({
      classId: lesson.classId,
      date: lesson.date,
      startTime: lesson.startTime,
      endTime: lesson.endTime,
    }));
  }
}
