import "reflect-metadata";
import { INestApplication } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { JwtService } from "@nestjs/jwt";
import { Test, TestingModule } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";
import cookieParser from "cookie-parser";
import { join } from "node:path";
import request from "supertest";
import { DataSource } from "typeorm";
import { AssignmentsModule } from "@modules/assignments/assignments.module";
import { AuthModule } from "@modules/auth/auth.module";
import { CatalogModule } from "@modules/catalog/catalog.module";
import { CoursesService } from "@modules/catalog/services/courses.service";
import { ClassesModule } from "@modules/classes/classes.module";
import { ClassesService } from "@modules/classes/services/classes.service";
import { HoursModule } from "@modules/hours/hours.module";
import { LessonsModule } from "@modules/lessons/lessons.module";
import { LessonsService } from "@modules/lessons/services/lessons.service";
import { PeopleModule } from "@modules/people/people.module";
import { PeopleService } from "@modules/people/services/people.service";
import { todayInAppTimeZone } from "@shared/dates/calendar-date";
import { Role } from "@shared/enums/role.enum";
import {
  AUDITABLE_ACTION_EVENT,
  AuditableAction,
  AuditableActionEvent,
} from "@shared/events/auditable-action.event";
import { HttpExceptionFilter } from "@shared/filters/http-exception.filter";
import { buildValidationPipe } from "@shared/filters/validation-pipe.factory";
import { AttendanceModule } from "../attendance.module";
import {
  CLASS_PERIOD,
  insertAssignment,
  insertAttendanceHourEntry,
  insertDepartment,
  insertLesson,
  insertMemberProfile,
  lessonBody,
  waitFor,
} from "./fixtures/attendance.fixture";

const dbUrl = process.env.DATABASE_URL;
const dbConnection = dbUrl
  ? { url: dbUrl }
  : {
      host: process.env.DB_HOST ?? "localhost",
      port: Number(process.env.DB_PORT ?? 5432),
      username: process.env.DB_USERNAME ?? "tedi",
      password: process.env.DB_PASSWORD ?? "tedi",
      database: process.env.DB_DATABASE ?? "tedi",
    };

process.env.JWT_SECRET = "e2e-attendance-secret";

const SESSION_COOKIE_NAME = "tedi_session";

const UNKNOWN_ID = "01999a3e-0000-7000-8000-000000000000";

type CreateCourseInput = Parameters<CoursesService["create"]>[0];
type CreateLessonInput = Parameters<LessonsService["create"]>[0];

interface Actor {
  id: string;
  cookie: string;
}

interface CorrectionBody {
  id: string;
  fromStatus: string;
  toStatus: string;
  reason: string | null;
  correctedBy: { id: string; name: string } | null;
  correctedAt: string;
}

interface JustificationBody {
  reason: string;
  note: string | null;
  justifiedBy: { id: string; name: string } | null;
  justifiedAt: string;
}

interface MemberAttendanceBody {
  assignmentId: string;
  attendanceId: string | null;
  person: { id: string; name: string } | null;
  role: string;
  status: string | null;
  confirmedBy: { id: string; name: string } | null;
  confirmedAt: string | null;
  hourEntryId: string | null;
  justified: boolean;
  justification: JustificationBody | null;
  corrections: CorrectionBody[];
}

interface HistoryItemBody {
  attendanceId: string;
  lesson: { id: string };
  status: string;
  justified: boolean;
  justification: JustificationBody | null;
}

interface CorrectionRow {
  id: string;
  member_attendance_id: string;
  from_status: string;
  to_status: string;
  reason: string | null;
  corrected_by_id: string;
  created_at: Date;
}

/** An entry of the body of the PUT; `reason` is `unknown` so a test can send what is not valid. */
interface EntryInput {
  assignmentId: string;
  status: string;
  reason?: unknown;
}

interface HourEntryRow {
  id: string;
  person_id: string;
  created_by_id: string;
  origin: string;
  activity: string;
  category: string;
  date: string;
  declared_minutes: number;
  validated_minutes: number | null;
  notes: string | null;
  status: string;
  review_note: string | null;
  reviewed_by_id: string | null;
  reviewed_at: Date | null;
  class_id: string | null;
  lesson_id: string | null;
  created_at: Date;
  deleted_at: Date | null;
}

/**
 * The routes of the attendance of the members (GUS-168), through HTTP to Postgres: the scenery is a
 * lesson of 2026-03-10 from 14:00 to 15:30 (90 minutes) with a confirmed teacher and two confirmed
 * monitors, all members of the department Tecnologia, made through the services and the fixtures
 * the other modules export. The cookies are signed by the JwtService (no login). Two requests run
 * at the same time in one test, so the app listens on a port of its own.
 */
