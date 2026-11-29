import "reflect-metadata";
import { HttpException } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { Test } from "@nestjs/testing";
import { DataSource } from "typeorm";
import {
  LessonsService,
  LessonStatus,
  LessonSummary,
} from "@modules/lessons/services/lessons.service";
import { Clock } from "@shared/dates/clock";
import { AuthUser } from "@shared/decorators/auth-user.type";
import { Role } from "@shared/enums/role.enum";
import {
  AUDITABLE_ACTION_EVENT,
  AuditableAction,
  AuditableActionEvent,
} from "@shared/events/auditable-action.event";
import { MemberAttendance } from "../entities/member-attendance.entity";
import { AbsenceJustificationReason } from "../enums/absence-justification-reason.enum";
import { MemberAttendanceStatus } from "../enums/member-attendance-status.enum";
import { MemberAbsenceJustificationService } from "../services/member-absence-justification.service";
import { MemberAttendanceService } from "../services/member-attendance.service";

const NOW = new Date("2026-03-11T13:00:00.000Z");
const CONFIRMED_AT = new Date("2026-03-10T18:30:00.000Z");
const EARLIER = new Date("2026-03-10T20:00:00.000Z");

const HEALTH = AbsenceJustificationReason.HEALTH;
const OTHER = AbsenceJustificationReason.OTHER;
const NOTE = "Consulta médica marcada.";

function actorOf(id: string, role: Role): AuthUser {
  return { id, role, accessEnabled: true, departmentIds: [] };
}

const MONITOR = actorOf("01999a3e-0000-7000-8000-0000000000b2", Role.MEMBER);
const TEACHER = actorOf("01999a3e-0000-7000-8000-0000000000b1", Role.MEMBER);
const DIRECTOR = actorOf("01999a3e-0000-7000-8000-0000000000b4", Role.DIRECTOR);
const COORDINATOR = actorOf("01999a3e-0000-7000-8000-0000000000b5", Role.COORDINATOR);

const LESSON: LessonSummary = {
  id: "01999a3e-7c1b-7000-8000-0000000000f1",
  classId: "01999a3e-7c1b-7000-8000-0000000000c1",
  title: "Teclado, mouse e janelas",
  date: "2026-03-10",
  startTime: "14:00",
  endTime: "15:30",
  status: LessonStatus.DONE,
  expectedMonitors: 2,
};

const ROW_ID = "01999a3e-7c1b-7000-8000-0000000000d1";

/** An absence of the monitor, signed by the teacher and not justified, unless `values` says otherwise. */
function rowOf(values: Partial<MemberAttendance> = {}): MemberAttendance {
  return Object.assign(new MemberAttendance(), {
    id: ROW_ID,
    assignmentId: "01999a3e-7c1b-7000-8000-0000000000a2",
    lessonId: LESSON.id,
    personId: MONITOR.id,
    status: MemberAttendanceStatus.ABSENT,
    confirmedById: TEACHER.id,
    confirmedAt: CONFIRMED_AT,
    hourEntryId: null,
    justificationReason: null,
    justificationNote: null,
    justifiedById: null,
    justifiedAt: null,
    ...values,
  });
}

