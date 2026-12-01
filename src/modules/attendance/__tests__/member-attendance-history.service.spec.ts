import { HttpException } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { DataSource, In } from "typeorm";
import { MemberScheduleConflictsService } from "@modules/assignments/services/member-schedule-conflicts.service";
import {
  LessonsService,
  LessonStatus,
  LessonSummary,
} from "@modules/lessons/services/lessons.service";
import { MembersService } from "@modules/people/services/members.service";
import { PeopleService } from "@modules/people/services/people.service";
import { AuthUser } from "@shared/decorators/auth-user.type";
import { Role } from "@shared/enums/role.enum";
import { PermissionPolicy } from "@shared/permissions/permission.policy";
import { MemberAttendanceCorrection } from "../entities/member-attendance-correction.entity";
import { MemberAttendance } from "../entities/member-attendance.entity";
import { AbsenceJustificationReason } from "../enums/absence-justification-reason.enum";
import { MemberAttendanceStatus } from "../enums/member-attendance-status.enum";
import { MemberAttendanceHistoryService } from "../services/member-attendance-history.service";

const TECH = "01999a3e-1111-7000-8000-000000000001";
const COMMS = "01999a3e-1111-7000-8000-000000000002";
const MEMBER_ID = "01999a3e-0000-7000-8000-0000000000aa";

const COORDINATOR: AuthUser = {
  id: "01999a3e-0000-7000-8000-0000000000ee",
  role: Role.COORDINATOR,
  accessEnabled: true,
  departmentIds: [],
};
const DIRECTOR_OF_COMMS: AuthUser = {
  id: "01999a3e-0000-7000-8000-0000000000cc",
  role: Role.DIRECTOR,
  accessEnabled: true,
  departmentIds: [COMMS],
};
const DIRECTOR_OF_TECH: AuthUser = {
  id: "01999a3e-0000-7000-8000-0000000000dd",
  role: Role.DIRECTOR,
  accessEnabled: true,
  departmentIds: [TECH],
};

const D1 = "01999a3e-7c1b-7000-8000-0000000000d1";
const D2 = "01999a3e-7c1b-7000-8000-0000000000d2";
const D3 = "01999a3e-7c1b-7000-8000-0000000000d3";
const D4 = "01999a3e-7c1b-7000-8000-0000000000d4";

function lessonOf(id: string, values: Partial<LessonSummary>): LessonSummary {
  return {
    id,
    classId: "01999a3e-7c1b-7000-8000-0000000000c1",
    title: `Aula ${id.slice(-2)}`,
    date: "2026-03-10",
    startTime: "14:00",
    endTime: "15:30",
    status: LessonStatus.DONE,
    expectedMonitors: null,
    ...values,
  };
}

const MARCH_10_MORNING = lessonOf("01999a3e-7c1b-7000-8000-0000000000f1", {
  startTime: "09:00",
});
const MARCH_10_AFTERNOON = lessonOf("01999a3e-7c1b-7000-8000-0000000000f2", {});
const MARCH_17 = lessonOf("01999a3e-7c1b-7000-8000-0000000000f3", { date: "2026-03-17" });
const CANCELLED = lessonOf("01999a3e-7c1b-7000-8000-0000000000f4", {
  date: "2026-03-24",
  status: LessonStatus.CANCELLED,
});

function rowOf(
  id: string,
  lesson: LessonSummary,
  status: MemberAttendanceStatus,
  values: Partial<MemberAttendance> = {},
) {
  return Object.assign(new MemberAttendance(), {
    id,
    lessonId: lesson.id,
    personId: MEMBER_ID,
    status,
    confirmedAt: new Date(`${lesson.date}T18:30:00.000Z`),
    justificationReason: null,
    justificationNote: null,
    justifiedById: null,
    justifiedAt: null,
    ...values,
  });
}

const JUSTIFIED_AT = new Date("2026-03-18T13:00:00.000Z");

/** The justification of an absence by `justifiedById` (GUS-200). */
function justifiedBy(justifiedById: string): Partial<MemberAttendance> {
  return {
    justificationReason: AbsenceJustificationReason.HEALTH,
    justificationNote: "Consulta médica marcada.",
    justifiedById,
    justifiedAt: JUSTIFIED_AT,
  };
}

