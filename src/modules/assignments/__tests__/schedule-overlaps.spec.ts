import { countOverlappingPairs, LessonTime, lessonsOverlap } from "../services/schedule-overlaps";

function at(startTime: string, endTime: string, date = "2026-12-01"): LessonTime {
  return { date, startTime, endTime };
}

describe("lessonsOverlap", () => {
  it("is true for a partial overlap, a lesson inside the other and the same times, both ways", () => {
    for (const [a, b] of [
      [at("14:00", "15:30"), at("15:00", "16:00")],
      [at("14:00", "17:00"), at("15:00", "16:00")],
      [at("14:00", "15:30"), at("14:00", "15:30")],
    ]) {
      expect(lessonsOverlap(a, b)).toBe(true);
      expect(lessonsOverlap(b, a)).toBe(true);
    }
  });

  it("is false for a lesson that starts when the other ends or ends when it starts: half-open intervals", () => {
    expect(lessonsOverlap(at("14:00", "15:30"), at("15:30", "17:00"))).toBe(false);
    expect(lessonsOverlap(at("15:30", "17:00"), at("14:00", "15:30"))).toBe(false);
  });

  it("is false for the same times on another day", () => {
    expect(lessonsOverlap(at("14:00", "15:30"), at("14:00", "15:30", "2026-12-02"))).toBe(false);
  });

  it("compares the times in the order of the clock, with leading zeros", () => {
    expect(lessonsOverlap(at("09:00", "10:00"), at("09:30", "11:00"))).toBe(true);
    expect(lessonsOverlap(at("08:00", "09:00"), at("10:00", "11:00"))).toBe(false);
  });
});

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