/** The same absence, already justified by the director. */
function justifiedRowOf(values: Partial<MemberAttendance> = {}): MemberAttendance {
  return rowOf({
    justificationReason: HEALTH,
    justificationNote: NOTE,
    justifiedById: DIRECTOR.id,
    justifiedAt: EARLIER,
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

describe("MemberAbsenceJustificationService", () => {
  let service: MemberAbsenceJustificationService;
  let order: string[];
  let state: { peek: MemberAttendance | null; locked: MemberAttendance | null };

  const manager = { findOne: jest.fn(), query: jest.fn(), update: jest.fn() };
  const dataSource = { transaction: jest.fn() };
  const eventEmitter = { emit: jest.fn() };
  const clock = { now: jest.fn() };
  const lessons = { getLessonSummary: jest.fn() };
  const memberAttendance = { listByLesson: jest.fn() };

  function emitted(): AuditableActionEvent[] {
    return eventEmitter.emit.mock.calls
      .filter((call) => call[0] === AUDITABLE_ACTION_EVENT)
      .map((call) => call[1] as AuditableActionEvent);
  }

  function nothingWritten(): void {
    expect(manager.update).not.toHaveBeenCalled();
    expect(eventEmitter.emit).not.toHaveBeenCalled();
    expect(memberAttendance.listByLesson).not.toHaveBeenCalled();
  }

  beforeEach(async () => {
    jest.resetAllMocks();
    order = [];
    state = { peek: rowOf(), locked: rowOf() };

    clock.now.mockReturnValue(NOW);
    dataSource.transaction.mockImplementation(async (work: (m: unknown) => Promise<unknown>) => {
      const result = await work(manager);
      order.push("commit");
      return result;
    });
    manager.findOne.mockImplementation(async (_target: unknown, options: { lock?: unknown }) => {
      if (options.lock === undefined) {
        order.push("peek");
        return state.peek;
      }
      order.push("lock-row");
      return state.locked;
    });
    lessons.getLessonSummary.mockImplementation(async () => {
      order.push("lock-lesson");
      return LESSON;
    });
    manager.query.mockImplementation(async () => {
      order.push("advisory-lock");
      return [];
    });
    manager.update.mockImplementation(async () => {
      order.push("update");
      return { affected: 1 };
    });
    eventEmitter.emit.mockImplementation(() => {
      order.push("emit");
      return true;
    });
    memberAttendance.listByLesson.mockImplementation(async () => {
      order.push("list");
      return ["the list of the lesson"];
    });

    const moduleRef = await Test.createTestingModule({
      providers: [
        MemberAbsenceJustificationService,
        { provide: DataSource, useValue: dataSource },
        { provide: EventEmitter2, useValue: eventEmitter },
        { provide: Clock, useValue: clock },
        { provide: LessonsService, useValue: lessons },
        { provide: MemberAttendanceService, useValue: memberAttendance },
      ],
    }).compile();
    service = moduleRef.get(MemberAbsenceJustificationService);
  });

  it("peeks the attendance, locks the lesson FOR SHARE, takes the advisory lock of the attendance of the lesson, locks the row FOR UPDATE, updates, commits, emits and answers the list", async () => {
    await service.justify(ROW_ID, { reason: HEALTH, note: NOTE }, COORDINATOR);

    expect(order).toEqual([
      "peek",
      "lock-lesson",
      "advisory-lock",
      "lock-row",
      "update",
      "commit",
      "emit",
      "list",
    ]);
    expect(manager.findOne).toHaveBeenNthCalledWith(1, MemberAttendance, {
      where: { id: ROW_ID },
    });
    expect(lessons.getLessonSummary).toHaveBeenCalledWith(LESSON.id, manager, { forShare: true });
    expect(manager.query).toHaveBeenCalledWith("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `attendance.members:${LESSON.id}`,
    ]);
    expect(manager.findOne).toHaveBeenNthCalledWith(2, MemberAttendance, {
      where: { id: ROW_ID },
      lock: { mode: "pessimistic_write" },
    });
  });

  it("answers 404 MEMBER_ATTENDANCE_NOT_FOUND for an attendance that is not there, before any lock", async () => {
    state.peek = null;

    const failure = await httpFailure(
      service.justify(ROW_ID, { reason: HEALTH, note: NOTE }, COORDINATOR),
    );

    expect(failure.getStatus()).toBe(404);
    expect(failure.getResponse()).toEqual({
      error: "MEMBER_ATTENDANCE_NOT_FOUND",
      message: "Member attendance not found.",
    });
    expect(lessons.getLessonSummary).not.toHaveBeenCalled();
    expect(manager.query).not.toHaveBeenCalled();
    nothingWritten();
  });

  it("answers 403 SELF_ATTENDANCE_NOT_ALLOWED for the absence of the actor herself, in any letter case of her id, before locking the lesson", async () => {
    const own = rowOf({ personId: DIRECTOR.id });

    for (const actor of [DIRECTOR, { ...DIRECTOR, id: DIRECTOR.id.toUpperCase() }]) {
      state.peek = own;
      const failure = await httpFailure(service.justify(ROW_ID, { reason: OTHER }, actor));

      expect(failure.getStatus()).toBe(403);
      expect(failure.getResponse()).toEqual({
        error: "SELF_ATTENDANCE_NOT_ALLOWED",
        message: "You cannot justify your own absence.",
      });
    }
    expect(lessons.getLessonSummary).not.toHaveBeenCalled();
    expect(manager.query).not.toHaveBeenCalled();
    nothingWritten();
  });

  it("answers 409 LESSON_CANCELLED for an absence of a cancelled lesson, before the advisory lock", async () => {
    lessons.getLessonSummary.mockResolvedValue({ ...LESSON, status: LessonStatus.CANCELLED });

    const failure = await httpFailure(service.justify(ROW_ID, { reason: HEALTH }, COORDINATOR));

    expect(failure.getStatus()).toBe(409);
    expect(failure.getResponse()).toEqual({
      error: "LESSON_CANCELLED",
      message: "Cancelled lessons do not take attendance.",
    });
    expect(manager.query).not.toHaveBeenCalled();
    nothingWritten();
  });

  it("throws, without writing, when the lesson the foreign key requires is not found", async () => {
    lessons.getLessonSummary.mockResolvedValue(null);

    await expect(service.justify(ROW_ID, { reason: HEALTH }, COORDINATOR)).rejects.toThrow(
      `Lesson ${LESSON.id} of the member attendance ${ROW_ID} was not found, but the foreign key requires it.`,
    );
    nothingWritten();
  });

  it("throws, without writing, when the row is gone under the locks", async () => {
    state.locked = null;

    await expect(service.justify(ROW_ID, { reason: HEALTH }, COORDINATOR)).rejects.toThrow(
      `The member attendance ${ROW_ID} is gone under the lock of its lesson.`,
    );
    nothingWritten();
  });

  it("answers 409 MEMBER_ATTENDANCE_NOT_ABSENT for a presence, read under the locks", async () => {
    // Absent when peeked, present once locked: a correction committed in between.
    state.locked = rowOf({ status: MemberAttendanceStatus.PRESENT, hourEntryId: "e" });

    const failure = await httpFailure(service.justify(ROW_ID, { reason: HEALTH }, COORDINATOR));

    expect(failure.getStatus()).toBe(409);
    expect(failure.getResponse()).toEqual({
      error: "MEMBER_ATTENDANCE_NOT_ABSENT",
      message: "Only an absence can be justified.",
    });
    expect(order).toEqual(["peek", "lock-lesson", "advisory-lock", "lock-row"]);
    nothingWritten();
  });

  it("justifies an absence: the four fields and updatedAt from the Clock, never the signature; the event says it was not justified and which fields changed", async () => {
    const response = await service.justify(ROW_ID, { reason: HEALTH, note: NOTE }, DIRECTOR);

    expect(manager.update).toHaveBeenCalledTimes(1);
    expect(manager.update).toHaveBeenCalledWith(
      MemberAttendance,
      { id: ROW_ID },
      {
        justificationReason: HEALTH,
        justificationNote: NOTE,
        justifiedById: DIRECTOR.id,
        justifiedAt: NOW,
        updatedAt: NOW,
      },
    );
    expect(emitted()).toHaveLength(1);
    expect(emitted()[0]).toMatchObject({
      actorId: DIRECTOR.id,
      action: AuditableAction.MEMBER_ABSENCE_JUSTIFIED,
      targetType: "member_attendance",
      targetId: ROW_ID,
      before: { justified: false },
      after: {
        justified: true,
        justifiedAt: NOW,
        changedFields: ["justificationReason", "justificationNote"],
      },
      occurredAt: NOW,
    });
    expect(response).toEqual(["the list of the lesson"]);
  });

  it("never puts the reason or the note in the event (RNF-13)", async () => {
    await service.justify(ROW_ID, { reason: HEALTH, note: NOTE }, DIRECTOR);

    const serialized = JSON.stringify(emitted());
    expect(serialized).not.toContain(NOTE);
    expect(serialized).not.toContain(HEALTH);
  });

  it("replaces only the note of a justified absence: changedFields names the note, and before says it was justified", async () => {
    state.locked = justifiedRowOf();

    await service.justify(ROW_ID, { reason: HEALTH, note: "Exame de rotina." }, COORDINATOR);

    expect(manager.update).toHaveBeenCalledWith(
      MemberAttendance,
      { id: ROW_ID },
      {
        justificationReason: HEALTH,
        justificationNote: "Exame de rotina.",
        justifiedById: COORDINATOR.id,
        justifiedAt: NOW,
        updatedAt: NOW,
      },
    );
    expect(emitted()[0]).toMatchObject({
      before: { justified: true },
      after: { justified: true, changedFields: ["justificationNote"] },
    });
  });

  it("clears the note when it is omitted: justifying replaces the whole justification", async () => {
    state.locked = justifiedRowOf();

    await service.justify(ROW_ID, { reason: HEALTH }, COORDINATOR);

    expect(manager.update).toHaveBeenCalledWith(
      MemberAttendance,
      { id: ROW_ID },
      expect.objectContaining({ justificationReason: HEALTH, justificationNote: null }),
    );
    expect(emitted()[0].after).toMatchObject({ changedFields: ["justificationNote"] });
  });

  it("is a no-op for the same reason and note: no write, no event, and the list of the lesson", async () => {
    state.locked = justifiedRowOf();

    const response = await service.justify(ROW_ID, { reason: HEALTH, note: NOTE }, COORDINATOR);

    expect(manager.update).not.toHaveBeenCalled();
    expect(eventEmitter.emit).not.toHaveBeenCalled();
    expect(order).toEqual(["peek", "lock-lesson", "advisory-lock", "lock-row", "commit", "list"]);
    expect(response).toEqual(["the list of the lesson"]);

    state.locked = justifiedRowOf({ justificationNote: null });
    await service.justify(ROW_ID, { reason: HEALTH, note: null }, COORDINATOR);
    expect(manager.update).not.toHaveBeenCalled();
  });

  it("emits only after the commit, and nothing when the transaction fails", async () => {
    manager.update.mockRejectedValue(new Error("connection lost"));

    await expect(service.justify(ROW_ID, { reason: HEALTH }, COORDINATOR)).rejects.toThrow(
      "connection lost",
    );

    expect(order).not.toContain("commit");
    expect(eventEmitter.emit).not.toHaveBeenCalled();
    expect(memberAttendance.listByLesson).not.toHaveBeenCalled();
  });

  it("answers the list of the lesson of the absence, read after the commit for the actor", async () => {
    const response = await service.justify(
      ROW_ID.toUpperCase(),
      { reason: OTHER, note: null },
      COORDINATOR,
    );

    expect(memberAttendance.listByLesson).toHaveBeenCalledTimes(1);
    expect(memberAttendance.listByLesson).toHaveBeenCalledWith(LESSON.id, COORDINATOR);
    expect(response).toEqual(["the list of the lesson"]);
  });
});
