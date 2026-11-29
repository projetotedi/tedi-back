import { EnrollmentScheduleConflictResponseDto } from "../dto/enrollment-schedule-conflict.response.dto";
import { ClassLessonSlot } from "./class-lessons.registry";
import { EnrollmentClassRow, toEnrollmentClassRef } from "./enrollment-response.mapper";

/** Another active class of a student, with its edition, as the warning of a conflict reads it. */
export interface StudentActiveClassRow extends EnrollmentClassRow {
  studentId: string;
}

/** When a lesson takes place: the day ("YYYY-MM-DD") and the wall clock ("HH:mm"). */
export type LessonTime = Pick<ClassLessonSlot, "date" | "startTime" | "endTime">;

/**
 * Whether two lessons overlap (RN-19): the same day, and the times as half-open intervals
 * `[startTime, endTime)`, so a lesson that ends when the other starts does not overlap it.
 * "HH:mm" strings with leading zeros compare in the order of the clock.
 */
export function slotsOverlap(a: LessonTime, b: LessonTime): boolean {
  return a.date === b.date && a.startTime < b.endTime && b.startTime < a.endTime;
}

/**
 * The earliest day on which a lesson of `targetSlots` overlaps one of `otherSlots`, or null when
 * none does. The inputs come in any order. Every pair is compared: the lessons of a class from today
 * on are a few dozen, so the pairs of two classes stay in the thousands.
 */
export function firstOverlapDate(
  targetSlots: readonly LessonTime[],
  otherSlots: readonly LessonTime[],
): string | null {
  let first: string | null = null;
  for (const target of targetSlots) {
    for (const other of otherSlots) {
      if (slotsOverlap(target, other) && (first === null || target.date < first)) {
        first = target.date;
      }
    }
  }
  return first;
}

/**
 * The schedule conflicts of the students enrolled now in `classId` (RN-19): one item per student and
 * other class of `studentClasses` with a lesson of `slots` that overlaps a lesson of `classId`, with
 * the first day of the overlap. The first day is calculated once per class, however many students
 * share it. In the order of `studentIds` (at most 100, the limit of the body), then in the order of
 * `studentClasses` (the caller reads them by edition, code and id). A class without a lesson in
 * `slots` has no conflict, and neither has anyone when `classId` has none.
 */
export function scheduleConflictsOf(
  classId: string,
  studentIds: readonly string[],
  studentClasses: readonly StudentActiveClassRow[],
  slots: readonly ClassLessonSlot[],
): EnrollmentScheduleConflictResponseDto[] {
  const slotsByClass = new Map<string, ClassLessonSlot[]>();
  for (const slot of slots) {
    const classSlots = slotsByClass.get(slot.classId);
    if (classSlots === undefined) slotsByClass.set(slot.classId, [slot]);
    else classSlots.push(slot);
  }

  const targetSlots = slotsByClass.get(classId);
  if (targetSlots === undefined) return [];

  const firstDateByClass = new Map<string, string>();
  for (const otherClassId of new Set(studentClasses.map((row) => row.classId))) {
    const otherSlots = slotsByClass.get(otherClassId);
    const firstDate = otherSlots === undefined ? null : firstOverlapDate(targetSlots, otherSlots);
    if (firstDate !== null) firstDateByClass.set(otherClassId, firstDate);
  }

  return studentIds.flatMap((studentId) =>
    studentClasses.flatMap((row) => {
      const firstConflictDate = firstDateByClass.get(row.classId);
      return row.studentId !== studentId || firstConflictDate === undefined
        ? []
        : [{ studentId, class: toEnrollmentClassRef(row), firstConflictDate }];
    }),
  );
}
