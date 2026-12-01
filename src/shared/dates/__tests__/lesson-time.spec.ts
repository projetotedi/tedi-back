import { LessonTime, lessonTimesOverlap } from "../lesson-time";

function at(date: string, startTime: string, endTime: string): LessonTime {
  return { date, startTime, endTime };
}

describe("lessonTimesOverlap", () => {
  it("overlaps a lesson that starts before the other ends on the same day", () => {
    expect(
      lessonTimesOverlap(at("2026-04-22", "14:00", "15:30"), at("2026-04-22", "15:00", "16:00")),
    ).toBe(true);
    expect(
      lessonTimesOverlap(at("2026-04-22", "15:00", "16:00"), at("2026-04-22", "14:00", "15:30")),
    ).toBe(true);
  });

  it("does not overlap a lesson that starts when the other ends", () => {
    expect(
      lessonTimesOverlap(at("2026-04-22", "14:00", "15:30"), at("2026-04-22", "15:30", "17:00")),
    ).toBe(false);
  });

  it("does not overlap a lesson that ends when the other starts", () => {
    expect(
      lessonTimesOverlap(at("2026-04-22", "15:30", "17:00"), at("2026-04-22", "14:00", "15:30")),
    ).toBe(false);
  });

  it("overlaps a lesson inside the other", () => {
    expect(
      lessonTimesOverlap(at("2026-04-22", "08:00", "12:00"), at("2026-04-22", "09:00", "10:00")),
    ).toBe(true);
    expect(
      lessonTimesOverlap(at("2026-04-22", "09:00", "10:00"), at("2026-04-22", "08:00", "12:00")),
    ).toBe(true);
  });

  it("overlaps a lesson at the very same time", () => {
    const lesson = at("2026-04-22", "14:00", "15:30");
    expect(lessonTimesOverlap(lesson, at("2026-04-22", "14:00", "15:30"))).toBe(true);
    expect(lessonTimesOverlap(at("2026-04-22", "14:00", "15:30"), lesson)).toBe(true);
  });

  it("does not overlap the same time on another day", () => {
    expect(
      lessonTimesOverlap(at("2026-04-22", "14:00", "15:30"), at("2026-04-23", "14:00", "15:30")),
    ).toBe(false);
  });

  it("compares the times in the order of the clock, with the leading zero", () => {
    expect(
      lessonTimesOverlap(at("2026-04-22", "09:00", "10:00"), at("2026-04-22", "09:30", "11:00")),
    ).toBe(true);
    expect(
      lessonTimesOverlap(at("2026-04-22", "08:00", "09:00"), at("2026-04-22", "10:00", "11:00")),
    ).toBe(false);
  });
});
