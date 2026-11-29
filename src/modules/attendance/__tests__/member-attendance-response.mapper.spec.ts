import { AssignmentRole } from "@modules/assignments/services/confirmed-staff.service";
import { LessonStatus, LessonSummary } from "@modules/lessons/services/lessons.service";
import { AuthUser } from "@shared/decorators/auth-user.type";
import { Role } from "@shared/enums/role.enum";
import { PermissionPolicy } from "@shared/permissions/permission.policy";
import { MemberAttendanceCorrection } from "../entities/member-attendance-correction.entity";
import { MemberAttendance } from "../entities/member-attendance.entity";
import { AbsenceJustificationReason } from "../enums/absence-justification-reason.enum";
import { MemberAttendanceStatus } from "../enums/member-attendance-status.enum";
import {
  correctionsByAttendanceOf,
  reasonVisibilityOf,
  toMemberAttendanceHistoryItem,
  toMemberAttendanceResponse,
} from "../services/member-attendance-response.mapper";

const ASSIGNMENT = {
  id: "01999a3e-7c1b-7000-8000-0000000000a2",
  personId: "01999a3e-0000-7000-8000-0000000000aa",
  role: AssignmentRole.MONITOR,
};
const TEACHER = { id: "01999a3e-0000-7000-8000-0000000000bb", name: "Bruno Teixeira" };
const MONITOR = { id: ASSIGNMENT.personId, name: "Ana Monteiro" };
const COORDINATOR = { id: "01999a3e-0000-7000-8000-0000000000cc", name: "Carla Coordenadora" };
const REMOVED_ID = "01999a3e-0000-7000-8000-0000000000dd";
const CONFIRMED_AT = new Date("2026-03-10T18:30:00.000Z");
const FIRST_CORRECTED_AT = new Date("2026-03-10T19:05:00.000Z");
const SECOND_CORRECTED_AT = new Date("2026-03-11T13:00:00.000Z");
const HOUR_ENTRY_ID = "01999a3e-7c1b-7000-8000-000000000a01";
const JUSTIFIED_AT = new Date("2026-03-11T14:20:00.000Z");
const NOTE = "Consulta médica marcada.";

const SEES_REASONS = { canSeeReasons: true };
const HIDES_REASONS = { canSeeReasons: false };

const PRESENT = MemberAttendanceStatus.PRESENT;
const ABSENT = MemberAttendanceStatus.ABSENT;

const PEOPLE = new Map([
  [MONITOR.id, MONITOR],
  [TEACHER.id, TEACHER],
  [COORDINATOR.id, COORDINATOR],
]);

function signedRow(): MemberAttendance {
  return Object.assign(new MemberAttendance(), {
    id: "01999a3e-7c1b-7000-8000-0000000000d1",
    assignmentId: "01999a3e-7c1b-7000-8000-0000000000a9",
    lessonId: "01999a3e-7c1b-7000-8000-0000000000f1",
    personId: MONITOR.id,
    status: MemberAttendanceStatus.PRESENT,
    confirmedById: TEACHER.id,
    confirmedAt: CONFIRMED_AT,
    hourEntryId: HOUR_ENTRY_ID,
    justificationReason: null,
    justificationNote: null,
    justifiedById: null,
    justifiedAt: null,
  });
}

/** An absence of the monitor, justified by the coordinator with a note, unless `values` says otherwise. */
function justifiedRow(values: Partial<MemberAttendance> = {}): MemberAttendance {
  return Object.assign(signedRow(), {
    status: MemberAttendanceStatus.ABSENT,
    hourEntryId: null,
    justificationReason: AbsenceJustificationReason.HEALTH,
    justificationNote: NOTE,
    justifiedById: COORDINATOR.id,
    justifiedAt: JUSTIFIED_AT,
    ...values,
  });
}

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

function correctionOf(values: Partial<MemberAttendanceCorrection>): MemberAttendanceCorrection {
  return Object.assign(new MemberAttendanceCorrection(), {
    id: "01999a3e-7c1b-7000-8000-0000000c0001",
    memberAttendanceId: signedRow().id,
    fromStatus: PRESENT,
    toStatus: ABSENT,
    reason: "Marcado por engano: o monitor não veio.",
    correctedById: COORDINATOR.id,
    createdAt: FIRST_CORRECTED_AT,
    ...values,
  });
}