/** A correction of the attendance `rowId`, by the coordinator unless `values` says otherwise. */
function correctionOf(
  id: string,
  rowId: string,
  values: Partial<MemberAttendanceCorrection> = {},
): MemberAttendanceCorrection {
  return Object.assign(new MemberAttendanceCorrection(), {
    id,
    memberAttendanceId: rowId,
    fromStatus: MemberAttendanceStatus.PRESENT,
    toStatus: MemberAttendanceStatus.ABSENT,
    reason: "Marcado por engano: o monitor não veio.",
    correctedById: COORDINATOR.id,
    createdAt: new Date("2026-03-18T12:00:00.000Z"),
    ...values,
  });
}

async function httpFailure(promise: Promise<unknown>): Promise<HttpException> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) return error;
    throw error;
  }
  throw new Error("Expected the promise to reject with an HttpException");
}

describe("MemberAttendanceHistoryService", () => {
  let service: MemberAttendanceHistoryService;
  const repository = { find: jest.fn() };
  const correctionRepository = { find: jest.fn() };
  const dataSource = { getRepository: jest.fn() };
  const members = { getMemberSummary: jest.fn() };
  const lessons = { findLessonSummaries: jest.fn() };
  const people = { findRefsByIds: jest.fn() };
  const conflicts = { countScheduleConflicts: jest.fn() };

  beforeEach(async () => {
    jest.resetAllMocks();
    dataSource.getRepository.mockImplementation((target: unknown) =>
      target === MemberAttendanceCorrection ? correctionRepository : repository,
    );
    correctionRepository.find.mockResolvedValue([]);
    conflicts.countScheduleConflicts.mockResolvedValue(0);
    people.findRefsByIds.mockImplementation(async (ids: string[]) =>
      [...new Set(ids)].map((id) => ({ id, name: `Person ${id.slice(-2)}` })),
    );
    members.getMemberSummary.mockResolvedValue({
      id: MEMBER_ID,
      name: "Ana",
      active: true,
      departmentIds: [TECH],
    });
    repository.find.mockResolvedValue([
      rowOf(
        "01999a3e-7c1b-7000-8000-0000000000d1",
        MARCH_10_MORNING,
        MemberAttendanceStatus.PRESENT,
      ),
      rowOf("01999a3e-7c1b-7000-8000-0000000000d2", MARCH_17, MemberAttendanceStatus.ABSENT),
      rowOf("01999a3e-7c1b-7000-8000-0000000000d3", CANCELLED, MemberAttendanceStatus.ABSENT),
      rowOf(
        "01999a3e-7c1b-7000-8000-0000000000d4",
        MARCH_10_AFTERNOON,
        MemberAttendanceStatus.PRESENT,
      ),
    ]);
    lessons.findLessonSummaries.mockResolvedValue([
      MARCH_10_MORNING,
      MARCH_10_AFTERNOON,
      MARCH_17,
      CANCELLED,
    ]);

    const moduleRef = await Test.createTestingModule({
      providers: [
        MemberAttendanceHistoryService,
        PermissionPolicy,
        { provide: DataSource, useValue: dataSource },
        { provide: MembersService, useValue: members },
        { provide: LessonsService, useValue: lessons },
        { provide: PeopleService, useValue: people },
        { provide: MemberScheduleConflictsService, useValue: conflicts },
      ],
    }).compile();
    service = moduleRef.get(MemberAttendanceHistoryService);
  });

  it("answers 404 MEMBER_NOT_FOUND for an id that is not a member, before checking the scope", async () => {
    members.getMemberSummary.mockResolvedValue(null);

    const failure = await httpFailure(service.getByMember(MEMBER_ID, DIRECTOR_OF_COMMS));

    expect(failure.getStatus()).toBe(404);
    expect(failure.getResponse()).toMatchObject({ error: "MEMBER_NOT_FOUND" });
    expect(repository.find).not.toHaveBeenCalled();
    expect(conflicts.countScheduleConflicts).not.toHaveBeenCalled();
  });

  it("answers 403 FORBIDDEN_SCOPE to a director outside the department of the member", async () => {
    const failure = await httpFailure(service.getByMember(MEMBER_ID, DIRECTOR_OF_COMMS));

    expect(failure.getStatus()).toBe(403);
    expect(failure.getResponse()).toMatchObject({ error: "FORBIDDEN_SCOPE" });
    expect(repository.find).not.toHaveBeenCalled();
    expect(conflicts.countScheduleConflicts).not.toHaveBeenCalled();
  });

  it("lists presences and absences, the latest lesson first, with the totals", async () => {
    const history = await service.getByMember(MEMBER_ID.toUpperCase(), COORDINATOR);

    expect(members.getMemberSummary).toHaveBeenCalledWith(MEMBER_ID.toUpperCase());
    expect(repository.find).toHaveBeenCalledWith({ where: { personId: MEMBER_ID } });
    expect(history.items.map((item) => item.lesson.id)).toEqual([
      MARCH_17.id,
      MARCH_10_AFTERNOON.id,
      MARCH_10_MORNING.id,
    ]);
    expect(history.items[0]).toEqual({
      attendanceId: D2,
      lesson: {
        id: MARCH_17.id,
        title: MARCH_17.title,
        date: "2026-03-17",
        startTime: "14:00",
        endTime: "15:30",
      },
      status: MemberAttendanceStatus.ABSENT,
      confirmedAt: new Date("2026-03-17T18:30:00.000Z"),
      justified: false,
      justification: null,
      corrections: [],
    });
    expect(history.totals).toEqual({
      present: 2,
      absent: 1,
      justifiedAbsences: 0,
      scheduleConflicts: 0,
    });

    // Two lessons at the same day and time: the id of the row decides, ascending.
    const twin = lessonOf("01999a3e-7c1b-7000-8000-0000000000f5", { date: "2026-03-17" });
    repository.find.mockResolvedValue([
      rowOf("01999a3e-7c1b-7000-8000-0000000000d9", MARCH_17, MemberAttendanceStatus.ABSENT),
      rowOf("01999a3e-7c1b-7000-8000-0000000000d8", twin, MemberAttendanceStatus.PRESENT),
    ]);
    lessons.findLessonSummaries.mockResolvedValue([MARCH_17, twin]);
    const tied = await service.getByMember(MEMBER_ID, COORDINATOR);
    expect(tied.items.map((item) => item.lesson.id)).toEqual([twin.id, MARCH_17.id]);
  });

  it("leaves the cancelled lessons out of the items and of the totals", async () => {
    // A lesson the lessons no longer answer for is left out the same way.
    lessons.findLessonSummaries.mockResolvedValue([MARCH_17, CANCELLED]);

    const history = await service.getByMember(MEMBER_ID, COORDINATOR);

    expect(history.items.map((item) => item.lesson.id)).toEqual([MARCH_17.id]);
    expect(history.totals).toEqual({
      present: 0,
      absent: 1,
      justifiedAbsences: 0,
      scheduleConflicts: 0,
    });
  });

  it("reads the lessons in one call to LessonsService.findLessonSummaries, and none for a member without attendance", async () => {
    await service.getByMember(MEMBER_ID, COORDINATOR);
    expect(lessons.findLessonSummaries).toHaveBeenCalledTimes(1);
    expect(lessons.findLessonSummaries).toHaveBeenCalledWith([
      MARCH_10_MORNING.id,
      MARCH_17.id,
      CANCELLED.id,
      MARCH_10_AFTERNOON.id,
    ]);

    jest.clearAllMocks();
    repository.find.mockResolvedValue([]);
    expect(await service.getByMember(MEMBER_ID, COORDINATOR)).toEqual({
      totals: { present: 0, absent: 0, justifiedAbsences: 0, scheduleConflicts: 0 },
      items: [],
    });
    expect(lessons.findLessonSummaries).not.toHaveBeenCalled();
  });

  it("returns the corrections of each item, oldest first, with the reason and who corrected", async () => {
    const earlier = correctionOf("01999a3e-7c1b-7000-8000-0000000c0001", D2, {
      reason: "Faltou.",
      correctedById: DIRECTOR_OF_TECH.id,
      createdAt: new Date("2026-03-18T12:00:00.000Z"),
    });
    const later = correctionOf("01999a3e-7c1b-7000-8000-0000000c0002", D2, {
      fromStatus: MemberAttendanceStatus.ABSENT,
      toStatus: MemberAttendanceStatus.PRESENT,
      reason: null,
      correctedById: COORDINATOR.id,
      createdAt: new Date("2026-03-19T12:00:00.000Z"),
    });
    const ofAnother = correctionOf("01999a3e-7c1b-7000-8000-0000000c0003", D1, {
      correctedById: "01999a3e-0000-7000-8000-0000000000ff",
    });
    correctionRepository.find.mockResolvedValue([earlier, later, ofAnother]);
    // The person of the third correction was removed: the people read do not bring her.
    people.findRefsByIds.mockResolvedValue([
      { id: DIRECTOR_OF_TECH.id, name: "Diana Diretora" },
      { id: COORDINATOR.id, name: "Carla Coordenadora" },
    ]);

    const history = await service.getByMember(MEMBER_ID, COORDINATOR);

    expect(history.items.map((item) => item.corrections.length)).toEqual([2, 0, 1]);
    expect(history.items[0].corrections).toEqual([
      {
        id: earlier.id,
        fromStatus: MemberAttendanceStatus.PRESENT,
        toStatus: MemberAttendanceStatus.ABSENT,
        reason: "Faltou.",
        correctedBy: { id: DIRECTOR_OF_TECH.id, name: "Diana Diretora" },
        correctedAt: new Date("2026-03-18T12:00:00.000Z"),
      },
      {
        id: later.id,
        fromStatus: MemberAttendanceStatus.ABSENT,
        toStatus: MemberAttendanceStatus.PRESENT,
        reason: null,
        correctedBy: { id: COORDINATOR.id, name: "Carla Coordenadora" },
        correctedAt: new Date("2026-03-19T12:00:00.000Z"),
      },
    ]);
    expect(history.items[2].corrections.map((correction) => correction.id)).toEqual([ofAnother.id]);
    expect(history.items[2].corrections[0].correctedBy).toBeNull();
  });

  it("shows the reason to coordination and to the director of the department of the member", async () => {
    correctionRepository.find.mockResolvedValue([
      correctionOf("01999a3e-7c1b-7000-8000-0000000c0001", D2),
    ]);

    for (const actor of [COORDINATOR, DIRECTOR_OF_TECH]) {
      const history = await service.getByMember(MEMBER_ID, actor);

      expect(history.items[0].corrections.map((correction) => correction.reason)).toEqual([
        "Marcado por engano: o monitor não veio.",
      ]);
    }
  });

  it("reads the corrections of the kept rows in one query and the names once, and leaves the cancelled lesson out", async () => {
    correctionRepository.find.mockResolvedValue([
      correctionOf("01999a3e-7c1b-7000-8000-0000000c0001", D2, {
        correctedById: DIRECTOR_OF_TECH.id,
      }),
      correctionOf("01999a3e-7c1b-7000-8000-0000000c0002", D4, {
        correctedById: COORDINATOR.id,
      }),
    ]);

    await service.getByMember(MEMBER_ID, COORDINATOR);

    // The rows in the order of the history (latest lesson first), without D3: its lesson is cancelled.
    expect(correctionRepository.find).toHaveBeenCalledTimes(1);
    expect(correctionRepository.find).toHaveBeenCalledWith({
      where: { memberAttendanceId: In([D2, D4, D1]) },
      order: { createdAt: "ASC", id: "ASC" },
    });
    expect(people.findRefsByIds).toHaveBeenCalledTimes(1);
    expect(people.findRefsByIds).toHaveBeenCalledWith([DIRECTOR_OF_TECH.id, COORDINATOR.id]);
  });

  it("counts in justifiedAbsences only the justified absences of the kept rows, which absent counts too (GUS-200)", async () => {
    repository.find.mockResolvedValue([
      rowOf(D1, MARCH_10_MORNING, MemberAttendanceStatus.ABSENT, justifiedBy(COORDINATOR.id)),
      rowOf(D2, MARCH_17, MemberAttendanceStatus.ABSENT),
      rowOf(D3, CANCELLED, MemberAttendanceStatus.ABSENT, justifiedBy(COORDINATOR.id)),
      rowOf(D4, MARCH_10_AFTERNOON, MemberAttendanceStatus.PRESENT),
    ]);

    const history = await service.getByMember(MEMBER_ID, COORDINATOR);

    // D3 is justified, but its lesson is cancelled: out of every total. D2 is not justified.
    expect(history.totals).toEqual({
      present: 1,
      absent: 2,
      justifiedAbsences: 1,
      scheduleConflicts: 0,
    });
  });

  it("answers scheduleConflicts from ONE call to MemberScheduleConflictsService, with the id of the member, with and without attendance (GUS-200)", async () => {
    conflicts.countScheduleConflicts.mockResolvedValue(3);

    const history = await service.getByMember(MEMBER_ID.toUpperCase(), DIRECTOR_OF_TECH);
    expect(history.totals.scheduleConflicts).toBe(3);
    expect(conflicts.countScheduleConflicts).toHaveBeenCalledTimes(1);
    expect(conflicts.countScheduleConflicts).toHaveBeenCalledWith(MEMBER_ID);

    jest.clearAllMocks();
    repository.find.mockResolvedValue([]);
    expect(await service.getByMember(MEMBER_ID, COORDINATOR)).toEqual({
      totals: { present: 0, absent: 0, justifiedAbsences: 0, scheduleConflicts: 3 },
      items: [],
    });
    expect(conflicts.countScheduleConflicts).toHaveBeenCalledTimes(1);
    expect(lessons.findLessonSummaries).not.toHaveBeenCalled();
  });

  it("reads the names of who corrected and of who justified in ONE call, and maps the justification of each item (GUS-200)", async () => {
    repository.find.mockResolvedValue([
      rowOf(D2, MARCH_17, MemberAttendanceStatus.ABSENT, justifiedBy(DIRECTOR_OF_TECH.id)),
      rowOf(D3, CANCELLED, MemberAttendanceStatus.ABSENT, justifiedBy(COORDINATOR.id)),
      rowOf(D4, MARCH_10_AFTERNOON, MemberAttendanceStatus.PRESENT),
    ]);
    correctionRepository.find.mockResolvedValue([
      correctionOf("01999a3e-7c1b-7000-8000-0000000c0001", D4, { correctedById: COORDINATOR.id }),
    ]);

    const history = await service.getByMember(MEMBER_ID, COORDINATOR);

    // D3 is left out with its cancelled lesson: its justifier is not read.
    expect(people.findRefsByIds).toHaveBeenCalledTimes(1);
    expect(people.findRefsByIds).toHaveBeenCalledWith([COORDINATOR.id, DIRECTOR_OF_TECH.id]);
    expect(history.items[0]).toMatchObject({
      attendanceId: D2,
      justified: true,
      justification: {
        reason: AbsenceJustificationReason.HEALTH,
        note: "Consulta médica marcada.",
        justifiedBy: { id: DIRECTOR_OF_TECH.id, name: `Person ${DIRECTOR_OF_TECH.id.slice(-2)}` },
        justifiedAt: JUSTIFIED_AT,
      },
    });
    expect(history.items[1]).toMatchObject({ justified: false, justification: null });

    jest.clearAllMocks();
    correctionRepository.find.mockResolvedValue([]);
    const toTheDirector = await service.getByMember(MEMBER_ID, DIRECTOR_OF_TECH);
    expect(people.findRefsByIds).toHaveBeenCalledWith([DIRECTOR_OF_TECH.id]);
    expect(toTheDirector.items[0].justification?.justifiedBy).toEqual({
      id: DIRECTOR_OF_TECH.id,
      name: `Person ${DIRECTOR_OF_TECH.id.slice(-2)}`,
    });
  });

  it("reads no names when there is no correction, and no corrections for a member without attendance or whose lessons are all cancelled", async () => {
    await service.getByMember(MEMBER_ID, COORDINATOR);
    expect(correctionRepository.find).toHaveBeenCalledTimes(1);
    expect(people.findRefsByIds).not.toHaveBeenCalled();

    jest.clearAllMocks();
    lessons.findLessonSummaries.mockResolvedValue([CANCELLED]);
    repository.find.mockResolvedValue([rowOf(D3, CANCELLED, MemberAttendanceStatus.ABSENT)]);
    await service.getByMember(MEMBER_ID, COORDINATOR);
    expect(correctionRepository.find).not.toHaveBeenCalled();

    jest.clearAllMocks();
    repository.find.mockResolvedValue([]);
    await service.getByMember(MEMBER_ID, COORDINATOR);
    expect(correctionRepository.find).not.toHaveBeenCalled();
    expect(people.findRefsByIds).not.toHaveBeenCalled();
  });
});
