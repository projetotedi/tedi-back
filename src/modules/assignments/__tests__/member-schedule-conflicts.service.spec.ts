import "reflect-metadata";
import { Test } from "@nestjs/testing";
import { DataSource } from "typeorm";
import {
  LessonsService,
  LessonStatus,
  LessonSummary,
} from "@modules/lessons/services/lessons.service";
import { Clock } from "@shared/dates/clock";
import { LessonAssignment } from "../entities/lesson-assignment.entity";
import { AssignmentStatus } from "../enums/assignment-status.enum";
import { MemberScheduleConflictsService } from "../services/member-schedule-conflicts.service";

/** 23:00 of 2026-03-09 in America/Sao_Paulo, when the UTC date is already 2026-03-10. */
const NOW = new Date("2026-03-10T02:00:00.000Z");
const PERSON_ID = "01999a3e-0000-7000-8000-0000000000aa";

function lessonOf(id: string, values: Partial<LessonSummary>): LessonSummary {
  return {
    id: `01999a3e-7c1b-7000-8000-0000000000${id}`,
    classId: "01999a3e-7c1b-7000-8000-0000000000c1",
    title: `Aula ${id}`,
    date: "2026-03-09",
    startTime: "14:00",
    endTime: "15:30",
    status: LessonStatus.PLANNED,
    expectedMonitors: null,
    ...values,
  };
}

function assignmentsOf(lessons: readonly LessonSummary[]): LessonAssignment[] {
  return lessons.map((lesson, index) =>
    Object.assign(new LessonAssignment(), {
      id: `01999a3e-7c1b-7000-8000-0000000000a${index}`,
      lessonId: lesson.id,
    }),
  );
}

describe("MemberScheduleConflictsService", () => {
  let service: MemberScheduleConflictsService;
  const manager = { find: jest.fn() };
  const dataSource = { manager };
  const lessons = { findLessonSummaries: jest.fn() };
  const clock = { now: jest.fn() };

  /** The confirmed assignments of the person are in these lessons, which the lessons answer. */
  function confirmedIn(found: readonly LessonSummary[]): void {
    manager.find.mockResolvedValue(assignmentsOf(found));
    lessons.findLessonSummaries.mockResolvedValue([...found]);
  }

  beforeEach(async () => {
    jest.resetAllMocks();
    clock.now.mockReturnValue(NOW);
    manager.find.mockResolvedValue([]);
    lessons.findLessonSummaries.mockResolvedValue([]);

    const moduleRef = await Test.createTestingModule({
      providers: [
        MemberScheduleConflictsService,
        { provide: DataSource, useValue: dataSource },
        { provide: LessonsService, useValue: lessons },
        { provide: Clock, useValue: clock },
      ],
    }).compile();
    service = moduleRef.get(MemberScheduleConflictsService);
  });

  it("answers 0 for an id that is not a UUID, without a query", async () => {
    await expect(service.countScheduleConflicts("not-a-uuid")).resolves.toBe(0);

    expect(manager.find).not.toHaveBeenCalled();
    expect(lessons.findLessonSummaries).not.toHaveBeenCalled();
  });

  it("reads the confirmed assignments of the person, only their id and lesson", async () => {
    await service.countScheduleConflicts(PERSON_ID);

    expect(manager.find).toHaveBeenCalledTimes(1);
    expect(manager.find).toHaveBeenCalledWith(LessonAssignment, {
      select: { id: true, lessonId: true },
      where: { personId: PERSON_ID, status: AssignmentStatus.CONFIRMED },
    });
  });

  it("answers 0 without reading lessons for a person with no confirmed assignment", async () => {
    await expect(service.countScheduleConflicts(PERSON_ID)).resolves.toBe(0);

    expect(lessons.findLessonSummaries).not.toHaveBeenCalled();
  });

  it("reads the lessons of the assignments in ONE call to findLessonSummaries", async () => {
    const found = [lessonOf("f1", {}), lessonOf("f2", {}), lessonOf("f3", { date: "2026-03-10" })];
    confirmedIn(found);

    await service.countScheduleConflicts(PERSON_ID);

    expect(lessons.findLessonSummaries).toHaveBeenCalledTimes(1);
    expect(lessons.findLessonSummaries).toHaveBeenCalledWith(found.map((lesson) => lesson.id));
  });

  it("counts the overlapping pairs of the lessons from today on in America/Sao_Paulo: a lesson of 2026-03-09 counts at 23:00 there, though UTC is already the 10th", async () => {
    confirmedIn([
      lessonOf("f1", { startTime: "14:00", endTime: "15:30" }),
      lessonOf("f2", { startTime: "15:00", endTime: "16:00" }),
    ]);

    await expect(service.countScheduleConflicts(PERSON_ID)).resolves.toBe(1);

    clock.now.mockReturnValue(new Date("2026-03-10T03:00:00.000Z"));
    await expect(service.countScheduleConflicts(PERSON_ID)).resolves.toBe(0);
  });

  it("leaves out a cancelled lesson and a past one, and keeps the one of today and a future one", async () => {
    confirmedIn([
      lessonOf("f1", {}),
      lessonOf("f2", { status: LessonStatus.CANCELLED }),
      lessonOf("f3", { date: "2026-03-08" }),
      lessonOf("f4", { date: "2026-03-08", startTime: "15:00", endTime: "16:00" }),
      lessonOf("f5", { date: "2026-03-20" }),
      lessonOf("f6", { date: "2026-03-20", startTime: "15:00", endTime: "16:00" }),
    ]);

    // Only f5 × f6: f1 has no partner (f2 is cancelled), and f3 × f4 are in the past.
    await expect(service.countScheduleConflicts(PERSON_ID)).resolves.toBe(1);

    confirmedIn([lessonOf("f1", {}), lessonOf("f2", { status: LessonStatus.DONE })]);
    await expect(service.countScheduleConflicts(PERSON_ID)).resolves.toBe(1);
  });
});
