import { LessonTime, lessonTimesOverlap } from "@shared/dates/lesson-time";

/**
 * How many pairs of the lessons overlap (`lessonTimesOverlap`: the same day and half-open
 * intervals): A over B and A over C are 2, and three lessons over one another are 3. The lessons are
 * grouped by day and every pair of a day is compared: a member has a handful of lessons a day, so
 * the pairs stay few.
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
        if (lessonTimesOverlap(day[i], day[j])) pairs++;
      }
    }
  }
  return pairs;
}
