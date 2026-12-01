import { PersonRefDto } from "@modules/people/dto/person-ref.response.dto";
import { LessonPlanResponseDto } from "../dto/lesson-plan.response.dto";
import { CourseCategory } from "../enums/course-category.enum";
import { CourseStatus } from "../enums/course-status.enum";
import { LessonPlanClassStatus } from "../enums/lesson-plan-class-status.enum";
import { LessonPlanUsageStatus } from "../enums/lesson-plan-usage-status.enum";
import { CourseSummary } from "../services/courses.service";
import { LessonPlanClassRef } from "../services/lesson-plan-classes.registry";
import {
  LessonPlanUsageRow,
  toLessonPlanDetail,
  toLessonPlanUsage,
} from "../services/lesson-plan-usage.mapper";

const PLAN_ID = "01999a3e-7c1b-7000-8000-000000000001";
const COURSE_A_ID = "01999a3e-7c1b-7000-8000-00000000000a";
const COURSE_B_ID = "01999a3e-7c1b-7000-8000-00000000000b";
const CREATOR_ID = "01999a3e-0000-7000-8000-0000000000aa";
const CLASS_A_ID = "01999a3e-7c1b-7000-8000-0000000000c1";
const EDITION_1_ID = "01999a3e-7c1b-7000-8000-0000000000e1";
const EDITION_2_ID = "01999a3e-7c1b-7000-8000-0000000000e2";
const CREATED_AT = new Date("2026-09-01T12:00:00.000Z");
const UPDATED_AT = new Date("2026-09-02T12:00:00.000Z");
const ARCHIVED_AT = new Date("2026-10-01T13:00:00.000Z");

const PLAN: LessonPlanResponseDto = {
  id: PLAN_ID,
  title: "Teclado, mouse e janelas",
  objective: "Familiarizar o aluno com o teclado.",
  expectedDurationMinutes: 90,
  contents: ["Teclado e mouse", "Janelas do sistema"],
  materialUrl: "https://drive.google.com/file/d/exemplo/view",
  archivedAt: null,
  archivedById: null,
  archiveReason: null,
  createdById: CREATOR_ID,
  createdAt: CREATED_AT,
  updatedAt: UPDATED_AT,
};

const CREATOR: PersonRefDto = { id: CREATOR_ID, name: "Carla Menezes" };

const NO_CLASSES: LessonPlanClassRef[] = [];
const NO_COURSES: ReadonlyMap<string, CourseSummary> = new Map();

const COURSES: ReadonlyMap<string, CourseSummary> = new Map([
  [
    COURSE_A_ID,
    {
      id: COURSE_A_ID,
      name: "Curso A",
      category: CourseCategory.BASIC,
      status: CourseStatus.ACTIVE,
    },
  ],
  [
    COURSE_B_ID,
    {
      id: COURSE_B_ID,
      name: "Curso B",
      category: CourseCategory.ADVANCED,
      status: CourseStatus.ARCHIVED,
    },
  ],
]);

function buildClass(overrides: Partial<LessonPlanClassRef> = {}): LessonPlanClassRef {
  return {
    id: CLASS_A_ID,
    code: "INFO-A",
    name: null,
    courseId: COURSE_A_ID,
    edition: { id: EDITION_1_ID, name: "2026.1" },
    status: LessonPlanClassStatus.PLANNED,
    archivedAt: null,
    ...overrides,
  };
}

function buildRow(overrides: Partial<LessonPlanUsageRow> = {}): LessonPlanUsageRow {
  return {
    courseId: COURSE_A_ID,
    courseName: "Curso A",
    category: CourseCategory.BASIC,
    courseArchivedAt: null,
    position: 2,
    lessonPlanCount: 4,
    currentWorkloadMinutes: 360,
    newWorkloadMinutes: 390,
    ...overrides,
  };
}

