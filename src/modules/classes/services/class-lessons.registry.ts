import { Injectable } from "@nestjs/common";
import { EntityManager } from "typeorm";

/**
 * When a lesson of a class takes place, as the port answers it: the day ("YYYY-MM-DD") and the
 * wall clock of America/Sao_Paulo ("HH:mm", `startTime` before `endTime`).
 */
export interface ClassLessonSlot {
  classId: string;
  date: string;
  startTime: string;
  endTime: string;
}

/**
 * What `classes` asks the lessons, which live in `lessons`: `classes` cannot import `lessons` (the
 * arrow is `lessons -> classes`, docs/ARCHITECTURE.md section 3), so `lessons` implements it.
 * - Before it shortens the period of a class (GUS-195): how many non-cancelled lessons fall outside
 *   `[startDate, endDate]`.
 * - Before it enrolls students (GUS-196): when the non-cancelled lessons of some classes take place,
 *   from a day on, for the warning of a schedule conflict (RN-19, section 19.1).
 *
 * Invariant: the implementation takes NO lock. `countNonCancelledOutsidePeriod` runs inside the
 * transaction of `ClassesService.update` (`manager`), after it locked the class FOR UPDATE;
 * lesson writes lock the class FOR SHARE, so no lesson can be created or rescheduled into the old
 * period while the edit runs, and a lock here is neither needed nor safe.
 * `findNonCancelledLessonSlots` runs inside the transaction of the enrollment, after the class of
 * the enrollment is locked FOR UPDATE: the lessons of that class cannot change meanwhile, for the
 * same reason. The lessons of the other classes can, so they are a snapshot, which is enough for a
 * warning.
 */
export interface ClassLessonsReader {
  /** How many non-cancelled lessons of `classId` have `date < startDate` or `date > endDate`. */
  countNonCancelledOutsidePeriod(
    classId: string,
    startDate: string,
    endDate: string,
    manager?: EntityManager,
  ): Promise<number>;

  /**
   * The non-cancelled lessons of `classIds` with `date >= fromDate`, one slot each, in no
   * guaranteed order.
   */
  findNonCancelledLessonSlots(
    classIds: readonly string[],
    fromDate: string,
    manager?: EntityManager,
  ): Promise<ClassLessonSlot[]>;
}

/**
 * Where the module of the lessons plugs in the reader of the lessons of a class. `ClassesModule`
 * exports it, `lessons` registers its reader in `onModuleInit`, `ClassesService.update` asks it
 * (409 CLASS_HAS_LESSONS_OUTSIDE_PERIOD) and so does the warning of a schedule conflict of the
 * enrollment (`EnrollmentScheduleConflictsService`, GUS-196).
 *
 * Without a reader registered there are no lessons as far as `classes` knows, so it answers 0 and
 * no slot (a null object): an application that loads `classes` without `lessons` still edits class
 * periods and enrolls students, with no schedule conflict.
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

  /** The slots of the non-cancelled lessons of the classes from `fromDate` on (see the port). */
  async findNonCancelledLessonSlots(
    classIds: readonly string[],
    fromDate: string,
    manager?: EntityManager,
  ): Promise<ClassLessonSlot[]> {
    if (this.reader === null) return [];

    return this.reader.findNonCancelledLessonSlots(classIds, fromDate, manager);
  }
}
