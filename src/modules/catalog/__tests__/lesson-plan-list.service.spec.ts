import { DataSource } from "typeorm";
import { LessonPlanListStatus } from "../enums/lesson-plan-list.enums";
import { LessonPlanClassesRegistry } from "../services/lesson-plan-classes.registry";
import { LessonPlanListRow } from "../services/lesson-plan-list.mapper";
import { LessonPlanListService } from "../services/lesson-plan-list.service";

const UPDATED_AT = new Date("2026-10-01T12:00:00.000Z");

function row(id: string, title: string, courseCount: number): LessonPlanListRow {
  return {
    id,
    title,
    expectedDurationMinutes: 90,
    materialUrl: null,
    courseCount,
    archivedAt: null,
    updatedAt: UPDATED_AT,
  };
}

/** A query builder whose every chained call returns itself; only the terminal calls answer. */
function chainableBuilder(rows: LessonPlanListRow[], total: number) {
  const builder: Record<string, jest.Mock> = {};
  const chain = jest.fn(() => builder);
  for (const method of [
    "leftJoin",
    "select",
    "addSelect",
    "andWhere",
    "orderBy",
    "addOrderBy",
    "offset",
    "limit",
    "clone",
  ]) {
    builder[method] = chain;
  }
  builder.getParameters = jest.fn(() => ({}));
  builder.getRawMany = jest.fn(async () => rows);
  builder.getCount = jest.fn(async () => total);
  return builder;
}

describe("LessonPlanListService", () => {
  const PAGE = [
    row("plan-1", "Teclado", 2),
    row("plan-2", "Mouse", 1),
    row("plan-3", "Janelas", 0),
  ];

  function setup(
    rows: LessonPlanListRow[],
    total: number,
    classCounts = new Map<string, number>(),
  ) {
    const builder = chainableBuilder(rows, total);
    const dataSource = {
      getRepository: jest.fn(() => ({ createQueryBuilder: jest.fn(() => builder) })),
      query: jest.fn(async (_sql: string, _parameters: unknown[]) => [
        { lessonPlanId: "plan-1", text: "Teclado e mouse" },
      ]),
    };
    const lessonPlanClasses = {
      countClassesByPlan: jest.fn(async (_lessonPlanIds: readonly string[]) => classCounts),
    };
    const service = new LessonPlanListService(
      dataSource as unknown as DataSource,
      lessonPlanClasses as unknown as LessonPlanClassesRegistry,
    );
    return { service, builder, dataSource, lessonPlanClasses };
  }

  describe("classCount (GUS-175)", () => {
    it("asks the port for the classes of the whole page at once, with the ids of its plans", async () => {
      const { service, lessonPlanClasses } = setup(PAGE, 3);

      await service.list({});

      expect(lessonPlanClasses.countClassesByPlan).toHaveBeenCalledTimes(1);
      expect(lessonPlanClasses.countClassesByPlan).toHaveBeenCalledWith([
        "plan-1",
        "plan-2",
        "plan-3",
      ]);
    });

    it("answers the classCount of each item from the map the port gave", async () => {
      const { service } = setup(
        PAGE,
        3,
        new Map([
          ["plan-1", 2],
          ["plan-2", 1],
        ]),
      );

      const result = await service.list({});

      expect(result.data.map((item) => [item.id, item.classCount])).toEqual([
        ["plan-1", 2],
        ["plan-2", 1],
        ["plan-3", 0],
      ]);
    });

    it("answers classCount 0 for a plan that is not in the map", async () => {
      const { service } = setup(PAGE, 3, new Map([["plan-1", 2]]));

      const result = await service.list({});

      expect(result.data[1].classCount).toBe(0);
      expect(result.data[2].classCount).toBe(0);
    });

    it("answers classCount 0 for every plan when no reader is plugged in the port", async () => {
      const { dataSource } = setup(PAGE, 3);
      const service = new LessonPlanListService(
        dataSource as unknown as DataSource,
        new LessonPlanClassesRegistry(),
      );

      const result = await service.list({});

      expect(result.data.map((item) => item.classCount)).toEqual([0, 0, 0]);
    });

    it("keeps courseCount and status about the courses: a plan in no course with classes is unused", async () => {
      const { service } = setup(PAGE, 3, new Map([["plan-3", 3]]));

      const result = await service.list({});

      expect(result.data[2]).toMatchObject({
        id: "plan-3",
        courseCount: 0,
        classCount: 3,
        status: LessonPlanListStatus.UNUSED,
      });
      expect(result.data[0]).toMatchObject({
        courseCount: 2,
        classCount: 0,
        status: LessonPlanListStatus.IN_USE,
      });
    });

    it("reads the contents and the classes of a page with one call each, never one per plan", async () => {
      const { service, dataSource, lessonPlanClasses } = setup(PAGE, 3);

      const result = await service.list({});

      expect(dataSource.query).toHaveBeenCalledTimes(1);
      expect(dataSource.query.mock.calls[0][1]).toEqual([["plan-1", "plan-2", "plan-3"]]);
      expect(lessonPlanClasses.countClassesByPlan).toHaveBeenCalledTimes(1);
      expect(result.data.map((item) => item.contents)).toEqual([["Teclado e mouse"], [], []]);
    });

    it("answers an empty page without reading contents, and leaves the port to answer for no plan", async () => {
      const { service, dataSource, lessonPlanClasses } = setup([], 3);

      const result = await service.list({ page: 9 });

      expect(result).toEqual({ data: [], total: 3, page: 9, limit: 20 });
      expect(dataSource.query).not.toHaveBeenCalled();
      expect(lessonPlanClasses.countClassesByPlan).toHaveBeenCalledWith([]);
    });
  });
});
