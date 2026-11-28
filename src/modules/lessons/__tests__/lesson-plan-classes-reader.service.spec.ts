import "reflect-metadata";
import { Test } from "@nestjs/testing";
import { DataSource } from "typeorm";
import {
  LessonPlanClassStatus,
  LessonPlanClassesRegistry,
} from "@modules/catalog/services/lesson-plan-classes.registry";
import {
  ClassesService,
  ClassRef,
  ClassStatus,
  ClassSummary,
} from "@modules/classes/services/classes.service";
import { Lesson } from "../entities/lesson.entity";
import { LessonStatus } from "../enums/lesson-status.enum";
import {
  LessonPlanClassesReaderService,
  toLessonPlanClassStatus,
} from "../services/lesson-plan-classes-reader.service";

const PLAN_ID = "01999a3e-7c1b-7000-8000-00000000000a";
const OTHER_PLAN_ID = "01999a3e-7c1b-7000-8000-00000000000b";
const CLASS_A_ID = "01999a3e-7c1b-7000-8000-0000000000c1";
const CLASS_B_ID = "01999a3e-7c1b-7000-8000-0000000000c2";
const COURSE_ID = "01999a3e-7c1b-7000-8000-0000000000d1";
const EDITION_ID = "01999a3e-7c1b-7000-8000-0000000000e1";
const ARCHIVED_AT = new Date("2026-07-01T12:00:00.000Z");

function summaryOf(overrides: Partial<ClassSummary> = {}): ClassSummary {
  return {
    id: CLASS_A_ID,
    code: "INFO-A",
    name: null,
    courseId: COURSE_ID,
    edition: { id: EDITION_ID, name: "2026.1" },
    startDate: "2026-03-03",
    endDate: "2026-06-27",
    status: ClassStatus.PLANNED,
    archivedAt: null,
    ...overrides,
  };
}

function classRefOf(id: string): ClassRef {
  return {
    id,
    code: "INFO",
    name: null,
    courseId: COURSE_ID,
    status: ClassStatus.PLANNED,
    archivedAt: null,
    creationRank: 1,
  };
}

