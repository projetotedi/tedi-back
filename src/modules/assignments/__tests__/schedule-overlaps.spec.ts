import { LessonTime } from "@shared/dates/lesson-time";
import { countOverlappingPairs } from "../services/schedule-overlaps";

function at(startTime: string, endTime: string, date = "2026-12-01"): LessonTime {
  return { date, startTime, endTime };
}

describe("countOverlappingPairs", () => {
  it("answers 0 for no lesson and for one lesson", () => {
    expect(countOverlappingPairs([])).toBe(0);
    expect(countOverlappingPairs([at("14:00", "15:30")])).toBe(0);
  });

  it("counts each overlapping pair once: three lessons over one another are 3", () => {
    expect(
      countOverlappingPairs([at("14:00", "16:00"), at("14:30", "15:30"), at("15:00", "17:00")]),
    ).toBe(3);
  });

  it("counts a chain A over B and B over C as 2: A and C do not overlap", () => {
    expect(
      countOverlappingPairs([at("14:00", "15:00"), at("14:30", "16:00"), at("15:30", "17:00")]),
    ).toBe(2);
  });

  it("counts only within a day, and leaves out lessons that only touch", () => {
    expect(
      countOverlappingPairs([
        at("14:00", "15:30"),
        at("15:00", "16:00"),
        at("14:00", "15:30", "2026-12-02"),
        at("15:30", "17:00", "2026-12-02"),
        at("15:00", "16:00", "2026-12-03"),
      ]),
    ).toBe(1);
  });
});
