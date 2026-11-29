import { ClassLessonSlot } from "../services/class-lessons.registry";
import {
  firstOverlapDate,
  LessonTime,
  scheduleConflictsOf,
  slotsOverlap,
  StudentActiveClassRow,
} from "../services/enrollment-schedule-conflicts";

const ANA = "01999a3e-7c1b-7000-8000-000000000001";
const BRUNO = "01999a3e-7c1b-7000-8000-000000000002";
const CARLA = "01999a3e-7c1b-7000-8000-000000000003";
/** The class of the enrollment. */
const INFO_A = "01999a3e-7c1b-7000-8000-0000000000c1";
const INFO_B = "01999a3e-7c1b-7000-8000-0000000000c2";
const INFO_C = "01999a3e-7c1b-7000-8000-0000000000c3";
const EDITION = { id: "01999a3e-7c1b-7000-8000-0000000000e1", name: "2026.1" };

function at(date: string, startTime: string, endTime: string): LessonTime {
  return { date, startTime, endTime };
}

function slot(classId: string, date: string, startTime: string, endTime: string): ClassLessonSlot {
  return { classId, date, startTime, endTime };
}

function row(studentId: string, classId: string, classCode: string): StudentActiveClassRow {
  return {
    studentId,
    classId,
    classCode,
    className: null,
    editionId: EDITION.id,
    editionName: EDITION.name,
  };
}

function refOf(classId: string, code: string) {
  return { id: classId, code, name: null, edition: EDITION };
}

describe("slotsOverlap", () => {
  it("overlaps a lesson that starts before the other ends on the same day", () => {
    expect(
      slotsOverlap(at("2026-04-22", "14:00", "15:30"), at("2026-04-22", "15:00", "16:00")),
    ).toBe(true);
    expect(
      slotsOverlap(at("2026-04-22", "15:00", "16:00"), at("2026-04-22", "14:00", "15:30")),
    ).toBe(true);
  });

  it("does not overlap a lesson that starts when the other ends", () => {
    expect(
      slotsOverlap(at("2026-04-22", "14:00", "15:30"), at("2026-04-22", "15:30", "17:00")),
    ).toBe(false);
  });

  it("does not overlap a lesson that ends when the other starts", () => {
    expect(
      slotsOverlap(at("2026-04-22", "15:30", "17:00"), at("2026-04-22", "14:00", "15:30")),
    ).toBe(false);
  });

  it("overlaps a lesson inside the other", () => {
    expect(
      slotsOverlap(at("2026-04-22", "08:00", "12:00"), at("2026-04-22", "09:00", "10:00")),
    ).toBe(true);
    expect(
      slotsOverlap(at("2026-04-22", "09:00", "10:00"), at("2026-04-22", "08:00", "12:00")),
    ).toBe(true);
  });

  it("overlaps a lesson at the very same time", () => {
    expect(
      slotsOverlap(at("2026-04-22", "14:00", "15:30"), at("2026-04-22", "14:00", "15:30")),
    ).toBe(true);
  });

  it("does not overlap the same time on another day", () => {
    expect(
      slotsOverlap(at("2026-04-22", "14:00", "15:30"), at("2026-04-23", "14:00", "15:30")),
    ).toBe(false);
  });

  it("compares the times in the order of the clock, with the leading zero", () => {
    expect(
      slotsOverlap(at("2026-04-22", "09:00", "10:00"), at("2026-04-22", "09:30", "11:00")),
    ).toBe(true);
    expect(
      slotsOverlap(at("2026-04-22", "08:00", "09:00"), at("2026-04-22", "10:00", "11:00")),
    ).toBe(false);
  });
});

describe("firstOverlapDate", () => {
  it("answers the earliest day among several overlaps, whatever the order of the input", () => {
    const target = [
      at("2026-05-06", "15:00", "16:00"),
      at("2026-04-29", "15:00", "16:00"),
      at("2026-04-22", "15:00", "16:00"),
    ];
    const other = [
      at("2026-04-29", "14:00", "15:30"),
      at("2026-05-06", "14:00", "15:30"),
      at("2026-04-22", "14:00", "15:30"),
    ];

    expect(firstOverlapDate(target, other)).toBe("2026-04-22");
  });

  it("answers null when no pair overlaps", () => {
    const target = [at("2026-04-22", "15:30", "17:00"), at("2026-04-23", "14:00", "15:30")];
    const other = [at("2026-04-22", "14:00", "15:30")];

    expect(firstOverlapDate(target, other)).toBeNull();
    expect(firstOverlapDate([], other)).toBeNull();
    expect(firstOverlapDate(target, [])).toBeNull();
  });
});

