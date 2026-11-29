import { Injectable } from "@nestjs/common";
import { EntityManager } from "typeorm";

/**
 * The attendance rates of the enrollments of the history of a student (GUS-202): each one, and all
 * of them together.
 */
export interface HistoryAttendanceRates {
  /**
   * The rate of each enrollment with a recorded roll call, as `attendanceRates` answers it; one left
   * out has none (null).
   */
  byEnrollment: Map<string, number>;
  /**
   * The presences of all the enrollments summed over their recorded roll calls summed, with the rule
   * and the rounding of each one; never the mean of their rates. Null without any recorded roll call.
   */
  overall: number | null;
}

/**
 * What `classes` asks the attendance about an enrollment (GUS-166, docs/ARCHITECTURE.md section
 * 18.1): its attendance rate, for the list of a class and the history of a student, and whether it
 * has an attendance, before it removes it. `attendance` implements it, because the attendance lives
 * there and `classes` cannot import `attendance` (the arrow is `attendance -> classes`).
 *
 * Invariant: the implementation takes NO lock (section 19, M1). `countAttendance` runs inside the
 * transaction of the removal (`manager`), after it locked the class and the enrollment FOR UPDATE;
 * the roll call locks the lesson and the class before its own rows, so a count that locked them
 * could make the two wait for each other.
 */
export interface EnrollmentAttendanceReader {
  /**
   * The attendance rate of each enrollment (presences over the roll calls recorded for it in lessons
   * not cancelled, from 0 to 1 with two decimals), in ONE call for the whole page or history. An
   * enrollment without a recorded roll call is left out of the map: the caller reads it as null.
   */
  attendanceRates(enrollmentIds: readonly string[]): Promise<Map<string, number>>;

  /**
   * The attendance rates of the history of a student (GUS-202), in ONE call for the whole history:
   * the rate of each enrollment, as `attendanceRates` answers it, and the overall one of all of them.
   * Both come from the same rows, so the items and the summary of the history read the same picture.
   * The ids are the enrollments of ONE student: the overall rate sums whatever it is given.
   */
  historyAttendanceRates(enrollmentIds: readonly string[]): Promise<HistoryAttendanceRates>;

  /** How many attendances are signed for the enrollment, read with the `manager` of the caller. */
  countAttendance(manager: EntityManager, enrollmentId: string): Promise<number>;
}

/**
 * Where the module of the attendance plugs in the reader of the attendance of the enrollments.
 * `ClassesModule` exports it, `attendance` registers its reader in `onModuleInit`, and
 * `EnrollmentListingService` (the rates) and `EnrollmentsService.remove` (409
 * ENROLLMENT_NOT_REMOVABLE with attendance) ask it.
 *
 * It is a port, not an event: both are reads, the second one decides a write, and the 409 belongs to
 * the service of the enrollment (section 10.3).
 *
 * Without a reader registered there is no attendance as far as `classes` knows, so the rates come
 * empty (every `attendanceRate` is null, the overall one too) and the count is 0 (a null object): an
 * application that loads `classes` without `attendance` still lists and removes its enrollments.
 */
@Injectable()
export class EnrollmentAttendanceRegistry implements EnrollmentAttendanceReader {
  private reader: EnrollmentAttendanceReader | null = null;

  /**
   * Plugs the reader in. One only: a second one would split the truth about the attendance of an
   * enrollment, so it throws instead of choosing between them.
   */
  register(reader: EnrollmentAttendanceReader): void {
    if (this.reader !== null) {
      throw new Error("An enrollment attendance reader is already registered.");
    }
    this.reader = reader;
  }

  /** The attendance rate of each enrollment that has one (see the port). */
  async attendanceRates(enrollmentIds: readonly string[]): Promise<Map<string, number>> {
    if (this.reader === null) return new Map();

    return this.reader.attendanceRates(enrollmentIds);
  }

  /** The rate of each enrollment of the history and the overall one, in one call (see the port). */
  async historyAttendanceRates(enrollmentIds: readonly string[]): Promise<HistoryAttendanceRates> {
    if (this.reader === null) return { byEnrollment: new Map(), overall: null };

    return this.reader.historyAttendanceRates(enrollmentIds);
  }

  /** The attendances of the enrollment, read with the `manager` of the caller (see the port). */
  async countAttendance(manager: EntityManager, enrollmentId: string): Promise<number> {
    if (this.reader === null) return 0;

    return this.reader.countAttendance(manager, enrollmentId);
  }
}