describe("toMemberAttendanceResponse", () => {
  it("maps a signed row field by field, with the names of the member and of who signed", () => {
    expect(toMemberAttendanceResponse(ASSIGNMENT, signedRow(), [], PEOPLE, SEES_REASONS)).toEqual({
      assignmentId: ASSIGNMENT.id,
      attendanceId: signedRow().id,
      person: MONITOR,
      role: AssignmentRole.MONITOR,
      status: MemberAttendanceStatus.PRESENT,
      confirmedBy: TEACHER,
      confirmedAt: CONFIRMED_AT,
      hourEntryId: HOUR_ENTRY_ID,
      justified: false,
      justification: null,
      corrections: [],
    });
  });

  it("answers attendanceId, status, confirmedBy, confirmedAt and hourEntryId null, justified false, justification null and no corrections for an unsigned assignment, and person null for a removed person", () => {
    for (const visibility of [HIDES_REASONS, SEES_REASONS]) {
      expect(
        toMemberAttendanceResponse(
          ASSIGNMENT,
          null,
          [],
          new Map([[MONITOR.id, MONITOR]]),
          visibility,
        ),
      ).toEqual({
        assignmentId: ASSIGNMENT.id,
        attendanceId: null,
        person: MONITOR,
        role: AssignmentRole.MONITOR,
        status: null,
        confirmedBy: null,
        confirmedAt: null,
        hourEntryId: null,
        justified: false,
        justification: null,
        corrections: [],
      });
    }
    expect(
      toMemberAttendanceResponse(ASSIGNMENT, null, [], new Map(), HIDES_REASONS).person,
    ).toBeNull();
  });

  it("answers no corrections for an unsigned assignment, whatever it is given", () => {
    expect(
      toMemberAttendanceResponse(ASSIGNMENT, null, [correctionOf({})], PEOPLE, SEES_REASONS)
        .corrections,
    ).toEqual([]);
  });

  it("maps the corrections oldest first, field by field, with the name of who corrected (null when removed)", () => {
    const first = correctionOf({});
    const second = correctionOf({
      id: "01999a3e-7c1b-7000-8000-0000000c0002",
      fromStatus: ABSENT,
      toStatus: PRESENT,
      reason: "Chegou depois da chamada.",
      correctedById: REMOVED_ID,
      createdAt: SECOND_CORRECTED_AT,
    });

    const { corrections } = toMemberAttendanceResponse(
      ASSIGNMENT,
      signedRow(),
      [first, second],
      PEOPLE,
      SEES_REASONS,
    );

    expect(corrections).toEqual([
      {
        id: first.id,
        fromStatus: PRESENT,
        toStatus: ABSENT,
        reason: "Marcado por engano: o monitor não veio.",
        correctedBy: COORDINATOR,
        correctedAt: FIRST_CORRECTED_AT,
      },
      {
        id: second.id,
        fromStatus: ABSENT,
        toStatus: PRESENT,
        reason: "Chegou depois da chamada.",
        correctedBy: null,
        correctedAt: SECOND_CORRECTED_AT,
      },
    ]);
  });

  it("answers reason null when canSeeReasons is false, and keeps a null reason null", () => {
    const withReason = correctionOf({});
    const withoutReason = correctionOf({
      id: "01999a3e-7c1b-7000-8000-0000000c0002",
      reason: null,
    });

    const hidden = toMemberAttendanceResponse(
      ASSIGNMENT,
      signedRow(),
      [withReason, withoutReason],
      PEOPLE,
      HIDES_REASONS,
    ).corrections;
    const shown = toMemberAttendanceResponse(
      ASSIGNMENT,
      signedRow(),
      [withReason, withoutReason],
      PEOPLE,
      SEES_REASONS,
    ).corrections;

    expect(hidden.map((correction) => correction.reason)).toEqual([null, null]);
    expect(shown.map((correction) => correction.reason)).toEqual([withReason.reason, null]);
    // Only the reason is hidden: the rest of a correction is shown to every caller.
    expect(hidden.map((correction) => ({ ...correction, reason: null }))).toEqual(
      shown.map((correction) => ({ ...correction, reason: null })),
    );
  });
});