describe("scheduleConflictsOf", () => {
  const OVERLAP_A = slot(INFO_A, "2026-04-22", "15:00", "16:00");
  const OVERLAP_B = slot(INFO_B, "2026-04-22", "14:00", "15:30");

  it("answers [] when the class of the enrollment has no lesson", () => {
    expect(scheduleConflictsOf(INFO_A, [ANA], [row(ANA, INFO_B, "INFO-B")], [OVERLAP_B])).toEqual(
      [],
    );
  });

  it("leaves out a class whose lessons do not overlap, or that has no lesson", () => {
    const touching = slot(INFO_B, "2026-04-22", "16:00", "17:00");

    expect(
      scheduleConflictsOf(
        INFO_A,
        [ANA],
        [row(ANA, INFO_B, "INFO-B"), row(ANA, INFO_C, "INFO-C")],
        [OVERLAP_A, touching],
      ),
    ).toEqual([]);
  });

  it("answers one item per student and class, however many lessons overlap, with the first day", () => {
    const conflicts = scheduleConflictsOf(
      INFO_A,
      [ANA],
      [row(ANA, INFO_B, "INFO-B")],
      [
        slot(INFO_A, "2026-04-29", "15:00", "16:00"),
        OVERLAP_A,
        slot(INFO_B, "2026-04-29", "14:00", "15:30"),
        OVERLAP_B,
      ],
    );

    expect(conflicts).toEqual([
      { studentId: ANA, class: refOf(INFO_B, "INFO-B"), firstConflictDate: "2026-04-22" },
    ]);
  });

  it("answers the same class once for each student who has it", () => {
    const conflicts = scheduleConflictsOf(
      INFO_A,
      [ANA, BRUNO],
      [row(ANA, INFO_B, "INFO-B"), row(BRUNO, INFO_B, "INFO-B")],
      [OVERLAP_A, OVERLAP_B],
    );

    expect(conflicts.map((conflict) => [conflict.studentId, conflict.class.id])).toEqual([
      [ANA, INFO_B],
      [BRUNO, INFO_B],
    ]);
  });

  it("answers in the order of the students and then of the rows, and only for the students asked", () => {
    const OVERLAP_C = slot(INFO_C, "2026-04-22", "15:30", "16:30");
    // The rows come by edition, code and id from the caller; CARLA is not enrolled now.
    const rows = [
      row(ANA, INFO_B, "INFO-B"),
      row(BRUNO, INFO_B, "INFO-B"),
      row(CARLA, INFO_B, "INFO-B"),
      row(BRUNO, INFO_C, "INFO-C"),
    ];

    const conflicts = scheduleConflictsOf(INFO_A, [BRUNO, ANA], rows, [
      OVERLAP_C,
      OVERLAP_B,
      OVERLAP_A,
    ]);

    expect(
      conflicts.map((conflict) => [
        conflict.studentId,
        conflict.class.code,
        conflict.firstConflictDate,
      ]),
    ).toEqual([
      [BRUNO, "INFO-B", "2026-04-22"],
      [BRUNO, "INFO-C", "2026-04-22"],
      [ANA, "INFO-B", "2026-04-22"],
    ]);
  });

  it("answers the class with its code, name and edition", () => {
    const named: StudentActiveClassRow = {
      ...row(ANA, INFO_B, "INFO-B"),
      className: "Turma da manhã",
      editionId: "01999a3e-7c1b-7000-8000-0000000000e2",
      editionName: "2025.2",
    };

    expect(scheduleConflictsOf(INFO_A, [ANA], [named], [OVERLAP_A, OVERLAP_B])).toEqual([
      {
        studentId: ANA,
        class: {
          id: INFO_B,
          code: "INFO-B",
          name: "Turma da manhã",
          edition: { id: "01999a3e-7c1b-7000-8000-0000000000e2", name: "2025.2" },
        },
        firstConflictDate: "2026-04-22",
      },
    ]);
  });
});
