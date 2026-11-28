import { Injectable, OnModuleInit } from "@nestjs/common";
import { isUUID } from "class-validator";
import { DataSource } from "typeorm";
import {
  LessonPlanClassesReader,
  LessonPlanClassesRegistry,
  LessonPlanClassRef,
  LessonPlanClassStatus,
} from "@modules/catalog/services/lesson-plan-classes.registry";
import { ClassesService, ClassStatus } from "@modules/classes/services/classes.service";
import { Lesson } from "../entities/lesson.entity";
import { LessonStatus } from "../enums/lesson-status.enum";

/** What the aggregated query of `countClassesByPlan` answers for each plan. */
interface PlanClassCountRow {
  lessonPlanId: string;
  classCount: number | string;
}

/**
 * The status of a class in the words of the catalog. The record has to name every `ClassStatus`: a
 * status added to `classes` stops the typecheck here until the catalog enum learns it too.
 */
const LESSON_PLAN_CLASS_STATUS: Record<ClassStatus, LessonPlanClassStatus> = {
  [ClassStatus.PLANNED]: LessonPlanClassStatus.PLANNED,
  [ClassStatus.IN_PROGRESS]: LessonPlanClassStatus.IN_PROGRESS,
  [ClassStatus.COMPLETED]: LessonPlanClassStatus.COMPLETED,
  [ClassStatus.CANCELLED]: LessonPlanClassStatus.CANCELLED,
};

/** The status of the class as `LessonPlanClassRef` carries it: same value, the catalog's own enum. */
export function toLessonPlanClassStatus(status: ClassStatus): LessonPlanClassStatus {
  return LESSON_PLAN_CLASS_STATUS[status];
}

/**
 * The reader of the classes that already used a lesson plan (GUS-175): the implementation, in
 * `lessons`, of the port that `catalog` defines (`LessonPlanClassesReader`). It plugs itself in the
 * `LessonPlanClassesRegistry` when the module starts, and from then on the detail of a plan
 * (`usedInClasses`) and the list of plans (`classCount`) show the classes.
 *
 * A class used a plan when it has at least one lesson of that plan that is not cancelled (RN-07:
 * a cancelled lesson did not happen) and not deleted (TypeORM leaves the soft-deleted ones out of
 * every query of the repository). An archived class counts (RN-27) and a class that was deleted
 * does not. The data of each class (code, name, course, edition, status, archive) comes from what
 * `ClassesModule` exports, never from a table of `classes`.
 *
 * Nothing here takes a lock: both reads are plain selects for a screen.
 */
@Injectable()
export class LessonPlanClassesReaderService implements LessonPlanClassesReader, OnModuleInit {
  constructor(
    private readonly dataSource: DataSource,
    private readonly registry: LessonPlanClassesRegistry,
    private readonly classes: ClassesService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  /**
   * The classes with a non-cancelled lesson of the plan, one query for the distinct class ids and
   * then one `ClassesService.getClassSummary` per class (U1 of GUS-175: the edition only comes out
   * of it, one class at a time; the number of classes that used a plan is in the dozens at most,
   * RNF-41). A class that is gone (`getClassSummary` answers null: it was soft-deleted) is left
   * out, so the answer has the same classes `countClassesByPlan` counts.
   */
  async findClassesUsingPlan(lessonPlanId: string): Promise<LessonPlanClassRef[]> {
    if (!isUUID(lessonPlanId)) return [];

    const rows = await this.dataSource
      .getRepository(Lesson)
      .createQueryBuilder("lesson")
      .select("lesson.classId", "classId")
      .distinct(true)
      .where("lesson.lessonPlanId = :lessonPlanId", { lessonPlanId })
      .andWhere("lesson.status <> :cancelled", { cancelled: LessonStatus.CANCELLED })
      .getRawMany<{ classId: string }>();

    const summaries = await Promise.all(
      rows.map((row) => this.classes.getClassSummary(row.classId)),
    );

    return summaries.flatMap((summary) =>
      summary === null
        ? []
        : [
            {
              id: summary.id,
              code: summary.code,
              name: summary.name,
              courseId: summary.courseId,
              edition: { id: summary.edition.id, name: summary.edition.name },
              status: toLessonPlanClassStatus(summary.status),
              archivedAt: summary.archivedAt,
            },
          ],
    );
  }

  /**
   * How many distinct classes used each plan, for a whole page of plans: the live classes
   * (`ClassesService.listClassRefs`, archived ones included) and then one aggregated query that
   * counts only the lessons of those classes, so a class that was deleted is not counted, as it is
   * not in `findClassesUsingPlan`. The number of queries does not depend on the number of plans.
   * Ids that are not UUIDs are dropped, and no plan to count (or no live class) is an empty map
   * without a query.
   */
  async countClassesByPlan(lessonPlanIds: readonly string[]): Promise<Map<string, number>> {
    const ids = [...new Set(lessonPlanIds)].filter((id) => isUUID(id));
    if (ids.length === 0) return new Map();

    const liveClasses = await this.classes.listClassRefs({ includeArchived: true });
    const liveClassIds = liveClasses.map((schoolClass) => schoolClass.id);
    if (liveClassIds.length === 0) return new Map();

    const rows = await this.dataSource
      .getRepository(Lesson)
      .createQueryBuilder("lesson")
      .select("lesson.lessonPlanId", "lessonPlanId")
      .addSelect("COUNT(DISTINCT lesson.classId)::int", "classCount")
      .where("lesson.lessonPlanId IN (:...ids)", { ids })
      .andWhere("lesson.status <> :cancelled", { cancelled: LessonStatus.CANCELLED })
      .andWhere("lesson.classId IN (:...liveClassIds)", { liveClassIds })
      .groupBy("lesson.lessonPlanId")
      .getRawMany<PlanClassCountRow>();

    return new Map(rows.map((row) => [row.lessonPlanId, Number(row.classCount)]));
  }
}
