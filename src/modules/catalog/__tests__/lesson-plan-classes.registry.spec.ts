import { LessonPlanClassStatus } from "../enums/lesson-plan-class-status.enum";
import {
  LessonPlanClassRef,
  LessonPlanClassesReader,
  LessonPlanClassesRegistry,
} from "../services/lesson-plan-classes.registry";

describe("LessonPlanClassesRegistry", () => {
  const PLAN_ID = "01999a3e-7c1b-7000-8000-00000000000a";
  const OTHER_PLAN_ID = "01999a3e-7c1b-7000-8000-00000000000b";

  const CLASS_REF: LessonPlanClassRef = {
    id: "01999a3e-7c1b-7000-8000-0000000000c1",
    code: "INFO-A",
    name: null,
    courseId: "01999a3e-7c1b-7000-8000-0000000000d1",
    edition: { id: "01999a3e-7c1b-7000-8000-0000000000e1", name: "2026.1" },
    status: LessonPlanClassStatus.PLANNED,
    archivedAt: null,
  };

  function readerOf(
    classes: LessonPlanClassRef[],
    counts: Map<string, number>,
  ): LessonPlanClassesReader {
    return {
      findClassesUsingPlan: jest.fn().mockResolvedValue(classes),
      countClassesByPlan: jest.fn().mockResolvedValue(counts),
    };
  }

  it("answers no classes and an empty map without a reader", async () => {
    const registry = new LessonPlanClassesRegistry();

    await expect(registry.findClassesUsingPlan(PLAN_ID)).resolves.toEqual([]);
    await expect(registry.countClassesByPlan([PLAN_ID, OTHER_PLAN_ID])).resolves.toEqual(new Map());
  });

  it("delegates findClassesUsingPlan and countClassesByPlan to the registered reader", async () => {
    const registry = new LessonPlanClassesRegistry();
    const counts = new Map([[PLAN_ID, 1]]);
    const reader = readerOf([CLASS_REF], counts);
    registry.register(reader);

    await expect(registry.findClassesUsingPlan(PLAN_ID)).resolves.toEqual([CLASS_REF]);
    await expect(registry.countClassesByPlan([PLAN_ID, OTHER_PLAN_ID])).resolves.toBe(counts);
    expect(reader.findClassesUsingPlan).toHaveBeenCalledWith(PLAN_ID);
    expect(reader.countClassesByPlan).toHaveBeenCalledWith([PLAN_ID, OTHER_PLAN_ID]);
  });

  it("throws when a second reader registers", () => {
    const registry = new LessonPlanClassesRegistry();
    registry.register(readerOf([], new Map()));

    expect(() => registry.register(readerOf([], new Map()))).toThrow("already registered");
  });
});
