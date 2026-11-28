import { Injectable, OnModuleInit } from "@nestjs/common";
import { isUUID } from "class-validator";
import { DataSource, EntityManager } from "typeorm";
import {
  ClassLessonsReader,
  ClassLessonsRegistry,
} from "@modules/classes/services/class-lessons.registry";
import { Lesson } from "../entities/lesson.entity";
import { LessonStatus } from "../enums/lesson-status.enum";

/**
 * The reader of the lessons of a class outside a candidate period (GUS-195): the implementation, in
 * `lessons`, of the port that `classes` defines (`ClassLessonsReader`). It plugs itself in the
 * `ClassLessonsRegistry` when the module starts, and from then on `ClassesService.update` refuses
 * to shorten a period when non-cancelled lessons fall outside it.
 *
 * Nothing here takes a lock: `ClassesService.update` already holds the class row `FOR UPDATE` and
 * passes its `manager`, while lesson writes lock the class `FOR SHARE`.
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
}
