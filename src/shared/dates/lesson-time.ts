/** When a lesson takes place: the day ("YYYY-MM-DD") and the wall clock ("HH:mm"). */
export type LessonTime = { date: string; startTime: string; endTime: string };

/**
 * Whether two lessons overlap: the same day, and the times as half-open intervals
 * `[startTime, endTime)`, so a lesson that ends when the other starts does not overlap it.
 * "HH:mm" strings with leading zeros compare in the order of the clock. The one rule of a schedule
 * conflict: of the enrollments of a student (RN-19, GUS-196) and of the confirmed assignments of a
 * member (RF-052, GUS-200).
 */
export function lessonTimesOverlap(a: LessonTime, b: LessonTime): boolean {
  return a.date === b.date && a.startTime < b.endTime && b.startTime < a.endTime;
}
