/** When a lesson takes place: the day ("YYYY-MM-DD") and the wall clock ("HH:mm"). */
export type LessonTime = { date: string; startTime: string; endTime: string };

/**
 * Whether two lessons overlap (RF-052, the H2 of GUS-196): the same day, and the times as half-open
 * intervals `[startTime, endTime)`, so a lesson that ends when the other starts does not overlap it.
 * "HH:mm" strings with leading zeros compare in the order of the clock.
 *
 * A conscious copy of `slotsOverlap` of the classes, which this module cannot import (a module is a
 * closed box); unifying them in `shared/dates` is a refactor of its own.
 */
export function lessonsOverlap(a: LessonTime, b: LessonTime): boolean {
  return a.date === b.date && a.startTime < b.endTime && b.startTime < a.endTime;
}

/**
 * How many pairs of the lessons overlap: A over B and A over C are 2, and three lessons over one
 * another are 3. The lessons are grouped by day and every pair of a day is compared: a member has a
 * handful of lessons a day, so the pairs stay few.
 */
export function countOverlappingPairs(lessons: readonly LessonTime[]): number {
  const byDay = new Map<string, LessonTime[]>();
  for (const lesson of lessons) {
    const day = byDay.get(lesson.date);
    if (day === undefined) byDay.set(lesson.date, [lesson]);
    else day.push(lesson);
  }

  let pairs = 0;
  for (const day of byDay.values()) {
    for (let i = 0; i < day.length; i++) {
      for (let j = i + 1; j < day.length; j++) {
        if (lessonsOverlap(day[i], day[j])) pairs++;
      }
    }
  }
  return pairs;
}
