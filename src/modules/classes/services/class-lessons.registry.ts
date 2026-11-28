import { Injectable } from "@nestjs/common";
import { EntityManager } from "typeorm";

/**
 * What `classes` asks the lessons before it shortens the period of a class (GUS-195): how many
 * non-cancelled lessons fall outside `[startDate, endDate]`. `lessons` implements it, because the
 * lessons live there and `classes` cannot import `lessons` (the arrow is `lessons -> classes`,
 * docs/ARCHITECTURE.md section 3).
 *
 * Invariant: the implementation takes NO lock. `countNonCancelledOutsidePeriod` runs inside the
 * transaction of `ClassesService.update` (`manager`), after it locked the class FOR UPDATE;
 * lesson writes lock the class FOR SHARE, so no lesson can be created or rescheduled into the old
 * period while the edit runs, and a lock here is neither needed nor safe.
 */
export interface ClassLessonsReader {
  /** How many non-cancelled lessons of `classId` have `date < startDate` or `date > endDate`. */
  countNonCancelledOutsidePeriod(
    classId: string,
    startDate: string,
    endDate: string,
    manager?: EntityManager,
  ): Promise<number>;
}

/**
 * Where the module of the lessons plugs in the reader of lessons outside a class period.
 * `ClassesModule` exports it, `lessons` registers its reader in `onModuleInit`, and
 * `ClassesService.update` asks it (409 CLASS_HAS_LESSONS_OUTSIDE_PERIOD).
 *
 * Without a reader registered there are no lessons outside the period as far as `classes` knows,
 * so it answers 0 (a null object): an application that loads `classes` without `lessons` still
 * edits class periods.
 */
@Injectable()
export class ClassLessonsRegistry implements ClassLessonsReader {
  private reader: ClassLessonsReader | null = null;

  /**
   * Plugs the reader in. One only: a second one would split the truth about the lessons of a
   * class, so it throws instead of choosing between them.
   */
  register(reader: ClassLessonsReader): void {
    if (this.reader !== null) {
      throw new Error("A class lessons reader is already registered.");
    }
    this.reader = reader;
  }

  /** Non-cancelled lessons of the class outside `[startDate, endDate]` (see the port). */
  async countNonCancelledOutsidePeriod(
    classId: string,
    startDate: string,
    endDate: string,
    manager?: EntityManager,
  ): Promise<number> {
    if (this.reader === null) return 0;

    return this.reader.countNonCancelledOutsidePeriod(classId, startDate, endDate, manager);
  }
}