describe("LessonPlanClassesReaderService", () => {
  let reader: LessonPlanClassesReaderService;

  const builder = {
    select: jest.fn(),
    addSelect: jest.fn(),
    distinct: jest.fn(),
    where: jest.fn(),
    andWhere: jest.fn(),
    groupBy: jest.fn(),
    getRawMany: jest.fn(),
  };
  const repository = { createQueryBuilder: jest.fn() };
  const dataSource = { getRepository: jest.fn() };
  const registry = { register: jest.fn() };
  const classes = { getClassSummary: jest.fn(), listClassRefs: jest.fn() };

  beforeEach(async () => {
    jest.resetAllMocks();
    builder.select.mockReturnValue(builder);
    builder.addSelect.mockReturnValue(builder);
    builder.distinct.mockReturnValue(builder);
    builder.where.mockReturnValue(builder);
    builder.andWhere.mockReturnValue(builder);
    builder.groupBy.mockReturnValue(builder);
    builder.getRawMany.mockResolvedValue([]);
    repository.createQueryBuilder.mockReturnValue(builder);
    dataSource.getRepository.mockReturnValue(repository);
    classes.getClassSummary.mockResolvedValue(null);
    classes.listClassRefs.mockResolvedValue([]);

    const moduleRef = await Test.createTestingModule({
      providers: [
        LessonPlanClassesReaderService,
        { provide: DataSource, useValue: dataSource },
        { provide: LessonPlanClassesRegistry, useValue: registry },
        { provide: ClassesService, useValue: classes },
      ],
    }).compile();

    reader = moduleRef.get(LessonPlanClassesReaderService);
  });

  it("registers itself in the LessonPlanClassesRegistry when the module starts", () => {
    reader.onModuleInit();

    expect(registry.register).toHaveBeenCalledWith(reader);
  });

  describe("findClassesUsingPlan()", () => {
    it("answers no classes without querying for a malformed lessonPlanId", async () => {
      await expect(reader.findClassesUsingPlan("not-a-uuid")).resolves.toEqual([]);

      expect(dataSource.getRepository).not.toHaveBeenCalled();
      expect(classes.getClassSummary).not.toHaveBeenCalled();
    });

    it("asks for the distinct classes of the lessons of the plan that are not cancelled", async () => {
      await reader.findClassesUsingPlan(PLAN_ID);

      expect(dataSource.getRepository).toHaveBeenCalledWith(Lesson);
      expect(repository.createQueryBuilder).toHaveBeenCalledWith("lesson");
      expect(builder.select).toHaveBeenCalledWith("lesson.classId", "classId");
      expect(builder.distinct).toHaveBeenCalledWith(true);
      expect(builder.where).toHaveBeenCalledWith("lesson.lessonPlanId = :lessonPlanId", {
        lessonPlanId: PLAN_ID,
      });
      expect(builder.andWhere).toHaveBeenCalledWith("lesson.status <> :cancelled", {
        cancelled: LessonStatus.CANCELLED,
      });
      expect(builder.andWhere).toHaveBeenCalledTimes(1);
    });

    it("answers no classes, and reads none, when no lesson used the plan", async () => {
      await expect(reader.findClassesUsingPlan(PLAN_ID)).resolves.toEqual([]);

      expect(classes.getClassSummary).not.toHaveBeenCalled();
    });

    it("maps the summary of each class: code, name, course, edition, status and archivedAt", async () => {
      builder.getRawMany.mockResolvedValue([{ classId: CLASS_A_ID }, { classId: CLASS_B_ID }]);
      classes.getClassSummary.mockImplementation(async (id: string) =>
        id === CLASS_A_ID
          ? summaryOf()
          : summaryOf({
              id: CLASS_B_ID,
              code: "INFO-B",
              name: "Turma da noite",
              status: ClassStatus.COMPLETED,
              archivedAt: ARCHIVED_AT,
            }),
      );

      const found = await reader.findClassesUsingPlan(PLAN_ID);

      expect(found).toEqual([
        {
          id: CLASS_A_ID,
          code: "INFO-A",
          name: null,
          courseId: COURSE_ID,
          edition: { id: EDITION_ID, name: "2026.1" },
          status: LessonPlanClassStatus.PLANNED,
          archivedAt: null,
        },
        {
          id: CLASS_B_ID,
          code: "INFO-B",
          name: "Turma da noite",
          courseId: COURSE_ID,
          edition: { id: EDITION_ID, name: "2026.1" },
          status: LessonPlanClassStatus.COMPLETED,
          archivedAt: ARCHIVED_AT,
        },
      ]);
      expect(Object.keys(found[0]).sort()).toEqual([
        "archivedAt",
        "code",
        "courseId",
        "edition",
        "id",
        "name",
        "status",
      ]);
    });

    it("reads each class with a plain getClassSummary: no transaction and no lock", async () => {
      builder.getRawMany.mockResolvedValue([{ classId: CLASS_A_ID }, { classId: CLASS_B_ID }]);

      await reader.findClassesUsingPlan(PLAN_ID);

      expect(classes.getClassSummary).toHaveBeenCalledTimes(2);
      expect(classes.getClassSummary).toHaveBeenCalledWith(CLASS_A_ID);
      expect(classes.getClassSummary).toHaveBeenCalledWith(CLASS_B_ID);
    });

    it("leaves out a class that getClassSummary no longer finds", async () => {
      builder.getRawMany.mockResolvedValue([{ classId: CLASS_A_ID }, { classId: CLASS_B_ID }]);
      classes.getClassSummary.mockImplementation(async (id: string) =>
        id === CLASS_A_ID ? summaryOf() : null,
      );

      const found = await reader.findClassesUsingPlan(PLAN_ID);

      expect(found.map((schoolClass) => schoolClass.id)).toEqual([CLASS_A_ID]);
    });
  });

  describe("countClassesByPlan()", () => {
    it("answers an empty map without any query when there is no plan to count", async () => {
      await expect(reader.countClassesByPlan([])).resolves.toEqual(new Map());
      await expect(reader.countClassesByPlan(["not-a-uuid"])).resolves.toEqual(new Map());

      expect(classes.listClassRefs).not.toHaveBeenCalled();
      expect(dataSource.getRepository).not.toHaveBeenCalled();
    });

    it("answers an empty map without the aggregated query when there is no live class", async () => {
      classes.listClassRefs.mockResolvedValue([]);

      await expect(reader.countClassesByPlan([PLAN_ID])).resolves.toEqual(new Map());

      expect(classes.listClassRefs).toHaveBeenCalledWith({ includeArchived: true });
      expect(dataSource.getRepository).not.toHaveBeenCalled();
    });

    it("counts the distinct classes of each plan inside the live classes, archived ones included", async () => {
      classes.listClassRefs.mockResolvedValue([classRefOf(CLASS_A_ID), classRefOf(CLASS_B_ID)]);
      builder.getRawMany.mockResolvedValue([{ lessonPlanId: PLAN_ID, classCount: 2 }]);

      await expect(reader.countClassesByPlan([PLAN_ID, OTHER_PLAN_ID])).resolves.toEqual(
        new Map([[PLAN_ID, 2]]),
      );

      expect(classes.listClassRefs).toHaveBeenCalledTimes(1);
      expect(classes.listClassRefs).toHaveBeenCalledWith({ includeArchived: true });
      expect(dataSource.getRepository).toHaveBeenCalledWith(Lesson);
      expect(repository.createQueryBuilder).toHaveBeenCalledWith("lesson");
      expect(builder.select).toHaveBeenCalledWith("lesson.lessonPlanId", "lessonPlanId");
      expect(builder.addSelect).toHaveBeenCalledWith(
        "COUNT(DISTINCT lesson.classId)::int",
        "classCount",
      );
      expect(builder.where).toHaveBeenCalledWith("lesson.lessonPlanId IN (:...ids)", {
        ids: [PLAN_ID, OTHER_PLAN_ID],
      });
      expect(builder.andWhere).toHaveBeenCalledWith("lesson.status <> :cancelled", {
        cancelled: LessonStatus.CANCELLED,
      });
      expect(builder.andWhere).toHaveBeenCalledWith("lesson.classId IN (:...liveClassIds)", {
        liveClassIds: [CLASS_A_ID, CLASS_B_ID],
      });
      expect(builder.groupBy).toHaveBeenCalledWith("lesson.lessonPlanId");
    });

    it("reads a count that came as a string as a number", async () => {
      classes.listClassRefs.mockResolvedValue([classRefOf(CLASS_A_ID)]);
      builder.getRawMany.mockResolvedValue([{ lessonPlanId: PLAN_ID, classCount: "3" }]);

      const counts = await reader.countClassesByPlan([PLAN_ID]);

      expect(counts.get(PLAN_ID)).toBe(3);
    });

    it("leaves a plan that no class used out of the map", async () => {
      classes.listClassRefs.mockResolvedValue([classRefOf(CLASS_A_ID)]);
      builder.getRawMany.mockResolvedValue([{ lessonPlanId: PLAN_ID, classCount: 1 }]);

      const counts = await reader.countClassesByPlan([PLAN_ID, OTHER_PLAN_ID]);

      expect(counts.has(OTHER_PLAN_ID)).toBe(false);
      expect(counts.get(OTHER_PLAN_ID) ?? 0).toBe(0);
    });

    it("sends each plan once and drops the ids that are not UUIDs", async () => {
      classes.listClassRefs.mockResolvedValue([classRefOf(CLASS_A_ID)]);

      await reader.countClassesByPlan([PLAN_ID, "not-a-uuid", PLAN_ID, OTHER_PLAN_ID]);

      expect(builder.where).toHaveBeenCalledWith("lesson.lessonPlanId IN (:...ids)", {
        ids: [PLAN_ID, OTHER_PLAN_ID],
      });
    });

    it("asks for the live classes and for the counts once per page, whatever the number of plans", async () => {
      classes.listClassRefs.mockResolvedValue([classRefOf(CLASS_A_ID)]);
      const planIds = Array.from(
        { length: 20 },
        (_, index) => `01999a3e-7c1b-7000-8000-${String(index).padStart(12, "0")}`,
      );

      await reader.countClassesByPlan(planIds);

      expect(classes.listClassRefs).toHaveBeenCalledTimes(1);
      expect(builder.getRawMany).toHaveBeenCalledTimes(1);
    });
  });
});

describe("toLessonPlanClassStatus()", () => {
  it.each([
    [ClassStatus.PLANNED, LessonPlanClassStatus.PLANNED],
    [ClassStatus.IN_PROGRESS, LessonPlanClassStatus.IN_PROGRESS],
    [ClassStatus.COMPLETED, LessonPlanClassStatus.COMPLETED],
    [ClassStatus.CANCELLED, LessonPlanClassStatus.CANCELLED],
  ])("maps the class status %s to %s", (status, expected) => {
    expect(toLessonPlanClassStatus(status)).toBe(expected);
  });

  it("keeps the same value as the class status, one for one", () => {
    expect(Object.values(ClassStatus).map(toLessonPlanClassStatus)).toEqual(
      Object.values(ClassStatus),
    );
    expect(Object.values(LessonPlanClassStatus)).toEqual(Object.values(ClassStatus));
  });
});
