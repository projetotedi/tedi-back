import "reflect-metadata";
import { Test } from "@nestjs/testing";
import { EntityManager } from "typeorm";
import { ClassLessonSlot, ClassLessonsRegistry } from "../services/class-lessons.registry";
import { StudentActiveClassRow } from "../services/enrollment-schedule-conflicts";
import { EnrollmentScheduleConflictsService } from "../services/enrollment-schedule-conflicts.service";

const CLASS_ID = "01999a3e-7c1b-7000-8000-0000000000c1";
const INFO_B = "01999a3e-7c1b-7000-8000-0000000000c2";
const INFO_C = "01999a3e-7c1b-7000-8000-0000000000c3";
const ANA = "01999a3e-7c1b-7000-8000-000000000001";
const BRUNO = "01999a3e-7c1b-7000-8000-000000000002";
const EDITION = { id: "01999a3e-7c1b-7000-8000-0000000000e1", name: "2026.1" };
const TODAY = "2026-10-01";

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

function slot(classId: string, startTime: string, endTime: string): ClassLessonSlot {
  return { classId, date: "2026-10-07", startTime, endTime };
}

describe("EnrollmentScheduleConflictsService", () => {
  let service: EnrollmentScheduleConflictsService;

  const query = jest.fn();
  const manager = { query } as unknown as EntityManager;
  const classLessons = { findNonCancelledLessonSlots: jest.fn() };

  beforeEach(async () => {
    jest.resetAllMocks();
    query.mockResolvedValue([]);
    classLessons.findNonCancelledLessonSlots.mockResolvedValue([]);

    const moduleRef = await Test.createTestingModule({
      providers: [
        EnrollmentScheduleConflictsService,
        { provide: ClassLessonsRegistry, useValue: classLessons },
      ],
    }).compile();

    service = moduleRef.get(EnrollmentScheduleConflictsService);
  });

  it("answers [] without a query when there is no student", async () => {
    await expect(service.findConflicts(manager, CLASS_ID, [], TODAY)).resolves.toEqual([]);

    expect(query).not.toHaveBeenCalled();
    expect(classLessons.findNonCancelledLessonSlots).not.toHaveBeenCalled();
  });

  it("answers [] without asking the lessons when no student has another active class", async () => {
    await expect(service.findConflicts(manager, CLASS_ID, [ANA, BRUNO], TODAY)).resolves.toEqual(
      [],
    );

    expect(query).toHaveBeenCalledTimes(1);
    expect(classLessons.findNonCancelledLessonSlots).not.toHaveBeenCalled();
  });

  it("reads the other active classes of the students without a lock and asks the lessons of the class and of those classes from fromDate with the manager", async () => {
    query.mockResolvedValue([
      row(ANA, INFO_B, "INFO-B"),
      row(ANA, INFO_C, "INFO-C"),
      row(BRUNO, INFO_B, "INFO-B"),
    ]);
    classLessons.findNonCancelledLessonSlots.mockResolvedValue([
      slot(CLASS_ID, "15:00", "16:00"),
      slot(INFO_B, "14:00", "15:30"),
      slot(INFO_C, "16:00", "17:00"),
    ]);

    const conflicts = await service.findConflicts(manager, CLASS_ID, [ANA, BRUNO], TODAY);

    const [sql, parameters] = query.mock.calls[0];
    expect(sql).toContain("e.class_id <> $2");
    expect(sql).toContain("e.status = $3");
    expect(sql).toContain("e.deleted_at IS NULL");
    expect(sql).toContain("c.deleted_at IS NULL");
    expect(sql).toContain("c.archived_at IS NULL");
    expect(sql).toContain("c.status = ANY($4::classes_status_enum[])");
    expect(sql).toContain("ORDER BY ed.name DESC, LOWER(c.code), c.id");
    expect(sql).not.toMatch(/FOR (UPDATE|SHARE)/);
    expect(parameters).toEqual([[ANA, BRUNO], CLASS_ID, "active", ["planned", "in_progress"]]);
    expect(classLessons.findNonCancelledLessonSlots).toHaveBeenCalledWith(
      [CLASS_ID, INFO_B, INFO_C],
      TODAY,
      manager,
    );
    // INFO-C only touches the lesson of the class: no conflict.
    expect(conflicts).toEqual([
      {
        studentId: ANA,
        class: { id: INFO_B, code: "INFO-B", name: null, edition: EDITION },
        firstConflictDate: "2026-10-07",
      },
      {
        studentId: BRUNO,
        class: { id: INFO_B, code: "INFO-B", name: null, edition: EDITION },
        firstConflictDate: "2026-10-07",
      },
    ]);
  });
});
