import { EntityManager } from "typeorm";
import {
  ClassLessonSlot,
  ClassLessonsReader,
  ClassLessonsRegistry,
} from "../services/class-lessons.registry";

describe("ClassLessonsRegistry", () => {
  const CLASS_ID = "01999a3e-7c1b-7000-8000-0000000000c1";
  const OTHER_CLASS_ID = "01999a3e-7c1b-7000-8000-0000000000c2";
  const manager = {} as EntityManager;
  const SLOTS: ClassLessonSlot[] = [
    { classId: CLASS_ID, date: "2026-04-22", startTime: "14:00", endTime: "15:30" },
  ];

  function readerOf(count: number, slots: ClassLessonSlot[] = []): ClassLessonsReader {
    return {
      countNonCancelledOutsidePeriod: jest.fn().mockResolvedValue(count),
      findNonCancelledLessonSlots: jest.fn().mockResolvedValue(slots),
    };
  }

  it("answers 0 without a reader", async () => {
    const registry = new ClassLessonsRegistry();

    await expect(
      registry.countNonCancelledOutsidePeriod(CLASS_ID, "2026-03-10", "2026-06-20", manager),
    ).resolves.toBe(0);
  });

  it("delegates countNonCancelledOutsidePeriod to the registered reader", async () => {
    const registry = new ClassLessonsRegistry();
    const reader = readerOf(2);
    registry.register(reader);

    await expect(
      registry.countNonCancelledOutsidePeriod(CLASS_ID, "2026-03-10", "2026-06-20", manager),
    ).resolves.toBe(2);
    expect(reader.countNonCancelledOutsidePeriod).toHaveBeenCalledWith(
      CLASS_ID,
      "2026-03-10",
      "2026-06-20",
      manager,
    );
  });

  it("answers [] for the lesson slots without a reader", async () => {
    const registry = new ClassLessonsRegistry();

    await expect(
      registry.findNonCancelledLessonSlots([CLASS_ID, OTHER_CLASS_ID], "2026-04-15", manager),
    ).resolves.toEqual([]);
  });

  it("delegates findNonCancelledLessonSlots to the registered reader", async () => {
    const registry = new ClassLessonsRegistry();
    const reader = readerOf(0, SLOTS);
    registry.register(reader);

    await expect(
      registry.findNonCancelledLessonSlots([CLASS_ID, OTHER_CLASS_ID], "2026-04-15", manager),
    ).resolves.toBe(SLOTS);
    expect(reader.findNonCancelledLessonSlots).toHaveBeenCalledWith(
      [CLASS_ID, OTHER_CLASS_ID],
      "2026-04-15",
      manager,
    );
  });

  it("throws when a second reader registers", () => {
    const registry = new ClassLessonsRegistry();
    registry.register(readerOf(0));

    expect(() => registry.register(readerOf(0))).toThrow("already registered");
  });
});
