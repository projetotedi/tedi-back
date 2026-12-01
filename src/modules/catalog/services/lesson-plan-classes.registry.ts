import { Injectable } from "@nestjs/common";
import { LessonPlanClassStatus } from "../enums/lesson-plan-class-status.enum";

// Re-exported so the module that implements the port imports it all from this file and never
// reaches into `catalog/enums/*`.
export { LessonPlanClassStatus } from "../enums/lesson-plan-class-status.enum";

/**
 * A class (turma) that already used a lesson plan, as the catalog needs it to show it on the detail
 * of the plan (GUS-175): who the class is, its course, its edition, its progress and whether it is
 * archived. The course name is not here: the catalog reads it from its own courses.
 */
export interface LessonPlanClassRef {
  id: string;
  code: string;
  name: string | null;
  courseId: string;
  edition: { id: string; name: string };
  status: LessonPlanClassStatus;
  /** Null while the class is active; the instant of the archive otherwise (RN-27). */
  archivedAt: Date | null;
}

/**
 * What the catalog asks the lessons about a lesson plan (GUS-175, RF-017): in which classes it was
 * already used. A class used a plan when it has at least one lesson of that plan that is not
 * cancelled (a cancelled lesson is final and did not happen, RN-07). `lessons` implements it,
 * because the lessons and their classes live there and `catalog` can import neither (the arrows
 * are `lessons -> catalog` and `lessons -> classes`, docs/ARCHITECTURE.md section 3).
 *
 * Invariant: the implementation takes NO lock. Both reads are plain selects for a screen, and the
 * count of a page of plans must never disagree with the length of the list of one plan, so both
 * apply the same rule: lessons that were not cancelled nor deleted, in classes that were not
 * deleted (archived classes included, RN-27).
 */
export interface LessonPlanClassesReader {
  /**
   * The classes with at least one non-cancelled lesson of `lessonPlanId`, each class once, in no
   * particular order. An id that is not a UUID has no classes.
   */
  findClassesUsingPlan(lessonPlanId: string): Promise<LessonPlanClassRef[]>;

  /**
   * The same rule counted by plan, for a whole page of plans in one call: how many distinct
   * classes used each plan. A plan with no class is left out of the map, and so is an id that is
   * not a UUID: whoever reads uses `map.get(id) ?? 0`.
   */
  countClassesByPlan(lessonPlanIds: readonly string[]): Promise<Map<string, number>>;
}

/**
 * Where the module of the lessons plugs in the reader of the classes of a lesson plan.
 * `CatalogModule` exports it, `lessons` registers its reader in `onModuleInit`, and the detail of a
 * plan (`usedInClasses`) and the list of plans (`classCount`) ask it.
 *
 * Without a reader registered there are no classes as far as the catalog knows, so it answers `[]`
 * and an empty map (a null object): an application that loads `catalog` without `lessons` still
 * reads and lists lesson plans.
 */
@Injectable()
export class LessonPlanClassesRegistry implements LessonPlanClassesReader {
  private reader: LessonPlanClassesReader | null = null;

  /**
   * Plugs the reader in. One only: a second one would split the truth about the classes of a plan,
   * so it throws instead of choosing between them.
   */
  register(reader: LessonPlanClassesReader): void {
    if (this.reader !== null) {
      throw new Error("A lesson plan classes reader is already registered.");
    }
    this.reader = reader;
  }

  /** The classes that used the plan (see the port). */
  async findClassesUsingPlan(lessonPlanId: string): Promise<LessonPlanClassRef[]> {
    if (this.reader === null) return [];

    return this.reader.findClassesUsingPlan(lessonPlanId);
  }

  /** How many classes used each plan, in one call (see the port). */
  async countClassesByPlan(lessonPlanIds: readonly string[]): Promise<Map<string, number>> {
    if (this.reader === null) return new Map();

    return this.reader.countClassesByPlan(lessonPlanIds);
  }
}
