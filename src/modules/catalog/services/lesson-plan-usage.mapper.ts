import { PersonRefDto } from "@modules/people/dto/person-ref.response.dto";
import { LessonPlanClassItemResponseDto } from "../dto/lesson-plan-class-item.response.dto";
import { LessonPlanDetailDto } from "../dto/lesson-plan-detail.response.dto";
import { LessonPlanResponseDto } from "../dto/lesson-plan.response.dto";
import { LessonPlanUsageResponseDto } from "../dto/lesson-plan-usage.response.dto";
import { CourseCategory } from "../enums/course-category.enum";
import { CourseStatus } from "../enums/course-status.enum";
import { LessonPlanUsageStatus } from "../enums/lesson-plan-usage-status.enum";
import { CourseSummary } from "./courses.service";
import { LessonPlanClassRef } from "./lesson-plan-classes.registry";

/**
 * One line of the query of LessonPlanUsageService: a course that has the lesson plan in its
 * sequence, where the plan is in it, how many plans the sequence has, and the workload of the
 * course today and with the new duration of the plan (RN-24).
 */
export interface LessonPlanUsageRow {
  courseId: string;
  courseName: string;
  category: CourseCategory;
  courseArchivedAt: Date | null;
  position: number;
  lessonPlanCount: number;
  currentWorkloadMinutes: number;
  newWorkloadMinutes: number;
}

/**
 * By course name in pt-BR (an accented letter sorts with its base letter), then by id so the order
 * is stable. The same criterion as the prerequisites in course-response.mapper.ts.
 */
function byCourseName(a: LessonPlanUsageRow, b: LessonPlanUsageRow): number {
  return a.courseName.localeCompare(b.courseName, "pt-BR") || a.courseId.localeCompare(b.courseId);
}

/** The status of the course is not a column: it follows `archived_at` (RN-27). */
function courseStatusOf(row: LessonPlanUsageRow): CourseStatus {
  return row.courseArchivedAt === null ? CourseStatus.ACTIVE : CourseStatus.ARCHIVED;
}

/**
 * The newest edition first (the name is `YYYY.N`, so the alphabetical order is the chronological
 * one), then the code of the class in pt-BR without telling upper from lower case, then the id so
 * the order is stable. The same order as `currentClasses` of the enrollments (M14).
 */
function byEditionThenCode(a: LessonPlanClassRef, b: LessonPlanClassRef): number {
  return (
    b.edition.name.localeCompare(a.edition.name) ||
    a.code.localeCompare(b.code, "pt-BR", { sensitivity: "base" }) ||
    a.id.localeCompare(b.id)
  );
}

/**
 * The classes that already used the plan, in the order of `byEditionThenCode`, each with the name
 * of its course. A class whose course is not in `courses` is left out: the foreign key makes it
 * impossible, and the lookup of the courses reads the deleted ones too, so it never happens; the
 * guard is only there so a missing course cannot turn into a `courseName` that is undefined.
 */
function toUsedInClasses(
  classes: readonly LessonPlanClassRef[],
  courses: ReadonlyMap<string, CourseSummary>,
): LessonPlanClassItemResponseDto[] {
  return [...classes].sort(byEditionThenCode).flatMap((schoolClass) => {
    const course = courses.get(schoolClass.courseId);
    if (course === undefined) return [];

    return [
      {
        classId: schoolClass.id,
        classCode: schoolClass.code,
        className: schoolClass.name,
        courseId: schoolClass.courseId,
        courseName: course.name,
        editionId: schoolClass.edition.id,
        editionName: schoolClass.edition.name,
        classStatus: schoolClass.status,
        classArchivedAt: schoolClass.archivedAt,
      },
    ];
  });
}

/**
 * The detail of a lesson plan (RF-017): the plan as LessonPlanResponseDto answers it, plus who
 * created it, the courses that use it and, since GUS-175, the classes that already used it.
 * Explicit projection: no field reaches the response by accident. `createdBy` is null when that
 * person was deleted. The status is derived from the rows of the courses only (in use when there is
 * at least one), never stored, and has nothing to do with `archivedAt` or with `usedInClasses`:
 * a plan taken out of every course keeps its classes and is still `unused`.
 */
export function toLessonPlanDetail(
  plan: LessonPlanResponseDto,
  createdBy: PersonRefDto | null,
  rows: readonly LessonPlanUsageRow[],
  classes: readonly LessonPlanClassRef[],
  courses: ReadonlyMap<string, CourseSummary>,
): LessonPlanDetailDto {
  return {
    id: plan.id,
    title: plan.title,
    objective: plan.objective,
    expectedDurationMinutes: plan.expectedDurationMinutes,
    contents: [...plan.contents],
    materialUrl: plan.materialUrl,
    archivedAt: plan.archivedAt,
    archivedById: plan.archivedById,
    archiveReason: plan.archiveReason,
    createdById: plan.createdById,
    createdAt: plan.createdAt,
    updatedAt: plan.updatedAt,
    status: rows.length > 0 ? LessonPlanUsageStatus.IN_USE : LessonPlanUsageStatus.UNUSED,
    createdBy: createdBy === null ? null : { id: createdBy.id, name: createdBy.name },
    usedIn: [...rows].sort(byCourseName).map((row) => ({
      courseId: row.courseId,
      courseName: row.courseName,
      category: row.category,
      position: row.position,
      lessonPlanCount: row.lessonPlanCount,
      courseStatus: courseStatusOf(row),
    })),
    usedInClasses: toUsedInClasses(classes, courses),
  };
}

/**
 * The simulation of a change of duration (RF-017): the workload of each course that uses the
 * plan, today and with `newDurationMinutes`, in the order of the course names. The workloads come
 * calculated in the rows: nothing is added up here.
 */
export function toLessonPlanUsage(
  lessonPlanId: string,
  currentDurationMinutes: number,
  newDurationMinutes: number,
  rows: readonly LessonPlanUsageRow[],
): LessonPlanUsageResponseDto {
  return {
    lessonPlanId,
    currentDurationMinutes,
    newDurationMinutes,
    courses: [...rows].sort(byCourseName).map((row) => ({
      courseId: row.courseId,
      courseName: row.courseName,
      position: row.position,
      lessonPlanCount: row.lessonPlanCount,
      currentWorkloadMinutes: row.currentWorkloadMinutes,
      newWorkloadMinutes: row.newWorkloadMinutes,
    })),
  };
}