describe("toLessonPlanDetail()", () => {
  it("maps each row to a usedIn item with position, lessonPlanCount, category and courseStatus", () => {
    const rows = [
      buildRow(),
      buildRow({
        courseId: COURSE_B_ID,
        courseName: "Curso B",
        category: CourseCategory.ADVANCED,
        position: 5,
        lessonPlanCount: 6,
        currentWorkloadMinutes: 600,
        newWorkloadMinutes: 630,
      }),
    ];

    const detail = toLessonPlanDetail(PLAN, CREATOR, rows, NO_CLASSES, NO_COURSES);

    expect(detail.usedIn).toEqual([
      {
        courseId: COURSE_A_ID,
        courseName: "Curso A",
        category: CourseCategory.BASIC,
        position: 2,
        lessonPlanCount: 4,
        courseStatus: CourseStatus.ACTIVE,
      },
      {
        courseId: COURSE_B_ID,
        courseName: "Curso B",
        category: CourseCategory.ADVANCED,
        position: 5,
        lessonPlanCount: 6,
        courseStatus: CourseStatus.ACTIVE,
      },
    ]);
  });

  it("derives status unused for no rows and in_use otherwise", () => {
    expect(toLessonPlanDetail(PLAN, CREATOR, [], NO_CLASSES, NO_COURSES)).toMatchObject({
      status: LessonPlanUsageStatus.UNUSED,
      usedIn: [],
    });
    expect(toLessonPlanDetail(PLAN, CREATOR, [buildRow()], NO_CLASSES, NO_COURSES).status).toBe(
      LessonPlanUsageStatus.IN_USE,
    );
  });

  it("keeps the status independent of the archiving of the plan", () => {
    const archivedPlan = { ...PLAN, archivedAt: ARCHIVED_AT, archivedById: CREATOR_ID };

    expect(
      toLessonPlanDetail(archivedPlan, CREATOR, [buildRow()], NO_CLASSES, NO_COURSES).status,
    ).toBe(LessonPlanUsageStatus.IN_USE);
    expect(toLessonPlanDetail(archivedPlan, CREATOR, [], NO_CLASSES, NO_COURSES).status).toBe(
      LessonPlanUsageStatus.UNUSED,
    );
  });

  it("marks courseStatus archived when the course has archivedAt", () => {
    const detail = toLessonPlanDetail(
      PLAN,
      CREATOR,
      [
        buildRow({ courseId: COURSE_A_ID, courseName: "Curso A", courseArchivedAt: ARCHIVED_AT }),
        buildRow({ courseId: COURSE_B_ID, courseName: "Curso B", courseArchivedAt: null }),
      ],
      NO_CLASSES,
      NO_COURSES,
    );

    expect(detail.usedIn.map((item) => [item.courseName, item.courseStatus])).toEqual([
      ["Curso A", CourseStatus.ARCHIVED],
      ["Curso B", CourseStatus.ACTIVE],
    ]);
  });

  it("orders by course name in pt-BR, accents included ('Álgebra' before 'Banco'), then by id", () => {
    const detail = toLessonPlanDetail(
      PLAN,
      CREATOR,
      [
        buildRow({ courseId: "id-3", courseName: "Banco de dados" }),
        buildRow({ courseId: "id-2", courseName: "Zoologia" }),
        buildRow({ courseId: "id-1", courseName: "Álgebra" }),
        buildRow({ courseId: "id-5", courseName: "Excel" }),
        buildRow({ courseId: "id-4", courseName: "Excel" }),
      ],
      NO_CLASSES,
      NO_COURSES,
    );

    expect(detail.usedIn.map((item) => [item.courseName, item.courseId])).toEqual([
      ["Álgebra", "id-1"],
      ["Banco de dados", "id-3"],
      ["Excel", "id-4"],
      ["Excel", "id-5"],
      ["Zoologia", "id-2"],
    ]);
  });

  it("does not reorder the rows it was given", () => {
    const rows = [
      buildRow({ courseId: "id-2", courseName: "Zoologia" }),
      buildRow({ courseId: "id-1", courseName: "Álgebra" }),
    ];

    toLessonPlanDetail(PLAN, CREATOR, rows, NO_CLASSES, NO_COURSES);

    expect(rows.map((row) => row.courseName)).toEqual(["Zoologia", "Álgebra"]);
  });

  it("keeps every field of the plan and adds createdBy, null when given null", () => {
    const detail = toLessonPlanDetail(PLAN, CREATOR, [buildRow()], NO_CLASSES, NO_COURSES);

    expect(detail).toEqual({
      ...PLAN,
      status: LessonPlanUsageStatus.IN_USE,
      createdBy: { id: CREATOR_ID, name: "Carla Menezes" },
      usedIn: expect.any(Array),
      usedInClasses: [],
    });
    expect(toLessonPlanDetail(PLAN, null, [], NO_CLASSES, NO_COURSES).createdBy).toBeNull();
  });

  it("projects only the fields of the DTO: nothing else of the plan or of the row gets through", () => {
    const planWithExtras = { ...PLAN, passwordHash: "secret" } as LessonPlanResponseDto;
    const rowWithExtras = { ...buildRow(), deletedAt: null };
    const creatorWithExtras = { ...CREATOR, email: "carla@example.com" } as PersonRefDto;

    const detail = toLessonPlanDetail(
      planWithExtras,
      creatorWithExtras,
      [rowWithExtras],
      NO_CLASSES,
      NO_COURSES,
    );

    expect(Object.keys(detail).sort()).toEqual(
      [...Object.keys(PLAN), "status", "createdBy", "usedIn", "usedInClasses"].sort(),
    );
    expect(Object.keys(detail.createdBy ?? {}).sort()).toEqual(["id", "name"]);
    expect(Object.keys(detail.usedIn[0]).sort()).toEqual([
      "category",
      "courseId",
      "courseName",
      "courseStatus",
      "lessonPlanCount",
      "position",
    ]);
  });

  describe("usedInClasses", () => {
    it("maps each class to an item with its course name, edition, status and archivedAt", () => {
      const detail = toLessonPlanDetail(
        PLAN,
        CREATOR,
        [],
        [
          buildClass({
            name: "Turma da manhã",
            status: LessonPlanClassStatus.IN_PROGRESS,
            archivedAt: ARCHIVED_AT,
          }),
        ],
        COURSES,
      );

      expect(detail.usedInClasses).toEqual([
        {
          classId: CLASS_A_ID,
          classCode: "INFO-A",
          className: "Turma da manhã",
          courseId: COURSE_A_ID,
          courseName: "Curso A",
          editionId: EDITION_1_ID,
          editionName: "2026.1",
          classStatus: LessonPlanClassStatus.IN_PROGRESS,
          classArchivedAt: ARCHIVED_AT,
        },
      ]);
    });

    it("answers className null and classArchivedAt null for a class with neither", () => {
      const detail = toLessonPlanDetail(PLAN, CREATOR, [], [buildClass()], COURSES);

      expect(detail.usedInClasses[0]).toMatchObject({ className: null, classArchivedAt: null });
    });

    it("answers usedInClasses [] for no classes", () => {
      expect(toLessonPlanDetail(PLAN, CREATOR, [buildRow()], NO_CLASSES, COURSES)).toMatchObject({
        usedIn: expect.any(Array),
        usedInClasses: [],
      });
    });

    it("projects only the fields of the DTO: nothing else of the class or of the course gets through", () => {
      const classWithExtras = { ...buildClass(), startDate: "2026-03-03", creationRank: 3 };

      const detail = toLessonPlanDetail(PLAN, CREATOR, [], [classWithExtras], COURSES);

      expect(Object.keys(detail.usedInClasses[0]).sort()).toEqual([
        "classArchivedAt",
        "classCode",
        "classId",
        "className",
        "classStatus",
        "courseId",
        "courseName",
        "editionId",
        "editionName",
      ]);
    });

    it("takes the course name from the course of the class, not from the courses of usedIn", () => {
      const detail = toLessonPlanDetail(
        PLAN,
        CREATOR,
        [buildRow({ courseId: COURSE_A_ID, courseName: "Curso A" })],
        [buildClass({ courseId: COURSE_B_ID })],
        COURSES,
      );

      expect(detail.usedIn.map((item) => item.courseId)).toEqual([COURSE_A_ID]);
      expect(detail.usedInClasses.map((item) => [item.courseId, item.courseName])).toEqual([
        [COURSE_B_ID, "Curso B"],
      ]);
    });

    it("orders by edition, the newest first, then by code without telling upper from lower case, then by id", () => {
      const edition2 = { id: EDITION_2_ID, name: "2026.2" };
      const detail = toLessonPlanDetail(
        PLAN,
        CREATOR,
        [],
        [
          buildClass({ id: "id-1", code: "INFO-B" }),
          buildClass({ id: "id-2", code: "info-a" }),
          buildClass({ id: "id-3", code: "INFO-Z", edition: edition2 }),
          buildClass({ id: "id-4", code: "Info-C" }),
          buildClass({ id: "id-6", code: "ÁGUA", edition: { id: "ed-0", name: "2025.2" } }),
          buildClass({ id: "id-5", code: "AGUA", edition: { id: "ed-0", name: "2025.2" } }),
        ],
        COURSES,
      );

      expect(detail.usedInClasses.map((item) => [item.editionName, item.classCode])).toEqual([
        ["2026.2", "INFO-Z"],
        ["2026.1", "info-a"],
        ["2026.1", "INFO-B"],
        ["2026.1", "Info-C"],
        ["2025.2", "AGUA"],
        ["2025.2", "ÁGUA"],
      ]);
    });

    it("breaks a tie of edition and code by the id of the class", () => {
      const detail = toLessonPlanDetail(
        PLAN,
        CREATOR,
        [],
        [buildClass({ id: "id-2" }), buildClass({ id: "id-1" })],
        COURSES,
      );

      expect(detail.usedInClasses.map((item) => item.classId)).toEqual(["id-1", "id-2"]);
    });

    it("does not reorder the classes it was given", () => {
      const classes = [
        buildClass({ id: "id-1", edition: { id: EDITION_1_ID, name: "2026.1" } }),
        buildClass({ id: "id-2", edition: { id: EDITION_2_ID, name: "2026.2" } }),
      ];

      toLessonPlanDetail(PLAN, CREATOR, [], classes, COURSES);

      expect(classes.map((schoolClass) => schoolClass.id)).toEqual(["id-1", "id-2"]);
    });

    it("leaves out a class whose course is not among the courses it was given", () => {
      const detail = toLessonPlanDetail(
        PLAN,
        CREATOR,
        [],
        [buildClass({ id: "id-1" }), buildClass({ id: "id-2", courseId: "not-in-the-map" })],
        COURSES,
      );

      expect(detail.usedInClasses.map((item) => item.classId)).toEqual(["id-1"]);
    });

    it("keeps the status about the courses only: a plan with classes and in no course is unused", () => {
      const detail = toLessonPlanDetail(PLAN, CREATOR, [], [buildClass()], COURSES);

      expect(detail.status).toBe(LessonPlanUsageStatus.UNUSED);
      expect(detail.usedIn).toEqual([]);
      expect(detail.usedInClasses).toHaveLength(1);
    });
  });
});