describe("the justification of an absence (GUS-200)", () => {
  it("maps a justified absence with the whole justification for whoever can see the reasons", () => {
    const response = toMemberAttendanceResponse(
      ASSIGNMENT,
      justifiedRow(),
      [],
      PEOPLE,
      SEES_REASONS,
    );

    expect(response).toMatchObject({
      attendanceId: signedRow().id,
      status: ABSENT,
      hourEntryId: null,
      justified: true,
      justification: {
        reason: AbsenceJustificationReason.HEALTH,
        note: NOTE,
        justifiedBy: COORDINATOR,
        justifiedAt: JUSTIFIED_AT,
      },
    });
  });

  it("answers justified true and justification null to whoever cannot see the reasons", () => {
    const response = toMemberAttendanceResponse(
      ASSIGNMENT,
      justifiedRow(),
      [],
      PEOPLE,
      HIDES_REASONS,
    );

    expect(response.justified).toBe(true);
    expect(response.justification).toBeNull();
    expect(JSON.stringify(response)).not.toContain(NOTE);
    expect(JSON.stringify(response)).not.toContain(AbsenceJustificationReason.HEALTH);
  });

  it("answers justified false and justification null for an absence that is not justified, whoever asks", () => {
    const absence = justifiedRow({
      justificationReason: null,
      justificationNote: null,
      justifiedById: null,
      justifiedAt: null,
    });

    for (const visibility of [SEES_REASONS, HIDES_REASONS]) {
      expect(toMemberAttendanceResponse(ASSIGNMENT, absence, [], PEOPLE, visibility)).toMatchObject(
        { justified: false, justification: null },
      );
    }
  });

  it("answers justifiedBy null when who justified was removed, and note null when there is none", () => {
    const response = toMemberAttendanceResponse(
      ASSIGNMENT,
      justifiedRow({ justifiedById: REMOVED_ID, justificationNote: null }),
      [],
      PEOPLE,
      SEES_REASONS,
    );

    expect(response.justification).toEqual({
      reason: AbsenceJustificationReason.HEALTH,
      note: null,
      justifiedBy: null,
      justifiedAt: JUSTIFIED_AT,
    });
  });

  it("throws for a reason without its author or its instant: the CHECK of the table forbids it", () => {
    for (const broken of [{ justifiedById: null }, { justifiedAt: null }]) {
      expect(() =>
        toMemberAttendanceResponse(ASSIGNMENT, justifiedRow(broken), [], PEOPLE, SEES_REASONS),
      ).toThrow("has no author or instant");
      expect(() =>
        toMemberAttendanceHistoryItem(justifiedRow(broken), LESSON, [], PEOPLE, SEES_REASONS),
      ).toThrow("has no author or instant");
    }
  });
});

describe("toMemberAttendanceHistoryItem", () => {
  it("maps the row with its id, the lesson, the status, when it was signed and nothing of who signed", () => {
    expect(toMemberAttendanceHistoryItem(signedRow(), LESSON, [], PEOPLE, SEES_REASONS)).toEqual({
      attendanceId: signedRow().id,
      lesson: {
        id: LESSON.id,
        title: LESSON.title,
        date: LESSON.date,
        startTime: LESSON.startTime,
        endTime: LESSON.endTime,
      },
      status: PRESENT,
      confirmedAt: CONFIRMED_AT,
      justified: false,
      justification: null,
      corrections: [],
    });
  });

  it("shows the justification of an absence only to whoever can see the reasons, and justified to everybody (GUS-200)", () => {
    const shown = toMemberAttendanceHistoryItem(justifiedRow(), LESSON, [], PEOPLE, SEES_REASONS);
    const hidden = toMemberAttendanceHistoryItem(justifiedRow(), LESSON, [], PEOPLE, HIDES_REASONS);

    expect(shown).toMatchObject({
      attendanceId: signedRow().id,
      status: ABSENT,
      justified: true,
      justification: {
        reason: AbsenceJustificationReason.HEALTH,
        note: NOTE,
        justifiedBy: COORDINATOR,
        justifiedAt: JUSTIFIED_AT,
      },
    });
    expect(hidden).toMatchObject({ justified: true, justification: null });
    expect(
      toMemberAttendanceHistoryItem(
        justifiedRow({ justifiedById: REMOVED_ID }),
        LESSON,
        [],
        PEOPLE,
        SEES_REASONS,
      ).justification?.justifiedBy,
    ).toBeNull();
  });
});

describe("reasonVisibilityOf", () => {
  const policy = new PermissionPolicy();

  function actorOf(role: Role): AuthUser {
    return {
      id: "01999a3e-0000-7000-8000-0000000000ee",
      role,
      accessEnabled: true,
      departmentIds: [],
    };
  }

  it("lets whoever can correct attendance see the reasons (director, coordination and the superadmin) and not a member", () => {
    for (const role of [Role.DIRECTOR, Role.COORDINATOR, Role.SUPERADMIN]) {
      expect(reasonVisibilityOf(policy, actorOf(role))).toEqual({ canSeeReasons: true });
    }
    expect(reasonVisibilityOf(policy, actorOf(Role.MEMBER))).toEqual({ canSeeReasons: false });
  });
});

describe("correctionsByAttendanceOf", () => {
  it("groups the corrections by attendance row, keeping the order they came in", () => {
    const rowA = signedRow().id;
    const rowB = "01999a3e-7c1b-7000-8000-0000000000d2";
    const firstOfA = correctionOf({ id: "01999a3e-7c1b-7000-8000-0000000c0001" });
    const firstOfB = correctionOf({
      id: "01999a3e-7c1b-7000-8000-0000000c0002",
      memberAttendanceId: rowB,
    });
    const secondOfA = correctionOf({ id: "01999a3e-7c1b-7000-8000-0000000c0003" });

    const grouped = correctionsByAttendanceOf([firstOfA, firstOfB, secondOfA]);

    expect([...grouped.keys()]).toEqual([rowA, rowB]);
    expect(grouped.get(rowA)).toEqual([firstOfA, secondOfA]);
    expect(grouped.get(rowB)).toEqual([firstOfB]);
    expect(correctionsByAttendanceOf([]).size).toBe(0);
  });
});
