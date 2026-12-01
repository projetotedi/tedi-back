/**
 * The key of the advisory lock that serializes every writer of the attendance of the members of one
 * lesson: the PUT of the list and the justification of an absence (GUS-200). One prefix for both, so
 * they wait for each other in line and never in a circle.
 */
export function memberAttendanceLockKey(lessonId: string): string {
  return `attendance.members:${lessonId}`;
}