describe("member attendance routes (e2e)", () => {
  let module: TestingModule;
  let app: INestApplication;
  let dataSource: DataSource;
  let peopleService: PeopleService;
  let jwtService: JwtService;
  let eventEmitter: EventEmitter2;
  let coursesService: CoursesService;
  let classesService: ClassesService;
  let lessonsService: LessonsService;

  let tech: string;
  let comms: string;
  let coordinator: Actor;
  let director: Actor;
  let directorComms: Actor;
  let teacher: Actor;
  let monitor: Actor;
  let otherMonitor: Actor;

  let classId: string;
  let lessonId: string;
  let teacherAssignment: string;
  let monitorAssignment: string;
  let otherMonitorAssignment: string;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        TypeOrmModule.forRoot({
          type: "postgres",
          ...dbConnection,
          ssl: dbUrl ? { rejectUnauthorized: false } : false,
          // Every entity: the foreign keys of MemberAttendance point to other modules' tables by name.
          entities: [join(__dirname, "..", "..", "..", "**", "*.entity.{ts,js}")],
          synchronize: false,
          migrationsRun: false,
        }),
        AuthModule,
        PeopleModule,
        CatalogModule,
        ClassesModule,
        LessonsModule,
        AssignmentsModule,
        HoursModule,
        AttendanceModule,
      ],
    }).compile();

    app = module.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(buildValidationPipe());
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();
    await app.listen(0);

    dataSource = module.get(DataSource);
    peopleService = module.get(PeopleService);
    jwtService = module.get(JwtService);
    eventEmitter = module.get(EventEmitter2);
    coursesService = module.get(CoursesService);
    classesService = module.get(ClassesService);
    lessonsService = module.get(LessonsService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await dataSource.query(
      `TRUNCATE TABLE member_attendance_corrections, member_attendance, hour_entry_events,
                      hour_entries, lesson_assignments, lessons, classes, editions,
                      course_lesson_plans, lesson_plan_contents, lesson_plans, course_prerequisites,
                      courses, invites, departments, people
       RESTART IDENTITY CASCADE`,
    );

    tech = await insertDepartment(dataSource, "Tecnologia");
    comms = await insertDepartment(dataSource, "Comunicação");

    coordinator = await createActor("Coordinator", Role.COORDINATOR, null);
    director = await createActor("Director Tech", Role.DIRECTOR, tech);
    directorComms = await createActor("Director Comms", Role.DIRECTOR, comms);
    teacher = await createActor("Teacher", Role.MEMBER, tech);
    monitor = await createActor("Monitor", Role.MEMBER, tech);
    otherMonitor = await createActor("Other Monitor", Role.MEMBER, tech);

    const course = await coursesService.create(
      {
        name: "Informática Básica",
        description: "Fundamentos do uso do computador.",
        category: "basic",
      } as unknown as CreateCourseInput,
      coordinator.id,
    );
    const schoolClass = await classesService.create(
      {
        courseId: course.id,
        code: "INFO-A",
        editionName: "2026.1",
        ...CLASS_PERIOD,
        capacity: 15,
      },
      coordinator.id,
    );
    classId = schoolClass.id;
    lessonId = await createLesson();

    teacherAssignment = await confirmedAssignment(lessonId, teacher, "teacher");
    monitorAssignment = await confirmedAssignment(lessonId, monitor, "monitor");
    otherMonitorAssignment = await confirmedAssignment(lessonId, otherMonitor, "monitor");
  });

  afterEach(() => {
    eventEmitter.removeAllListeners(AUDITABLE_ACTION_EVENT);
  });

  // ---------------------------------------------------------------------------
  // Scenery
  // ---------------------------------------------------------------------------

  /** A person with an access role and, with a department, an approved member profile in it. */
  async function createActor(
    name: string,
    role: Role,
    departmentId: string | null,
  ): Promise<Actor> {
    const person = await peopleService.save({ name, role, accessEnabled: true });
    if (departmentId !== null) {
      await insertMemberProfile(dataSource, {
        personId: person.id,
        status: "approved",
        departmentId,
      });
    }
    const token = await jwtService.signAsync({ sub: person.id });
    return { id: person.id, cookie: `${SESSION_COOKIE_NAME}=${token}` };
  }

  /** "Teclado, mouse e janelas" on 2026-03-10, from 14:00 to 15:30, unless `overrides` says otherwise. */
  async function createLesson(overrides: Record<string, unknown> = {}): Promise<string> {
    const lesson = await lessonsService.create(
      lessonBody({ classId, ...overrides }) as unknown as CreateLessonInput,
      coordinator.id,
    );
    return lesson.id;
  }

  function confirmedAssignment(
    forLessonId: string,
    who: Actor,
    role: "teacher" | "monitor",
  ): Promise<string> {
    return insertAssignment(dataSource, {
      lessonId: forLessonId,
      personId: who.id,
      createdById: coordinator.id,
      role,
      status: "confirmed",
      reviewedById: coordinator.id,
      reviewedAt: new Date("2026-03-09T12:00:00.000Z"),
    });
  }

  // ---------------------------------------------------------------------------
  // HTTP and database helpers
  // ---------------------------------------------------------------------------

  function putAttendance(actor: Actor, entries: EntryInput[], forLessonId = lessonId) {
    return request(app.getHttpServer())
      .put(`/lessons/${forLessonId}/attendance/members`)
      .set("Cookie", actor.cookie)
      .send({ entries });
  }

  function getAttendance(actor: Actor, forLessonId = lessonId) {
    return request(app.getHttpServer())
      .get(`/lessons/${forLessonId}/attendance/members`)
      .set("Cookie", actor.cookie);
  }

  function getHistory(actor: Actor, personId: string) {
    return request(app.getHttpServer())
      .get(`/members/${personId}/attendance`)
      .set("Cookie", actor.cookie);
  }

  function collectEvents(): AuditableActionEvent[] {
    const events: AuditableActionEvent[] = [];
    eventEmitter.on(AUDITABLE_ACTION_EVENT, (event: AuditableActionEvent) => events.push(event));
    return events;
  }

  /** Every hour entry of a lesson, removed included, in the order of the ids. */
  function entriesOf(forLessonId: string): Promise<HourEntryRow[]> {
    return dataSource.query(
      `SELECT id, person_id, created_by_id, origin, activity, category, date::text AS date,
              declared_minutes, validated_minutes, notes, status, review_note, reviewed_by_id,
              reviewed_at, class_id, lesson_id, created_at, deleted_at
         FROM hour_entries WHERE lesson_id = $1 ORDER BY id`,
      [forLessonId],
    );
  }

  async function activeEntriesOf(forLessonId: string): Promise<HourEntryRow[]> {
    return (await entriesOf(forLessonId)).filter((row) => row.deleted_at === null);
  }

  async function historyOf(hourEntryId: string): Promise<Array<Record<string, unknown>>> {
    return dataSource.query(
      `SELECT type, actor_id, from_status, to_status, from_minutes, to_minutes
         FROM hour_entry_events WHERE hour_entry_id = $1 ORDER BY created_at, id`,
      [hourEntryId],
    );
  }

  async function attendanceRows(): Promise<Array<Record<string, unknown>>> {
    return dataSource.query(
      `SELECT assignment_id, person_id, status, confirmed_by_id, hour_entry_id
         FROM member_attendance ORDER BY person_id`,
    );
  }

  /** The id of the attendance row of a person in a lesson, the one of the scenery by default. */
  async function attendanceIdOf(personId: string, forLessonId = lessonId): Promise<string> {
    const rows: Array<{ id: string }> = await dataSource.query(
      `SELECT id FROM member_attendance WHERE lesson_id = $1 AND person_id = $2`,
      [forLessonId, personId],
    );
    if (rows.length !== 1) throw new Error(`${personId} has ${rows.length} attendance rows.`);
    return rows[0].id;
  }

  /** Every correction of the attendance of the members, the oldest first. */
  async function correctionRows(): Promise<CorrectionRow[]> {
    return dataSource.query(
      `SELECT id, member_attendance_id, from_status, to_status, reason, corrected_by_id, created_at
         FROM member_attendance_corrections ORDER BY created_at, id`,
    );
  }

  function itemOf(body: MemberAttendanceBody[], assignmentId: string): MemberAttendanceBody {
    const item = body.find((candidate) => candidate.assignmentId === assignmentId);
    if (item === undefined) throw new Error(`The assignment ${assignmentId} is not in the list.`);
    return item;
  }

  // ---------------------------------------------------------------------------
  // PUT /lessons/:id/attendance/members
  // ---------------------------------------------------------------------------

  describe("PUT /lessons/:id/attendance/members", () => {
    it("lets the teacher of the lesson confirm a monitor present, and the monitor gets 90 approved minutes of lesson hours from the attendance", async () => {
      const res = await putAttendance(teacher, [
        { assignmentId: monitorAssignment, status: "present" },
      ]).expect(200);

      const entries = await entriesOf(lessonId);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        person_id: monitor.id,
        created_by_id: teacher.id,
        origin: "attendance",
        activity: "Teclado, mouse e janelas",
        category: "lesson",
        date: "2026-03-10",
        declared_minutes: 90,
        validated_minutes: 90,
        notes: null,
        status: "approved",
        review_note: null,
        reviewed_by_id: teacher.id,
        class_id: classId,
        lesson_id: lessonId,
        deleted_at: null,
      });
      expect(entries[0].reviewed_at).toEqual(entries[0].created_at);

      const item = itemOf(res.body as MemberAttendanceBody[], monitorAssignment);
      expect(item).toMatchObject({
        person: { id: monitor.id, name: "Monitor" },
        role: "monitor",
        status: "present",
        confirmedBy: { id: teacher.id, name: "Teacher" },
        hourEntryId: entries[0].id,
      });
    });

    it("records created and approved in the history of the entry and emits MEMBER_ATTENDANCE_CONFIRMED, HOUR_ENTRY_CREATED and HOUR_ENTRY_APPROVED", async () => {
      const events = collectEvents();

      await putAttendance(teacher, [{ assignmentId: monitorAssignment, status: "present" }]).expect(
        200,
      );

      const [entry] = await entriesOf(lessonId);
      expect(await historyOf(entry.id)).toEqual([
        {
          type: "created",
          actor_id: teacher.id,
          from_status: null,
          to_status: "pending",
          from_minutes: null,
          to_minutes: 90,
        },
        {
          type: "approved",
          actor_id: teacher.id,
          from_status: "pending",
          to_status: "approved",
          from_minutes: 90,
          to_minutes: 90,
        },
      ]);
      expect(events.map((event) => event.action)).toEqual([
        AuditableAction.HOUR_ENTRY_CREATED,
        AuditableAction.HOUR_ENTRY_APPROVED,
        AuditableAction.MEMBER_ATTENDANCE_CONFIRMED,
      ]);
      expect(events[2]).toMatchObject({
        actorId: teacher.id,
        targetType: "member_attendance",
        after: { personId: monitor.id, status: "present", hourEntryId: entry.id },
      });
    });

    it("does not let the monitor remove the lesson hours of his presence: 409 ATTENDANCE_ENTRY_NOT_REMOVABLE", async () => {
      await putAttendance(teacher, [{ assignmentId: monitorAssignment, status: "present" }]).expect(
        200,
      );
      const [entry] = await entriesOf(lessonId);

      const res = await request(app.getHttpServer())
        .delete(`/me/hour-entries/${entry.id}`)
        .set("Cookie", monitor.cookie)
        .expect(409);

      expect(res.body).toMatchObject({ error: "ATTENDANCE_ENTRY_NOT_REMOVABLE" });
      expect(await activeEntriesOf(lessonId)).toEqual([expect.objectContaining({ id: entry.id })]);
      expect((await historyOf(entry.id)).map((row) => row.type)).toEqual(["created", "approved"]);
    });

    it("answers 403 SELF_ATTENDANCE_NOT_ALLOWED to the teacher confirming himself and to a coordinator assigned as monitor confirming herself, writing nothing", async () => {
      const own = await putAttendance(teacher, [
        { assignmentId: monitorAssignment, status: "present" },
        { assignmentId: teacherAssignment, status: "present" },
      ]).expect(403);
      expect(own.body).toMatchObject({ error: "SELF_ATTENDANCE_NOT_ALLOWED" });

      const coordinatorAssignment = await confirmedAssignment(lessonId, coordinator, "monitor");
      const coordination = await putAttendance(coordinator, [
        { assignmentId: coordinatorAssignment, status: "present" },
      ]).expect(403);
      expect(coordination.body).toMatchObject({ error: "SELF_ATTENDANCE_NOT_ALLOWED" });

      expect(await attendanceRows()).toEqual([]);
      expect(await entriesOf(lessonId)).toEqual([]);
    });

    it("answers 403 FORBIDDEN_SCOPE to a monitor confirming another monitor", async () => {
      const res = await putAttendance(monitor, [
        { assignmentId: otherMonitorAssignment, status: "present" },
      ]).expect(403);

      expect(res.body).toMatchObject({ error: "FORBIDDEN_SCOPE" });
      expect(await attendanceRows()).toEqual([]);
    });

    it("lets a director confirm the teacher", async () => {
      const res = await putAttendance(director, [
        { assignmentId: teacherAssignment, status: "present" },
      ]).expect(200);

      expect(itemOf(res.body as MemberAttendanceBody[], teacherAssignment)).toMatchObject({
        status: "present",
        confirmedBy: { id: director.id },
      });
      expect(await activeEntriesOf(lessonId)).toEqual([
        expect.objectContaining({ person_id: teacher.id, reviewed_by_id: director.id }),
      ]);
    });

    it("lets coordination correct a presence to absent: the hours are reversed, with a reversed row in their history, and leave the bank of the member", async () => {
      await putAttendance(teacher, [{ assignmentId: monitorAssignment, status: "present" }]).expect(
        200,
      );
      const [entry] = await entriesOf(lessonId);

      const res = await putAttendance(coordinator, [
        { assignmentId: monitorAssignment, status: "absent" },
      ]).expect(200);

      expect(itemOf(res.body as MemberAttendanceBody[], monitorAssignment)).toMatchObject({
        status: "absent",
        confirmedBy: { id: coordinator.id },
        hourEntryId: null,
      });
      expect((await entriesOf(lessonId))[0].deleted_at).toBeInstanceOf(Date);
      expect((await historyOf(entry.id)).at(-1)).toEqual({
        type: "reversed",
        actor_id: coordinator.id,
        from_status: "approved",
        to_status: null,
        from_minutes: 90,
        to_minutes: null,
      });
      const summary = await request(app.getHttpServer())
        .get("/me/hours/summary")
        .set("Cookie", monitor.cookie)
        .expect(200);
      expect(summary.body).toMatchObject({ bankMinutes: 0 });
    });

    it("answers 403 FORBIDDEN to the teacher who tries to correct a signed presence", async () => {
      await putAttendance(teacher, [{ assignmentId: monitorAssignment, status: "present" }]).expect(
        200,
      );

      const res = await putAttendance(teacher, [
        { assignmentId: monitorAssignment, status: "absent" },
      ]).expect(403);

      expect(res.body).toMatchObject({ error: "FORBIDDEN" });
      expect(await activeEntriesOf(lessonId)).toHaveLength(1);
      expect(await attendanceRows()).toEqual([
        expect.objectContaining({ status: "present", confirmed_by_id: teacher.id }),
      ]);
    });

    it("PUT present twice writes one presence and one hour entry, and the second call emits nothing", async () => {
      const body = [{ assignmentId: monitorAssignment, status: "present" }];
      await putAttendance(teacher, body).expect(200);
      const events = collectEvents();

      await putAttendance(teacher, body).expect(200);

      expect(await attendanceRows()).toHaveLength(1);
      expect(await entriesOf(lessonId)).toHaveLength(1);
      expect(events).toEqual([]);
    });

    it("present, absent and present again leave one active hour entry, and the reversed one keeps its history", async () => {
      const set = (status: string) =>
        putAttendance(coordinator, [{ assignmentId: monitorAssignment, status }]).expect(200);
      await set("present");
      await set("absent");
      const res = await set("present");

      const entries = await entriesOf(lessonId);
      expect(entries).toHaveLength(2);
      const [reversed, active] = entries;
      expect(reversed.deleted_at).toBeInstanceOf(Date);
      expect(active.deleted_at).toBeNull();
      expect((await historyOf(reversed.id)).map((row) => row.type)).toEqual([
        "created",
        "approved",
        "reversed",
      ]);
      expect(itemOf(res.body as MemberAttendanceBody[], monitorAssignment).hourEntryId).toBe(
        active.id,
      );
    });

    it("two PUT present at the same time end with one presence and one hour entry", async () => {
      const body = [{ assignmentId: monitorAssignment, status: "present" }];

      const [first, second] = await Promise.all([
        putAttendance(teacher, body),
        putAttendance(coordinator, body),
      ]);

      expect([first.status, second.status]).toEqual([200, 200]);
      expect(await attendanceRows()).toHaveLength(1);
      expect(await entriesOf(lessonId)).toHaveLength(1);
    });

    it("answers 400 ASSIGNMENT_NOT_CONFIRMED with the positions of a pending, a cancelled and another lesson's assignment, and writes nothing of the batch", async () => {
      const outsider = await createActor("Outsider", Role.MEMBER, tech);
      const pending = await insertAssignment(dataSource, {
        lessonId,
        personId: outsider.id,
        createdById: coordinator.id,
      });
      const cancelled = await insertAssignment(dataSource, {
        lessonId,
        personId: outsider.id,
        createdById: coordinator.id,
        status: "cancelled",
        cancelledById: coordinator.id,
        cancelledAt: new Date("2026-03-09T13:00:00.000Z"),
      });
      const otherLesson = await createLesson({ date: "2026-03-17" });
      const ofAnotherLesson = await confirmedAssignment(otherLesson, outsider, "monitor");

      const res = await putAttendance(coordinator, [
        { assignmentId: monitorAssignment, status: "present" },
        { assignmentId: pending, status: "present" },
        { assignmentId: cancelled, status: "present" },
        { assignmentId: ofAnotherLesson, status: "present" },
      ]).expect(400);

      expect(res.body).toMatchObject({ error: "ASSIGNMENT_NOT_CONFIRMED" });
      expect(
        (res.body as { details: Array<{ field: string }> }).details.map((d) => d.field),
      ).toEqual(["entries.1.assignmentId", "entries.2.assignmentId", "entries.3.assignmentId"]);
      expect(await attendanceRows()).toEqual([]);
      expect(await entriesOf(lessonId)).toEqual([]);
    });

    it("rolls back the whole batch when a write fails midway: no presence, no hour entry and no history of the entry written before, and no event", async () => {
      // An active attendance entry of the other monitor in this lesson, written straight to the
      // table: her recordPresence, the second of the batch, violates
      // uq_hour_entries_lesson_id_person_id_attendance after the monitor's hours were written.
      const seeded = await insertAttendanceHourEntry(dataSource, {
        personId: otherMonitor.id,
        createdById: coordinator.id,
        lessonId,
        classId,
      });
      const events = collectEvents();

      const res = await putAttendance(coordinator, [
        { assignmentId: monitorAssignment, status: "present" },
        { assignmentId: otherMonitorAssignment, status: "present" },
      ]).expect(500);

      expect(res.body).toMatchObject({ error: "INTERNAL_SERVER_ERROR" });
      expect(await attendanceRows()).toEqual([]);
      expect((await entriesOf(lessonId)).map((row) => row.id)).toEqual([seeded]);
      const history: unknown[] = await dataSource.query(
        `SELECT e.id FROM hour_entry_events e
           JOIN hour_entries h ON h.id = e.hour_entry_id
          WHERE h.lesson_id = $1`,
        [lessonId],
      );
      expect(history).toEqual([]);
      expect(events).toEqual([]);
    });

    it("answers 400 DUPLICATE_ASSIGNMENT for the same assignment twice, in any letter case", async () => {
      const res = await putAttendance(coordinator, [
        { assignmentId: monitorAssignment, status: "present" },
        { assignmentId: monitorAssignment.toUpperCase(), status: "absent" },
      ]).expect(400);

      expect(res.body).toMatchObject({
        error: "DUPLICATE_ASSIGNMENT",
        details: [{ field: "entries.1.assignmentId" }],
      });
      expect(await attendanceRows()).toEqual([]);
    });

    it("answers 409 LESSON_IN_FUTURE for a lesson after today", async () => {
      const tomorrow = todayInAppTimeZone(new Date(Date.now() + 86_400_000));
      const future = await insertLesson(dataSource, {
        classId,
        createdById: coordinator.id,
        date: tomorrow,
      });
      const assignment = await confirmedAssignment(future.id, monitor, "monitor");

      const res = await putAttendance(
        coordinator,
        [{ assignmentId: assignment, status: "absent" }],
        future.id,
      ).expect(409);

      expect(res.body).toMatchObject({ error: "LESSON_IN_FUTURE" });
      expect(await attendanceRows()).toEqual([]);
    });

    it("after the lesson is cancelled answers 409 LESSON_CANCELLED, lists nobody (its assignments were cancelled, GUS-179) and keeps the signed presences", async () => {
      await putAttendance(teacher, [
        { assignmentId: monitorAssignment, status: "present" },
        { assignmentId: otherMonitorAssignment, status: "absent" },
      ]).expect(200);

      await request(app.getHttpServer())
        .patch(`/lessons/${lessonId}/cancel`)
        .set("Cookie", coordinator.cookie)
        .send({ reason: "Feriado municipal." })
        .expect(200);
      // The listener of lesson.cancelled runs after the response: wait for the reversal.
      await waitFor(async () => (await activeEntriesOf(lessonId)).length === 0);

      const res = await putAttendance(coordinator, [
        { assignmentId: teacherAssignment, status: "present" },
      ]).expect(409);
      expect(res.body).toMatchObject({ error: "LESSON_CANCELLED" });

      // The list is the confirmed staff of the lesson, and cancelling the lesson cancelled it.
      expect((await getAttendance(coordinator).expect(200)).body).toEqual([]);
      // The presences that were signed stay, with the hour entry that was reversed.
      const [entry] = await entriesOf(lessonId);
      expect(await attendanceRows()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            assignment_id: monitorAssignment,
            status: "present",
            hour_entry_id: entry.id,
          }),
          expect.objectContaining({ assignment_id: otherMonitorAssignment, status: "absent" }),
        ]),
      );
      expect((await historyOf(entry.id)).at(-1)).toMatchObject({
        type: "reversed",
        actor_id: coordinator.id,
      });
    });

    it("answers 404 LESSON_NOT_FOUND for an unknown and a malformed lesson id", async () => {
      for (const id of [UNKNOWN_ID, "not-a-uuid"]) {
        const put = await putAttendance(
          coordinator,
          [{ assignmentId: monitorAssignment, status: "present" }],
          id,
        ).expect(404);
        expect(put.body).toMatchObject({ error: "LESSON_NOT_FOUND" });

        const get = await getAttendance(coordinator, id).expect(404);
        expect(get.body).toMatchObject({ error: "LESSON_NOT_FOUND" });
      }
    });
  });

  // ---------------------------------------------------------------------------
  // GET /lessons/:id/attendance/members
  // ---------------------------------------------------------------------------

  describe("GET /lessons/:id/attendance/members", () => {
    it("lists the confirmed staff of the lesson, the teacher first, an unsigned one as null, to every profile", async () => {
      await putAttendance(teacher, [{ assignmentId: monitorAssignment, status: "present" }]).expect(
        200,
      );

      for (const actor of [monitor, teacher, director, coordinator]) {
        const list = (await getAttendance(actor).expect(200)).body as MemberAttendanceBody[];

        expect(list.map((item) => item.assignmentId)).toEqual([
          teacherAssignment,
          monitorAssignment,
          otherMonitorAssignment,
        ]);
        expect(list[0]).toEqual({
          assignmentId: teacherAssignment,
          attendanceId: null,
          person: { id: teacher.id, name: "Teacher" },
          role: "teacher",
          status: null,
          confirmedBy: null,
          confirmedAt: null,
          hourEntryId: null,
          justified: false,
          justification: null,
          corrections: [],
        });
        expect(list[1]).toMatchObject({
          attendanceId: await attendanceIdOf(monitor.id),
          status: "present",
          confirmedBy: { id: teacher.id },
          justified: false,
          justification: null,
          corrections: [],
        });
      }
    });
  });

  // ---------------------------------------------------------------------------
  // GET /members/:id/attendance
  // ---------------------------------------------------------------------------

  describe("GET /members/:id/attendance", () => {
    it("GET /members/:id/attendance: coordination reads the presences and absences with the totals, without the cancelled lessons", async () => {
      const laterLesson = await createLesson({ date: "2026-03-17" });
      const cancelledLesson = await createLesson({ date: "2026-03-24" });
      const laterAssignment = await confirmedAssignment(laterLesson, monitor, "monitor");
      const cancelledAssignment = await confirmedAssignment(cancelledLesson, monitor, "monitor");
      await putAttendance(teacher, [{ assignmentId: monitorAssignment, status: "present" }]).expect(
        200,
      );
      await putAttendance(
        coordinator,
        [{ assignmentId: laterAssignment, status: "absent" }],
        laterLesson,
      ).expect(200);
      await putAttendance(
        coordinator,
        [{ assignmentId: cancelledAssignment, status: "absent" }],
        cancelledLesson,
      ).expect(200);
      await request(app.getHttpServer())
        .patch(`/lessons/${cancelledLesson}/cancel`)
        .set("Cookie", coordinator.cookie)
        .send({ reason: "Feriado municipal." })
        .expect(200);

      const res = await getHistory(coordinator, monitor.id).expect(200);

      expect(res.body).toEqual({
        totals: { present: 1, absent: 1, justifiedAbsences: 0, scheduleConflicts: 0 },
        items: [
          {
            attendanceId: await attendanceIdOf(monitor.id, laterLesson),
            lesson: {
              id: laterLesson,
              title: "Teclado, mouse e janelas",
              date: "2026-03-17",
              startTime: "14:00",
              endTime: "15:30",
            },
            status: "absent",
            confirmedAt: expect.any(String),
            justified: false,
            justification: null,
            corrections: [],
          },
          {
            attendanceId: await attendanceIdOf(monitor.id),
            lesson: {
              id: lessonId,
              title: "Teclado, mouse e janelas",
              date: "2026-03-10",
              startTime: "14:00",
              endTime: "15:30",
            },
            status: "present",
            confirmedAt: expect.any(String),
            justified: false,
            justification: null,
            corrections: [],
          },
        ],
      });
      // The director of the department of the member reads it too.
      await getHistory(director, monitor.id).expect(200);
    });

    /** The day `days` from today in America/Sao_Paulo. */
    function dayFromToday(days: number): string {
      return todayInAppTimeZone(new Date(Date.now() + days * 86_400_000));
    }

    /** A lesson of the class of the scenery on `date`, from `startTime` to `endTime`. */
    async function lessonAt(
      date: string,
      startTime: string,
      endTime: string,
      values: Record<string, unknown> = {},
    ): Promise<string> {
      const lesson = await insertLesson(dataSource, {
        classId,
        createdById: coordinator.id,
        date,
        startTime,
        endTime,
        ...values,
      });
      return lesson.id;
    }

    /**
     * The confirmed assignments of the monitor in lessons a week from today: A 14:00-15:30, B
     * 15:00-16:00 (over A) and C 14:15-14:45 (inside A, and it ends before B starts) are the two
     * conflicts. What does not count: D 16:00-17:00 (it starts when B ends), E with the times of A
     * on the next day, two lessons over each other a week ago, a cancelled lesson over A, a pending
     * and a cancelled assignment over A, and the confirmed assignments of another member over A.
     */
    async function monitorWithTwoConflicts(): Promise<void> {
      const day = dayFromToday(7);
      for (const [startTime, endTime] of [
        ["14:00", "15:30"],
        ["15:00", "16:00"],
        ["14:15", "14:45"],
        ["16:00", "17:00"],
      ]) {
        await confirmedAssignment(await lessonAt(day, startTime, endTime), monitor, "monitor");
      }
      await confirmedAssignment(
        await lessonAt(dayFromToday(8), "14:00", "15:30"),
        monitor,
        "monitor",
      );
      for (const [startTime, endTime] of [
        ["14:00", "15:30"],
        ["15:00", "16:00"],
      ]) {
        await confirmedAssignment(
          await lessonAt(dayFromToday(-7), startTime, endTime),
          monitor,
          "monitor",
        );
      }
      await confirmedAssignment(
        await lessonAt(day, "14:00", "15:30", { status: "cancelled" }),
        monitor,
        "monitor",
      );
      await insertAssignment(dataSource, {
        lessonId: await lessonAt(day, "14:30", "15:30"),
        personId: monitor.id,
        createdById: coordinator.id,
        status: "pending",
      });
      await insertAssignment(dataSource, {
        lessonId: await lessonAt(day, "14:30", "15:30"),
        personId: monitor.id,
        createdById: coordinator.id,
        status: "cancelled",
        cancelledById: coordinator.id,
        cancelledAt: new Date(),
      });
      for (const [startTime, endTime] of [
        ["14:00", "15:30"],
        ["14:30", "15:30"],
      ]) {
        await confirmedAssignment(await lessonAt(day, startTime, endTime), otherMonitor, "monitor");
      }
    }

    it("CA4: totals.scheduleConflicts counts the overlapping pairs of the confirmed assignments from today on", async () => {
      await monitorWithTwoConflicts();
      await putAttendance(teacher, [{ assignmentId: monitorAssignment, status: "present" }]).expect(
        200,
      );

      const res = await getHistory(coordinator, monitor.id).expect(200);

      expect(res.body.totals).toEqual({
        present: 1,
        absent: 0,
        justifiedAbsences: 0,
        scheduleConflicts: 2,
      });
      // Not limited to the items: the lessons of the conflicts have no attendance.
      expect(res.body.items).toHaveLength(1);
      expect((await getHistory(director, otherMonitor.id).expect(200)).body.totals).toMatchObject({
        scheduleConflicts: 1,
      });
    });

    it("counts the conflicts of a member with no attendance yet", async () => {
      await monitorWithTwoConflicts();

      const res = await getHistory(coordinator, monitor.id).expect(200);

      expect(res.body).toEqual({
        totals: { present: 0, absent: 0, justifiedAbsences: 0, scheduleConflicts: 2 },
        items: [],
      });
    });

    it("GET /members/:id/attendance answers 403 FORBIDDEN to a member, 403 FORBIDDEN_SCOPE to a director of another department and 404 MEMBER_NOT_FOUND before the scope", async () => {
      const asMember = await getHistory(teacher, monitor.id).expect(403);
      expect(asMember.body).toMatchObject({ error: "FORBIDDEN" });

      const outside = await getHistory(directorComms, monitor.id).expect(403);
      expect(outside.body).toMatchObject({ error: "FORBIDDEN_SCOPE" });

      for (const id of [UNKNOWN_ID, "not-a-uuid"]) {
        const missing = await getHistory(directorComms, id).expect(404);
        expect(missing.body).toMatchObject({ error: "MEMBER_NOT_FOUND" });
      }
    });
  });

  // ---------------------------------------------------------------------------
  // The reason of a correction (GUS-180)
  // ---------------------------------------------------------------------------

  describe("the reason of a correction", () => {
    const REASON = "Marcado por engano: o monitor não veio.";

    /** The teacher signs the monitor present; the events are collected from then on. */
    async function monitorSignedPresent(): Promise<AuditableActionEvent[]> {
      await putAttendance(teacher, [{ assignmentId: monitorAssignment, status: "present" }]).expect(
        200,
      );
      return collectEvents();
    }

    it("CA1: coordination corrects present to absent without a reason: the same answer and hours as before, plus one correction with reason null", async () => {
      const events = await monitorSignedPresent();
      const [entry] = await entriesOf(lessonId);

      const res = await putAttendance(coordinator, [
        { assignmentId: monitorAssignment, status: "absent" },
      ]).expect(200);

      // What a correction did before the reason existed: the same answer, the hours reversed and
      // the same events.
      const item = itemOf(res.body as MemberAttendanceBody[], monitorAssignment);
      expect(item).toMatchObject({
        status: "absent",
        confirmedBy: { id: coordinator.id },
        hourEntryId: null,
      });
      expect((await entriesOf(lessonId))[0].deleted_at).toBeInstanceOf(Date);
      expect((await historyOf(entry.id)).at(-1)).toMatchObject({
        type: "reversed",
        actor_id: coordinator.id,
      });
      expect(events.map((event) => event.action)).toEqual([
        AuditableAction.HOUR_ENTRY_REVERSED,
        AuditableAction.MEMBER_ATTENDANCE_CORRECTED,
      ]);

      // Plus the history of the correction, with no reason.
      expect(await correctionRows()).toEqual([
        {
          id: expect.any(String),
          member_attendance_id: await attendanceIdOf(monitor.id),
          from_status: "present",
          to_status: "absent",
          reason: null,
          corrected_by_id: coordinator.id,
          created_at: expect.any(Date),
        },
      ]);
      expect(item.corrections).toEqual([
        {
          id: expect.any(String),
          fromStatus: "present",
          toStatus: "absent",
          reason: null,
          correctedBy: { id: coordinator.id, name: "Coordinator" },
          correctedAt: expect.any(String),
        },
      ]);
      expect(events[1].after).toMatchObject({ correctionId: item.corrections[0].id });
    });

    it("CA2: with a reason, coordination corrects present to absent: one row with from, to, the trimmed reason, who and when; the PUT, the list of the lesson and the history show it; the event carries the correctionId and never the reason", async () => {
      const events = await monitorSignedPresent();

      const res = await putAttendance(coordinator, [
        { assignmentId: monitorAssignment, status: "absent", reason: `  ${REASON}  ` },
      ]).expect(200);

      const attendanceId = await attendanceIdOf(monitor.id);
      const [correction] = await correctionRows();
      expect(correction).toEqual({
        id: expect.any(String),
        member_attendance_id: attendanceId,
        from_status: "present",
        to_status: "absent",
        reason: REASON,
        corrected_by_id: coordinator.id,
        created_at: expect.any(Date),
      });
      // "When" is the instant of the call: the same one the row of the attendance was stamped with.
      const signed: Array<{ confirmed_at: Date }> = await dataSource.query(
        `SELECT confirmed_at FROM member_attendance WHERE id = $1`,
        [attendanceId],
      );
      expect(correction.created_at).toEqual(signed[0].confirmed_at);

      const shown = [
        {
          id: correction.id,
          fromStatus: "present",
          toStatus: "absent",
          reason: REASON,
          correctedBy: { id: coordinator.id, name: "Coordinator" },
          correctedAt: correction.created_at.toISOString(),
        },
      ];
      expect(itemOf(res.body as MemberAttendanceBody[], monitorAssignment).corrections).toEqual(
        shown,
      );
      const list = (await getAttendance(coordinator).expect(200)).body as MemberAttendanceBody[];
      expect(itemOf(list, monitorAssignment).corrections).toEqual(shown);
      const history = await getHistory(coordinator, monitor.id).expect(200);
      expect(history.body.items[0].corrections).toEqual(shown);

      const corrected = events.filter(
        (event) => event.action === AuditableAction.MEMBER_ATTENDANCE_CORRECTED,
      );
      expect(corrected).toHaveLength(1);
      expect(corrected[0].after).toMatchObject({ status: "absent", correctionId: correction.id });
      expect(JSON.stringify(events)).not.toContain(REASON);
    });

    it("keeps the reason per entry in a batch of corrections, and none for the entry that has none", async () => {
      await putAttendance(coordinator, [
        { assignmentId: teacherAssignment, status: "present" },
        { assignmentId: monitorAssignment, status: "present" },
        { assignmentId: otherMonitorAssignment, status: "present" },
      ]).expect(200);

      const res = await putAttendance(coordinator, [
        { assignmentId: monitorAssignment, status: "absent", reason: "Faltou por doença." },
        { assignmentId: otherMonitorAssignment, status: "absent" },
        {
          assignmentId: teacherAssignment,
          status: "absent",
          reason: "Aula dada por outra pessoa.",
        },
      ]).expect(200);

      const body = res.body as MemberAttendanceBody[];
      const reasonsOf = (assignmentId: string) =>
        itemOf(body, assignmentId).corrections.map((correction) => correction.reason);
      expect(reasonsOf(monitorAssignment)).toEqual(["Faltou por doença."]);
      expect(reasonsOf(otherMonitorAssignment)).toEqual([null]);
      expect(reasonsOf(teacherAssignment)).toEqual(["Aula dada por outra pessoa."]);
      expect(await correctionRows()).toHaveLength(3);
    });

    it("records a blank reason as null, not as an empty text the CHECK would refuse", async () => {
      await monitorSignedPresent();

      await putAttendance(coordinator, [
        { assignmentId: monitorAssignment, status: "absent", reason: "   " },
      ]).expect(200);

      expect(await correctionRows()).toEqual([expect.objectContaining({ reason: null })]);
    });

    it("ignores the reason of a first signature: no correction row, and the answer has no corrections", async () => {
      const res = await putAttendance(coordinator, [
        { assignmentId: monitorAssignment, status: "absent", reason: "Isto é ignorado." },
      ]).expect(200);

      expect(itemOf(res.body as MemberAttendanceBody[], monitorAssignment)).toMatchObject({
        status: "absent",
        corrections: [],
      });
      expect(await correctionRows()).toEqual([]);
    });

    it("a correction to the same status with a reason is a no-op: no row, no hours and no event", async () => {
      await putAttendance(coordinator, [
        { assignmentId: monitorAssignment, status: "present" },
      ]).expect(200);
      const events = collectEvents();

      const res = await putAttendance(coordinator, [
        { assignmentId: monitorAssignment, status: "present", reason: "Isto é ignorado." },
      ]).expect(200);

      expect(itemOf(res.body as MemberAttendanceBody[], monitorAssignment).corrections).toEqual([]);
      expect(await correctionRows()).toEqual([]);
      expect(await entriesOf(lessonId)).toHaveLength(1);
      expect(events).toEqual([]);
    });

    it("answers 400 VALIDATION_FAILED on entries.<i>.reason for 501 characters and for a value that is not a string, and writes nothing", async () => {
      const fieldsOf = (body: unknown): string[] =>
        (body as { details: Array<{ field: string }> }).details.map((detail) => detail.field);

      const tooLong = await putAttendance(coordinator, [
        { assignmentId: monitorAssignment, status: "present", reason: "x".repeat(501) },
      ]).expect(400);
      expect(tooLong.body).toMatchObject({ error: "VALIDATION_FAILED" });
      expect(fieldsOf(tooLong.body)).toEqual(["entries.0.reason"]);

      const notAString = await putAttendance(coordinator, [
        { assignmentId: monitorAssignment, status: "present" },
        { assignmentId: otherMonitorAssignment, status: "absent", reason: 42 },
      ]).expect(400);
      expect(notAString.body).toMatchObject({ error: "VALIDATION_FAILED" });
      expect(fieldsOf(notAString.body)).toEqual(["entries.1.reason"]);

      expect(await attendanceRows()).toEqual([]);
      expect(await correctionRows()).toEqual([]);
      expect(await entriesOf(lessonId)).toEqual([]);
    });

    it("answers 403 FORBIDDEN to the teacher who corrects with a reason, and records no correction", async () => {
      await monitorSignedPresent();

      const res = await putAttendance(teacher, [
        { assignmentId: monitorAssignment, status: "absent", reason: REASON },
      ]).expect(403);

      expect(res.body).toMatchObject({ error: "FORBIDDEN" });
      expect(await correctionRows()).toEqual([]);
      expect(await attendanceRows()).toEqual([expect.objectContaining({ status: "present" })]);
    });

    it("keeps the history of two corrections of the same attendance, the oldest first, each with its own reason and author", async () => {
      await monitorSignedPresent();
      await putAttendance(coordinator, [
        { assignmentId: monitorAssignment, status: "absent", reason: "Faltou por doença." },
      ]).expect(200);

      const res = await putAttendance(director, [
        {
          assignmentId: monitorAssignment,
          status: "present",
          reason: "Trouxe o atestado de presença.",
        },
      ]).expect(200);

      const { corrections } = itemOf(res.body as MemberAttendanceBody[], monitorAssignment);
      expect(
        corrections.map((correction) => [
          correction.fromStatus,
          correction.toStatus,
          correction.reason,
          correction.correctedBy?.id,
        ]),
      ).toEqual([
        ["present", "absent", "Faltou por doença.", coordinator.id],
        ["absent", "present", "Trouxe o atestado de presença.", director.id],
      ]);
      expect(await correctionRows()).toHaveLength(2);
    });

    it("shows the reason to a director and to coordination, and null to the teacher of the lesson and to the member herself, in the list and in the answer of the PUT", async () => {
      await monitorSignedPresent();
      await putAttendance(coordinator, [
        { assignmentId: monitorAssignment, status: "absent", reason: REASON },
      ]).expect(200);

      for (const [actor, expected] of [
        [coordinator, REASON],
        [director, REASON],
        [directorComms, REASON],
        [teacher, null],
        [monitor, null],
      ] as const) {
        const list = (await getAttendance(actor).expect(200)).body as MemberAttendanceBody[];

        // Only the reason is hidden: what happened, who did it and when is shown to every profile.
        expect(itemOf(list, monitorAssignment).corrections).toEqual([
          {
            id: expect.any(String),
            fromStatus: "present",
            toStatus: "absent",
            reason: expected,
            correctedBy: { id: coordinator.id, name: "Coordinator" },
            correctedAt: expect.any(String),
          },
        ]);
      }

      // The answer of a PUT is read with the same rule: the teacher signs but does not correct.
      const asTeacher = await putAttendance(teacher, [
        { assignmentId: monitorAssignment, status: "absent" },
      ]).expect(200);
      expect(
        itemOf(asTeacher.body as MemberAttendanceBody[], monitorAssignment).corrections.map(
          (correction) => correction.reason,
        ),
      ).toEqual([null]);
    });

    it("GET /members/:id/attendance shows the corrections of each item with the reason to coordination and to the director of the department", async () => {
      await monitorSignedPresent();
      await putAttendance(coordinator, [
        { assignmentId: monitorAssignment, status: "absent", reason: REASON },
      ]).expect(200);
      const [correction] = await correctionRows();

      for (const actor of [coordinator, director]) {
        const res = await getHistory(actor, monitor.id).expect(200);

        expect(res.body.items).toHaveLength(1);
        expect(res.body.items[0]).toMatchObject({
          status: "absent",
          corrections: [
            {
              id: correction.id,
              fromStatus: "present",
              toStatus: "absent",
              reason: REASON,
              correctedBy: { id: coordinator.id, name: "Coordinator" },
              correctedAt: correction.created_at.toISOString(),
            },
          ],
        });
      }
    });
  });

  // ---------------------------------------------------------------------------
  // PATCH /member-attendance/:id/justify (GUS-200)
  // ---------------------------------------------------------------------------

  describe("PATCH /member-attendance/:id/justify (GUS-200)", () => {
    const NOTE = "Consulta médica marcada.";

    function justify(actor: Actor, id: string, body: Record<string, unknown>) {
      return request(app.getHttpServer())
        .patch(`/member-attendance/${id}/justify`)
        .set("Cookie", actor.cookie)
        .send(body);
    }

    /** The teacher signs the monitor absent; answers the id of the attendance of the monitor. */
    async function monitorSignedAbsent(): Promise<string> {
      await putAttendance(teacher, [{ assignmentId: monitorAssignment, status: "absent" }]).expect(
        200,
      );
      return attendanceIdOf(monitor.id);
    }

    /** The justification columns of the attendance row, as the table has them. */
    async function justificationColumnsOf(id: string): Promise<Record<string, unknown>> {
      const rows: Array<Record<string, unknown>> = await dataSource.query(
        `SELECT status, justification_reason, justification_note, justified_by_id, justified_at,
                confirmed_by_id
           FROM member_attendance WHERE id = $1`,
        [id],
      );
      return rows[0];
    }

    function historyItemOf(body: { items: HistoryItemBody[] }, attendanceId: string) {
      const item = body.items.find((candidate) => candidate.attendanceId === attendanceId);
      if (item === undefined)
        throw new Error(`The attendance ${attendanceId} is not in the history.`);
      return item;
    }

    it("CA2: coordination justifies an absence of a monitor; the history counts it in totals.justifiedAbsences and still in absent, and no hour entry is created", async () => {
      const attendanceId = await monitorSignedAbsent();
      // Another absence of the monitor, not justified: absent counts both, justifiedAbsences one.
      const laterLesson = await createLesson({ date: "2026-03-17" });
      const laterAssignment = await confirmedAssignment(laterLesson, monitor, "monitor");
      await putAttendance(
        coordinator,
        [{ assignmentId: laterAssignment, status: "absent" }],
        laterLesson,
      ).expect(200);
      const events = collectEvents();

      const res = await justify(coordinator, attendanceId, {
        reason: "health",
        note: `  ${NOTE}  `,
      }).expect(200);

      const item = itemOf(res.body as MemberAttendanceBody[], monitorAssignment);
      expect(item).toMatchObject({
        attendanceId,
        status: "absent",
        hourEntryId: null,
        confirmedBy: { id: teacher.id, name: "Teacher" },
        justified: true,
        justification: {
          reason: "health",
          note: NOTE,
          justifiedBy: { id: coordinator.id, name: "Coordinator" },
          justifiedAt: expect.any(String),
        },
      });
      expect((res.body as MemberAttendanceBody[]).map((row) => row.assignmentId)).toEqual([
        teacherAssignment,
        monitorAssignment,
        otherMonitorAssignment,
      ]);

      const stored = await justificationColumnsOf(attendanceId);
      expect(stored).toMatchObject({
        status: "absent",
        justification_reason: "health",
        justification_note: NOTE,
        justified_by_id: coordinator.id,
        confirmed_by_id: teacher.id,
      });
      expect((stored.justified_at as Date).toISOString()).toBe(item.justification?.justifiedAt);
      expect(await entriesOf(lessonId)).toEqual([]);
      expect(await entriesOf(laterLesson)).toEqual([]);

      const history = (await getHistory(coordinator, monitor.id).expect(200)).body as {
        totals: Record<string, number>;
        items: HistoryItemBody[];
      };
      expect(history.totals).toEqual({
        present: 0,
        absent: 2,
        justifiedAbsences: 1,
        scheduleConflicts: 0,
      });
      expect(historyItemOf(history, attendanceId)).toMatchObject({
        status: "absent",
        justified: true,
        justification: { reason: "health", note: NOTE },
      });

      expect(events.map((event) => event.action)).toEqual([
        AuditableAction.MEMBER_ABSENCE_JUSTIFIED,
      ]);
      expect(events[0]).toMatchObject({
        actorId: coordinator.id,
        targetType: "member_attendance",
        targetId: attendanceId,
        before: { justified: false },
        after: {
          justified: true,
          changedFields: ["justificationReason", "justificationNote"],
        },
      });
      expect(JSON.stringify(events)).not.toContain(NOTE);
      expect(JSON.stringify(events)).not.toContain("health");
    });

    it("answers 403 FORBIDDEN to the teacher of the lesson, a member, before the id and the body are read, and writes nothing", async () => {
      const attendanceId = await monitorSignedAbsent();
      const events = collectEvents();

      for (const id of [attendanceId, "not-a-uuid"]) {
        const res = await justify(teacher, id, { reason: "other" }).expect(403);

        expect(res.body).toEqual({ statusCode: 403, error: "FORBIDDEN", message: "Forbidden" });
      }
      expect(await justificationColumnsOf(attendanceId)).toMatchObject({
        justification_reason: null,
      });
      expect(events).toEqual([]);
    });

    it("answers 403 SELF_ATTENDANCE_NOT_ALLOWED to a coordinator assigned and absent who justifies her own absence, in any letter case of the id", async () => {
      const coordinatorAssignment = await confirmedAssignment(lessonId, coordinator, "monitor");
      await putAttendance(director, [
        { assignmentId: coordinatorAssignment, status: "absent" },
      ]).expect(200);
      const attendanceId = await attendanceIdOf(coordinator.id);

      for (const id of [attendanceId, attendanceId.toUpperCase()]) {
        const res = await justify(coordinator, id, { reason: "health" }).expect(403);

        expect(res.body).toEqual({
          statusCode: 403,
          error: "SELF_ATTENDANCE_NOT_ALLOWED",
          message: "You cannot justify your own absence.",
        });
      }
      expect(await justificationColumnsOf(attendanceId)).toMatchObject({
        justification_reason: null,
      });

      // Somebody else may: the director.
      await justify(director, attendanceId, { reason: "health" }).expect(200);
    });

    it("answers 409 MEMBER_ATTENDANCE_NOT_ABSENT for a presence, and 409 LESSON_CANCELLED for an absence of a cancelled lesson", async () => {
      await putAttendance(teacher, [
        { assignmentId: monitorAssignment, status: "present" },
        { assignmentId: otherMonitorAssignment, status: "absent" },
      ]).expect(200);
      const presence = await attendanceIdOf(monitor.id);
      const absence = await attendanceIdOf(otherMonitor.id);

      const notAbsent = await justify(coordinator, presence, { reason: "health" }).expect(409);
      expect(notAbsent.body).toEqual({
        statusCode: 409,
        error: "MEMBER_ATTENDANCE_NOT_ABSENT",
        message: "Only an absence can be justified.",
      });

      await request(app.getHttpServer())
        .patch(`/lessons/${lessonId}/cancel`)
        .set("Cookie", coordinator.cookie)
        .send({ reason: "Feriado municipal." })
        .expect(200);
      for (const id of [absence, presence]) {
        const cancelled = await justify(coordinator, id, { reason: "health" }).expect(409);
        expect(cancelled.body).toEqual({
          statusCode: 409,
          error: "LESSON_CANCELLED",
          message: "Cancelled lessons do not take attendance.",
        });
      }
      expect(await justificationColumnsOf(absence)).toMatchObject({ justification_reason: null });
    });

    it("answers 404 MEMBER_ATTENDANCE_NOT_FOUND for an unknown and a malformed id", async () => {
      for (const id of [UNKNOWN_ID, "not-a-uuid"]) {
        const res = await justify(coordinator, id, { reason: "health" }).expect(404);

        expect(res.body).toEqual({
          statusCode: 404,
          error: "MEMBER_ATTENDANCE_NOT_FOUND",
          message: "Member attendance not found.",
        });
      }
    });

    it("answers 400 VALIDATION_FAILED for an invalid body before the 404 of a malformed id, and 404 for a malformed id with a valid body", async () => {
      const invalid = await justify(coordinator, "not-a-uuid", {
        reason: "sick",
        note: "x".repeat(501),
      }).expect(400);

      expect(invalid.body).toEqual({
        statusCode: 400,
        error: "VALIDATION_FAILED",
        message: "Bad request.",
        details: [
          {
            field: "reason",
            message: "reason must be one of the following values: health, other",
          },
          {
            field: "note",
            message: "note must be shorter than or equal to 500 characters",
          },
        ],
      });

      const valid = await justify(coordinator, "not-a-uuid", { reason: "health" }).expect(404);
      expect(valid.body).toEqual({
        statusCode: 404,
        error: "MEMBER_ATTENDANCE_NOT_FOUND",
        message: "Member attendance not found.",
      });
    });

    it("answers 400 VALIDATION_FAILED with the field for a reason outside the enum, a missing reason and a note of 501 characters, and writes nothing", async () => {
      const attendanceId = await monitorSignedAbsent();
      const fieldsOf = (body: { details?: Array<{ field: string }> }): string[] =>
        (body.details ?? []).map((detail) => detail.field).sort();

      for (const [body, fields] of [
        [{ reason: "sick" }, ["reason"]],
        [{ note: NOTE }, ["reason"]],
        [{ reason: "health", note: "x".repeat(501) }, ["note"]],
      ] as const) {
        const res = await justify(coordinator, attendanceId, body).expect(400);

        expect(res.body).toMatchObject({ statusCode: 400, error: "VALIDATION_FAILED" });
        expect(fieldsOf(res.body as { details?: Array<{ field: string }> })).toEqual(fields);
      }
      expect(await justificationColumnsOf(attendanceId)).toMatchObject({
        justification_reason: null,
      });
    });

    it("the same justification again changes nothing and emits nothing; replacing the note emits changedFields; omitting it clears it", async () => {
      const attendanceId = await monitorSignedAbsent();
      await justify(coordinator, attendanceId, { reason: "health", note: NOTE }).expect(200);
      const firstAt = (await justificationColumnsOf(attendanceId)).justified_at as Date;
      const events = collectEvents();

      await justify(director, attendanceId, { reason: "health", note: NOTE }).expect(200);
      expect(events).toEqual([]);
      expect(await justificationColumnsOf(attendanceId)).toMatchObject({
        justified_by_id: coordinator.id,
        justified_at: firstAt,
      });

      const replaced = await justify(director, attendanceId, {
        reason: "health",
        note: "Exame de rotina.",
      }).expect(200);
      expect(itemOf(replaced.body as MemberAttendanceBody[], monitorAssignment)).toMatchObject({
        justification: {
          note: "Exame de rotina.",
          justifiedBy: { id: director.id, name: "Director Tech" },
        },
      });
      expect(events.map((event) => [event.before, event.after.changedFields])).toEqual([
        [{ justified: true }, ["justificationNote"]],
      ]);

      await justify(director, attendanceId, { reason: "other" }).expect(200);
      expect(await justificationColumnsOf(attendanceId)).toMatchObject({
        justification_reason: "other",
        justification_note: null,
      });
      expect(events.at(-1)?.after.changedFields).toEqual([
        "justificationReason",
        "justificationNote",
      ]);
    });

    it("a correction to present clears the justification, and a correction back to absent does not restore it", async () => {
      const attendanceId = await monitorSignedAbsent();
      await justify(coordinator, attendanceId, { reason: "health", note: NOTE }).expect(200);
      const events = collectEvents();

      const present = await putAttendance(coordinator, [
        { assignmentId: monitorAssignment, status: "present" },
      ]).expect(200);
      expect(itemOf(present.body as MemberAttendanceBody[], monitorAssignment)).toMatchObject({
        status: "present",
        justified: false,
        justification: null,
      });
      expect(await justificationColumnsOf(attendanceId)).toMatchObject({
        status: "present",
        justification_reason: null,
        justification_note: null,
        justified_by_id: null,
        justified_at: null,
      });
      const corrected = events.find(
        (event) => event.action === AuditableAction.MEMBER_ATTENDANCE_CORRECTED,
      );
      expect([corrected?.before?.justified, corrected?.after.justified]).toEqual([true, false]);
      expect(JSON.stringify(events)).not.toContain(NOTE);

      expect((await getHistory(coordinator, monitor.id).expect(200)).body.totals).toMatchObject({
        present: 1,
        absent: 0,
        justifiedAbsences: 0,
      });

      const absent = await putAttendance(coordinator, [
        { assignmentId: monitorAssignment, status: "absent" },
      ]).expect(200);
      expect(itemOf(absent.body as MemberAttendanceBody[], monitorAssignment)).toMatchObject({
        status: "absent",
        justified: false,
        justification: null,
      });
      expect((await getHistory(coordinator, monitor.id).expect(200)).body.totals).toMatchObject({
        absent: 1,
        justifiedAbsences: 0,
      });
    });

    it("the teacher of the lesson reads the list with justified true and justification null; coordination and the director read the justification", async () => {
      const attendanceId = await monitorSignedAbsent();
      await justify(coordinator, attendanceId, { reason: "health", note: NOTE }).expect(200);

      for (const actor of [teacher, monitor]) {
        const list = (await getAttendance(actor).expect(200)).body as MemberAttendanceBody[];
        expect(itemOf(list, monitorAssignment)).toMatchObject({
          attendanceId,
          justified: true,
          justification: null,
        });
        expect(JSON.stringify(list)).not.toContain(NOTE);
      }
      for (const actor of [coordinator, director]) {
        const list = (await getAttendance(actor).expect(200)).body as MemberAttendanceBody[];
        expect(itemOf(list, monitorAssignment).justification).toMatchObject({ note: NOTE });
      }
    });

    it("a correction to present and a justification at the same time end without a 500, with a presence and no justification", async () => {
      const attendanceId = await monitorSignedAbsent();

      const [justified, corrected] = await Promise.all([
        justify(coordinator, attendanceId, { reason: "health", note: NOTE }),
        putAttendance(director, [{ assignmentId: monitorAssignment, status: "present" }]),
      ]);

      expect(corrected.status).toBe(200);
      expect([200, 409]).toContain(justified.status);
      if (justified.status === 409) {
        expect(justified.body).toEqual({
          statusCode: 409,
          error: "MEMBER_ATTENDANCE_NOT_ABSENT",
          message: "Only an absence can be justified.",
        });
      }
      expect(await justificationColumnsOf(attendanceId)).toMatchObject({
        status: "present",
        justification_reason: null,
        justification_note: null,
        justified_by_id: null,
        justified_at: null,
      });
      expect(await activeEntriesOf(lessonId)).toHaveLength(1);
    });

    it("answers 401 without a session", async () => {
      const attendanceId = await monitorSignedAbsent();

      await request(app.getHttpServer())
        .patch(`/member-attendance/${attendanceId}/justify`)
        .send({ reason: "health" })
        .expect(401);
    });
  });
});