describe("toLessonPlanUsage()", () => {
  it("maps the usage with current and new workload of each course, in name order", () => {
    const usage = toLessonPlanUsage(PLAN_ID, 90, 120, [
      buildRow({
        courseId: COURSE_B_ID,
        courseName: "Curso B",
        position: 5,
        lessonPlanCount: 6,
        currentWorkloadMinutes: 600,
        newWorkloadMinutes: 630,
      }),
      buildRow(),
    ]);

    expect(usage).toEqual({
      lessonPlanId: PLAN_ID,
      currentDurationMinutes: 90,
      newDurationMinutes: 120,
      courses: [
        {
          courseId: COURSE_A_ID,
          courseName: "Curso A",
          position: 2,
          lessonPlanCount: 4,
          currentWorkloadMinutes: 360,
          newWorkloadMinutes: 390,
        },
        {
          courseId: COURSE_B_ID,
          courseName: "Curso B",
          position: 5,
          lessonPlanCount: 6,
          currentWorkloadMinutes: 600,
          newWorkloadMinutes: 630,
        },
      ],
    });
  });

  it("answers courses [] for a plan in no course", () => {
    expect(toLessonPlanUsage(PLAN_ID, 90, 90, [])).toEqual({
      lessonPlanId: PLAN_ID,
      currentDurationMinutes: 90,
      newDurationMinutes: 90,
      courses: [],
    });
  });

  it("projects only the fields of the DTO from each row", () => {
    // The row also carries category and courseArchivedAt, which the usage does not answer.
    const usage = toLessonPlanUsage(PLAN_ID, 90, 120, [
      buildRow({ courseArchivedAt: ARCHIVED_AT }),
    ]);

    expect(Object.keys(usage.courses[0]).sort()).toEqual([
      "courseId",
      "courseName",
      "currentWorkloadMinutes",
      "lessonPlanCount",
      "newWorkloadMinutes",
      "position",
    ]);
  });

  it("orders by course name in pt-BR, accents included, then by id", () => {
    const usage = toLessonPlanUsage(PLAN_ID, 90, 90, [
      buildRow({ courseId: "id-2", courseName: "Banco de dados" }),
      buildRow({ courseId: "id-1", courseName: "Álgebra" }),
    ]);

    expect(usage.courses.map((course) => course.courseName)).toEqual(["Álgebra", "Banco de dados"]);
  });
});
