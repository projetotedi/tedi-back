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
import { AuthModule } from "@modules/auth/auth.module";
import { CourseCategory, CoursesService } from "@modules/catalog/services/courses.service";
import { ClassesService } from "@modules/classes/services/classes.service";
import { LessonsService, LessonSummary } from "@modules/lessons/services/lessons.service";
import {
  insertDepartment,
  insertMemberProfile,
} from "@modules/people/__tests__/fixtures/member-registration.fixture";
import { PeopleModule } from "@modules/people/people.module";
import { PeopleService } from "@modules/people/services/people.service";
import { Role } from "@shared/enums/role.enum";
import {
  AUDITABLE_ACTION_EVENT,
  AuditableAction,
  AuditableActionEvent,
} from "@shared/events/auditable-action.event";
import { HttpExceptionFilter } from "@shared/filters/http-exception.filter";
import { buildValidationPipe } from "@shared/filters/validation-pipe.factory";
import { HoursModule } from "../hours.module";
import { LessonHoursService } from "../services/lesson-hours.service";
import { entryRow, eventsOf, hourEntryBody } from "./fixtures/hour-entries.fixture";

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

process.env.JWT_SECRET = "e2e-hour-entries-review-secret";

const SESSION_COOKIE_NAME = "tedi_session";

const UNKNOWN_ID = "01999a3e-0000-7000-8000-000000000000";
const JUSTIFICATION = "A reunião durou duas horas, conforme a ata.";
const REASON = "Atividade fora do projeto.";
const REVISION = "A ata mostra que a reunião durou três horas.";

interface Actor {
  id: string;
  cookie: string;
}

interface FieldError {
  field: string;
  message: string;
}

interface HourEntryBody {
  id: string;
  personId: string;
  status: string;
  declaredMinutes: number;
  validatedMinutes: number | null;
  reviewNote: string | null;
  reviewedById: string | null;
  reviewedAt: string | null;
}

interface QueueItem {
  id: string;
  personId: string;
  status: string;
  date: string;
  member: { id: string; name: string; department: { id: string; name: string } | null } | null;
}

interface QueuePage {
  data: QueueItem[];
  total: number;
  page: number;
  limit: number;
}

interface HistoryItem {
  id: string;
  hourEntryId: string;
  type: string;
  actor: { id: string; name: string } | null;
  fromStatus: string | null;
  toStatus: string | null;
  fromMinutes: number | null;
  toMinutes: number | null;
  note: string | null;
  createdAt: string;
}

interface OverviewBody {
  summary: {
    bankMinutes: number;
    byStatus: Array<{ status: string; entries: number; declaredMinutes: number }>;
  };
  members: { data: Array<{ personId: string; bankMinutes: number; pendingMinutes: number }> };
}

interface ReviewRow {
  status: string;
  declared_minutes: number;
  validated_minutes: number | null;
  review_note: string | null;
  reviewed_by_id: string | null;
  reviewed_at: Date | null;
  updated_at: Date;
}

/** What the person declared, as stored: a revision never writes any of it. */
interface DeclaredRow {
  date: string;
  activity: string;
  category: string;
  declared_minutes: number;
  notes: string | null;
  origin: string;
  created_by_id: string;
}

interface StatusTotal {
  status: string;
  entries: number;
  declaredMinutes: number;
  validatedMinutes: number;
}

interface MemberHoursBody {
  summary: { bankMinutes: number; byStatus: StatusTotal[] };
  entries: { data: HourEntryBody[]; total: number };
}

/** A class and a lesson of 90 minutes (14:00 to 15:30) on a past day. */
interface LessonScenery {
  classId: string;
  lesson: LessonSummary;
}

function fieldsOf(body: { details?: FieldError[] }): string[] {
  return (body.details ?? []).map((detail) => detail.field);
}

describe("HourEntriesController (e2e)", () => {
  let app: INestApplication;
  let module: TestingModule;
  let dataSource: DataSource;
  let peopleService: PeopleService;
  let jwtService: JwtService;
  let eventEmitter: EventEmitter2;
  let coursesService: CoursesService;
  let classesService: ClassesService;
  let lessonsService: LessonsService;
  let lessonHours: LessonHoursService;

  let tech: string;
  let comms: string;
  let coordinator: Actor;
  let superadmin: Actor;
  let directorTech: Actor;
  let directorComms: Actor;
  let directorWithoutDepartment: Actor;
  let memberTech: Actor;
  let memberTech2: Actor;
  let memberComms: Actor;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        TypeOrmModule.forRoot({
          type: "postgres",
          ...dbConnection,
          ssl: dbUrl ? { rejectUnauthorized: false } : false,
          entities: [join(__dirname, "..", "..", "..", "**", "*.entity.{ts,js}")],
          synchronize: false,
          migrationsRun: false,
        }),
        AuthModule,
        PeopleModule,
        HoursModule,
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
    lessonHours = module.get(LessonHoursService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await dataSource.query(
      `TRUNCATE TABLE hour_entry_events, hour_entries, lessons, classes, editions,
                      course_lesson_plans, lesson_plan_contents, lesson_plans,
                      course_prerequisites, courses, invites, departments, people
       RESTART IDENTITY CASCADE`,
    );

    tech = await insertDepartment(dataSource, "Tecnologia");
    comms = await insertDepartment(dataSource, "Comunicação");

    coordinator = await createActor("Carla Coordenadora", Role.COORDINATOR);
    superadmin = await createActor("Sara Superadmin", Role.SUPERADMIN);
    directorTech = await createActor("Diego Diretor", Role.DIRECTOR, tech);
    directorComms = await createActor("Denise Diretora", Role.DIRECTOR, comms);
    directorWithoutDepartment = await createActor("Davi Diretor", Role.DIRECTOR, null);
    memberTech = await createActor("Ana Souza", Role.MEMBER, tech, "a1");
    memberTech2 = await createActor("Bruno Lima", Role.MEMBER, tech, "a2");
    memberComms = await createActor("Clara Nunes", Role.MEMBER, comms, "a3");
  });

  afterEach(() => {
    eventEmitter.removeAllListeners(AUDITABLE_ACTION_EVENT);
  });

  /**
   * A Person with a role and a session cookie signed without a login. `departmentId` gives her an
   * approved member profile (null: approved, without department); omitted, she has no profile.
   */
  async function createActor(
    name: string,
    role: Role,
    departmentId?: string | null,
    ra?: string,
  ): Promise<Actor> {
    const person = await peopleService.save({ name, ra, role, accessEnabled: true });
    if (departmentId !== undefined) {
      await insertMemberProfile(dataSource, {
        personId: person.id,
        status: "approved",
        departmentId,
      });
    }
    const token = await jwtService.signAsync({ sub: person.id });
    return { id: person.id, cookie: `${SESSION_COOKIE_NAME}=${token}` };
  }

  /** The person logs her own hours through the route, with its real history. */
  async function logOwn(
    actor: Actor,
    overrides: Record<string, unknown> = {},
  ): Promise<HourEntryBody> {
    const res = await request(app.getHttpServer())
      .post("/me/hour-entries")
      .set("Cookie", actor.cookie)
      .send(hourEntryBody(overrides))
      .expect(201);
    return res.body as HourEntryBody;
  }

  function validate(actor: Actor, ids: unknown) {
    return request(app.getHttpServer())
      .patch("/hour-entries/validate")
      .set("Cookie", actor.cookie)
      .send({ ids });
  }

  function adjust(actor: Actor, id: string, body: Record<string, unknown>) {
    return request(app.getHttpServer())
      .patch(`/hour-entries/${id}/adjust`)
      .set("Cookie", actor.cookie)
      .send(body);
  }

  function reject(actor: Actor, id: string, body: Record<string, unknown>) {
    return request(app.getHttpServer())
      .patch(`/hour-entries/${id}/reject`)
      .set("Cookie", actor.cookie)
      .send(body);
  }

  function revise(actor: Actor, id: string, body: Record<string, unknown>) {
    return request(app.getHttpServer())
      .patch(`/hour-entries/${id}/revise`)
      .set("Cookie", actor.cookie)
      .send(body);
  }

  function removeOwn(actor: Actor, id: string) {
    return request(app.getHttpServer())
      .delete(`/me/hour-entries/${id}`)
      .set("Cookie", actor.cookie);
  }

  /** The hours of a member as coordination reads them: the totals and the statement. */
  async function memberHoursOf(person: Actor): Promise<MemberHoursBody> {
    const res = await request(app.getHttpServer())
      .get(`/members/${person.id}/hours`)
      .set("Cookie", coordinator.cookie)
      .expect(200);
    return res.body as MemberHoursBody;
  }

  /** The bank of hours of the whole team, from the overview. */
  async function teamBankMinutes(): Promise<number> {
    const res = await request(app.getHttpServer())
      .get("/hours/overview")
      .set("Cookie", coordinator.cookie)
      .expect(200);
    return (res.body as OverviewBody).summary.bankMinutes;
  }

  function totalOf(hours: MemberHoursBody, status: string): StatusTotal | undefined {
    return hours.summary.byStatus.find((total) => total.status === status);
  }

  async function declaredRowOf(id: string): Promise<DeclaredRow> {
    const rows: DeclaredRow[] = await dataSource.query(
      `SELECT to_char(date, 'YYYY-MM-DD') AS date, activity, category, declared_minutes, notes,
              origin, created_by_id
         FROM hour_entries WHERE id = $1`,
      [id],
    );
    return rows[0];
  }

  /** A class and a lesson, through the services of the other modules. */
  async function setUpLesson(): Promise<LessonScenery> {
    const course = await coursesService.create(
      {
        name: "Informática Básica",
        description: "Fundamentos do uso do computador.",
        category: CourseCategory.BASIC,
      },
      coordinator.id,
    );
    const schoolClass = await classesService.create(
      {
        courseId: course.id,
        code: "INFO-A",
        editionName: "2026.1",
        startDate: "2026-03-03",
        endDate: "2026-06-27",
        capacity: 15,
      },
      coordinator.id,
    );
    const created = await lessonsService.create(
      {
        classId: schoolClass.id,
        title: "Teclado, mouse e janelas",
        date: "2026-03-10",
        startTime: "14:00",
        endTime: "15:30",
      },
      coordinator.id,
    );
    const lesson = await lessonsService.getLessonSummary(created.id);
    if (lesson === null) throw new Error("The lesson that was just created is gone.");
    return { classId: schoolClass.id, lesson };
  }

  /**
   * The lesson hours of a presence, as the attendance writes them: 90 minutes, born approved by
   * who signed the presence (the coordinator).
   */
  async function recordPresence(person: Actor, lesson: LessonSummary): Promise<string> {
    const recorded = await dataSource.transaction((manager) =>
      lessonHours.recordPresence(
        manager,
        { personId: person.id, confirmedById: coordinator.id, lesson },
        new Date(),
      ),
    );
    return recorded.hourEntryId;
  }

  /** What a correction of the attendance to absent, or the cancellation of the lesson, does. */
  function reverseEntry(id: string): Promise<unknown> {
    return dataSource.transaction((manager) =>
      lessonHours.reverseEntries(manager, [id], coordinator.id, new Date()),
    );
  }

  /**
   * Resolves when `count` statements on `hour_entries` wait for a row lock held by someone else:
   * the requests of the test have reached the database and are queued, so what is committed next
   * is what they find.
   */
  async function untilWaitingForLock(count: number): Promise<void> {
    for (let attempt = 0; attempt < 250; attempt++) {
      const rows: Array<{ waiting: number }> = await dataSource.query(
        `SELECT count(*)::int AS waiting
           FROM pg_stat_activity
          WHERE datname = current_database()
            AND wait_event_type = 'Lock'
            AND query ILIKE '%FROM "hour_entries"%'`,
      );
      if (rows[0].waiting >= count) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`Expected ${count} statement(s) on hour_entries waiting for a row lock.`);
  }

  async function statementOf(actor: Actor): Promise<HourEntryBody[]> {
    const res = await request(app.getHttpServer())
      .get("/me/hour-entries")
      .set("Cookie", actor.cookie)
      .expect(200);
    return (res.body as { data: HourEntryBody[] }).data;
  }

  async function reviewRowOf(id: string): Promise<ReviewRow> {
    const rows: ReviewRow[] = await dataSource.query(
      `SELECT status, declared_minutes, validated_minutes, review_note, reviewed_by_id, reviewed_at,
              updated_at
         FROM hour_entries WHERE id = $1`,
      [id],
    );
    return rows[0];
  }

  function collectEvents(): AuditableActionEvent[] {
    const events: AuditableActionEvent[] = [];
    eventEmitter.on(AUDITABLE_ACTION_EVENT, (event: AuditableActionEvent) => events.push(event));
    return events;
  }

  function queueOf(actor: Actor, query: Record<string, string | number> = {}) {
    return request(app.getHttpServer())
      .get("/hour-entries")
      .query(query)
      .set("Cookie", actor.cookie);
  }

  function historyOf(actor: Actor, id: string) {
    return request(app.getHttpServer())
      .get(`/hour-entries/${id}/history`)
      .set("Cookie", actor.cookie);
  }

  describe("GET /hour-entries", () => {
    it("lists the pending entries of every member to coordination, oldest day first, with the member and the department", async () => {
      const ana = await logOwn(memberTech, { date: "2026-03-12" });
      const clara = await logOwn(memberComms, { date: "2026-03-10" });
      const diego = await logOwn(directorTech, { date: "2026-03-11" });
      const validated = await logOwn(memberTech2, { date: "2026-03-09" });
      await validate(coordinator, [validated.id]).expect(200);

      const res = await queueOf(coordinator).expect(200);
      const page = res.body as QueuePage;

      expect(page).toMatchObject({ total: 3, page: 1, limit: 20 });
      expect(page.data.map((item) => item.id)).toEqual([clara.id, diego.id, ana.id]);
      expect(page.data.every((item) => item.status === "pending")).toBe(true);
      expect(page.data[0].member).toEqual({
        id: memberComms.id,
        name: "Clara Nunes",
        department: { id: comms, name: "Comunicação" },
      });
      expect(page.data[2].member).toEqual({
        id: memberTech.id,
        name: "Ana Souza",
        department: { id: tech, name: "Tecnologia" },
      });
    });

    it("lists to a director only the pending entries of her own department, her own included", async () => {
      const ana = await logOwn(memberTech, { date: "2026-03-10" });
      const bruno = await logOwn(memberTech2, { date: "2026-03-11" });
      const own = await logOwn(directorTech, { date: "2026-03-12" });
      await logOwn(memberComms, { date: "2026-03-09" });
      await logOwn(coordinator, { date: "2026-03-09" });

      const res = await queueOf(directorTech).expect(200);

      expect((res.body as QueuePage).data.map((item) => item.id)).toEqual([
        ana.id,
        bruno.id,
        own.id,
      ]);
      expect((res.body as QueuePage).total).toBe(3);
    });

    it("filters by status, by member and by period", async () => {
      const march1 = await logOwn(memberTech, { date: "2026-03-01" });
      const march15 = await logOwn(memberTech, { date: "2026-03-15" });
      const march31 = await logOwn(memberTech2, { date: "2026-03-31" });
      const april1 = await logOwn(memberTech, { date: "2026-04-01" });
      await validate(coordinator, [march15.id]).expect(200);
      const ids = async (query: Record<string, string>) =>
        ((await queueOf(coordinator, query).expect(200)).body as QueuePage).data.map(
          (item) => item.id,
        );

      expect(await ids({ status: "approved" })).toEqual([march15.id]);
      expect(await ids({ personId: memberTech.id })).toEqual([march1.id, april1.id]);
      expect(await ids({ from: "2026-03-01", to: "2026-03-31" })).toEqual([march1.id, march31.id]);
      expect(await ids({ status: "pending", personId: memberTech2.id })).toEqual([march31.id]);

      const invalid = await queueOf(coordinator, { from: "2026-03-31", to: "2026-03-01" }).expect(
        400,
      );
      expect(invalid.body.error).toBe("INVALID_PERIOD");
      const malformed = await queueOf(coordinator, { personId: "42" }).expect(400);
      expect(malformed.body.error).toBe("VALIDATION_FAILED");
    });

    it("filters by category, combined with the status and the period (GUS-177)", async () => {
      await logOwn(memberTech, { date: "2026-03-01" });
      const anaMeeting = await logOwn(memberTech, { category: "meeting", date: "2026-03-15" });
      const brunoMeeting = await logOwn(memberTech2, { category: "meeting", date: "2026-04-01" });
      const approvedMeeting = await logOwn(memberComms, {
        category: "meeting",
        date: "2026-03-20",
      });
      await validate(coordinator, [approvedMeeting.id]).expect(200);
      const ids = async (query: Record<string, string>) =>
        ((await queueOf(coordinator, query).expect(200)).body as QueuePage).data.map(
          (item) => item.id,
        );

      expect(await ids({ category: "meeting" })).toEqual([anaMeeting.id, brunoMeeting.id]);
      expect(await ids({ category: "meeting", from: "2026-03-01", to: "2026-03-31" })).toEqual([
        anaMeeting.id,
      ]);
      expect(await ids({ category: "meeting", status: "approved" })).toEqual([approvedMeeting.id]);
      expect(await ids({ category: "planning", status: "approved" })).toEqual([]);
      expect(await ids({ category: "event" })).toEqual([]);

      const invalid = await queueOf(coordinator, { category: "class" }).expect(400);
      expect(invalid.body).toEqual({
        statusCode: 400,
        message: "Bad request.",
        error: "VALIDATION_FAILED",
        details: [
          {
            field: "category",
            message:
              "category must be one of the following values: lesson, planning, event, management, meeting, support, other",
          },
        ],
      });
    });

    it("leaves removed entries out", async () => {
      const kept = await logOwn(memberTech);
      const removed = await logOwn(memberTech);
      await removeOwn(memberTech, removed.id).expect(204);

      const res = await queueOf(coordinator).expect(200);

      expect((res.body as QueuePage).data.map((item) => item.id)).toEqual([kept.id]);
    });

    it("answers 403 FORBIDDEN to a member and an empty page to a director without department", async () => {
      await logOwn(memberTech);

      const member = await queueOf(memberTech).expect(403);
      expect(member.body.error).toBe("FORBIDDEN");

      const empty = await queueOf(directorWithoutDepartment).expect(200);
      expect(empty.body).toEqual({ data: [], total: 0, page: 1, limit: 20 });
    });
  });

  describe("GET /hour-entries/:id/history", () => {
    it("shows the creation and the adjustment with author and instant (CA4)", async () => {
      const entry = await logOwn(memberTech, { declaredMinutes: 240 });
      const adjusted = await adjust(coordinator, entry.id, {
        validatedMinutes: 120,
        justification: JUSTIFICATION,
      }).expect(200);

      const res = await historyOf(coordinator, entry.id).expect(200);
      const history = res.body as HistoryItem[];

      expect(history).toHaveLength(2);
      expect(history[0]).toMatchObject({
        hourEntryId: entry.id,
        type: "created",
        actor: { id: memberTech.id, name: "Ana Souza" },
        fromStatus: null,
        toStatus: "pending",
        fromMinutes: null,
        toMinutes: 240,
        note: null,
      });
      expect(history[1]).toMatchObject({
        hourEntryId: entry.id,
        type: "adjusted",
        actor: { id: coordinator.id, name: "Carla Coordenadora" },
        fromStatus: "pending",
        toStatus: "adjusted",
        fromMinutes: 240,
        toMinutes: 120,
        note: JUSTIFICATION,
      });
      expect(history[1].createdAt).toBe((adjusted.body as HourEntryBody).reviewedAt);
      expect(new Date(history[0].createdAt).getTime()).toBeLessThanOrEqual(
        new Date(history[1].createdAt).getTime(),
      );
      expect(history[0]).not.toHaveProperty("updatedAt");
    });

    it("shows the history of a removed entry: created, then removed", async () => {
      const entry = await logOwn(memberTech);
      await removeOwn(memberTech, entry.id).expect(204);

      for (const actor of [memberTech, coordinator]) {
        const res = await historyOf(actor, entry.id).expect(200);
        expect((res.body as HistoryItem[]).map((item) => [item.type, item.actor?.id])).toEqual([
          ["created", memberTech.id],
          ["removed", memberTech.id],
        ]);
      }
    });

    it("lets the member read the history of her entry and answers 403 FORBIDDEN_SCOPE for someone else's", async () => {
      const own = await logOwn(memberTech);
      const other = await logOwn(memberTech2);

      await historyOf(memberTech, own.id).expect(200);
      const res = await historyOf(memberTech, other.id).expect(403);

      expect(res.body).toMatchObject({ statusCode: 403, error: "FORBIDDEN_SCOPE" });
    });

    it("lets a director read the history of an entry of her department and answers 403 FORBIDDEN_SCOPE for another department", async () => {
      const techEntry = await logOwn(memberTech);
      const commsEntry = await logOwn(memberComms);

      await historyOf(directorTech, techEntry.id).expect(200);
      const res = await historyOf(directorTech, commsEntry.id).expect(403);
      expect(res.body.error).toBe("FORBIDDEN_SCOPE");
      const withoutDepartment = await historyOf(directorWithoutDepartment, techEntry.id).expect(
        403,
      );
      expect(withoutDepartment.body.error).toBe("FORBIDDEN_SCOPE");
      await historyOf(superadmin, commsEntry.id).expect(200);
    });

    it("answers 404 HOUR_ENTRY_NOT_FOUND for an unknown or malformed id", async () => {
      for (const id of [UNKNOWN_ID, "not-a-uuid"]) {
        const res = await historyOf(memberTech, id).expect(404);
        expect(res.body).toMatchObject({
          statusCode: 404,
          error: "HOUR_ENTRY_NOT_FOUND",
          message: "Hour entry not found.",
        });
      }
    });
  });

  describe("PATCH /hour-entries/validate", () => {
    it("validates 3 entries in one call, and the totals of the overview change (CA1)", async () => {
      const entries = [
        await logOwn(memberTech, { declaredMinutes: 60 }),
        await logOwn(memberTech2, { declaredMinutes: 90 }),
        await logOwn(memberComms, { declaredMinutes: 150 }),
      ];
      const overview = async () =>
        (
          await request(app.getHttpServer())
            .get("/hours/overview")
            .set("Cookie", coordinator.cookie)
            .expect(200)
        ).body as OverviewBody;
      const pendingOf = (body: OverviewBody) =>
        body.summary.byStatus.find((total) => total.status === "pending");

      const before = await overview();
      expect(pendingOf(before)).toMatchObject({ entries: 3, declaredMinutes: 300 });
      expect(before.summary.bankMinutes).toBe(0);

      const res = await validate(
        coordinator,
        entries.map((entry) => entry.id),
      ).expect(200);
      expect(
        (res.body as HourEntryBody[]).map((entry) => [entry.status, entry.validatedMinutes]),
      ).toEqual([
        ["approved", 60],
        ["approved", 90],
        ["approved", 150],
      ]);

      const after = await overview();
      expect(pendingOf(after)).toMatchObject({ entries: 0, declaredMinutes: 0 });
      expect(after.summary.bankMinutes).toBe(300);
      expect(after.members.data.every((line) => line.pendingMinutes === 0)).toBe(true);
      expect(after.members.data.map((line) => line.bankMinutes).sort((a, b) => a - b)).toEqual([
        60, 90, 150,
      ]);
    });

    it("stores approved with the declared minutes, the reviewer and the instant, and an approved event per entry at that instant", async () => {
      const first = await logOwn(memberTech, { declaredMinutes: 60 });
      const second = await logOwn(memberComms, { declaredMinutes: 90 });

      const res = await validate(coordinator, [second.id, first.id]).expect(200);

      const answer = res.body as HourEntryBody[];
      expect(answer.map((entry) => entry.id)).toEqual([second.id, first.id]);
      expect(answer[0]).toMatchObject({
        status: "approved",
        declaredMinutes: 90,
        validatedMinutes: 90,
        reviewNote: null,
        reviewedById: coordinator.id,
      });
      for (const [entry, minutes] of [
        [first, 60],
        [second, 90],
      ] as const) {
        const row = await reviewRowOf(entry.id);
        expect(row).toMatchObject({
          status: "approved",
          declared_minutes: minutes,
          validated_minutes: minutes,
          review_note: null,
          reviewed_by_id: coordinator.id,
        });
        expect(row.updated_at).toEqual(row.reviewed_at);

        const history = await eventsOf(dataSource, entry.id);
        expect(history.map((event) => event.type)).toEqual(["created", "approved"]);
        expect(history[1]).toMatchObject({
          actor_id: coordinator.id,
          from_status: "pending",
          to_status: "approved",
          from_minutes: minutes,
          to_minutes: minutes,
          note: null,
        });
        expect(history[1].created_at).toEqual(row.reviewed_at);
      }
      expect((await reviewRowOf(first.id)).reviewed_at).toEqual(
        (await reviewRowOf(second.id)).reviewed_at,
      );
    });

    it("answers 403 FORBIDDEN to a director and to a member, and validates nothing (CA3)", async () => {
      const entry = await logOwn(memberTech);

      for (const actor of [directorTech, directorWithoutDepartment, memberTech2]) {
        const res = await validate(actor, [entry.id]).expect(403);
        expect(res.body.error).toBe("FORBIDDEN");
      }
      expect((await reviewRowOf(entry.id)).status).toBe("pending");
    });

    it("answers 409 SELF_REVIEW_NOT_ALLOWED with the position of the coordinator's own entry, and validates nothing", async () => {
      const member = await logOwn(memberTech);
      const own = await logOwn(coordinator);

      const res = await validate(coordinator, [member.id, own.id]).expect(409);

      expect(res.body).toMatchObject({
        statusCode: 409,
        error: "SELF_REVIEW_NOT_ALLOWED",
        message: "You cannot review your own hour entry.",
      });
      expect(fieldsOf(res.body as { details?: FieldError[] })).toEqual(["ids.1"]);
      expect((await reviewRowOf(member.id)).status).toBe("pending");
      expect((await reviewRowOf(own.id)).status).toBe("pending");
    });

    it("answers 409 ENTRY_NOT_PENDING with the position of a reviewed entry, and validates nothing", async () => {
      const reviewed = await logOwn(memberTech);
      const pending = await logOwn(memberTech2);
      await validate(coordinator, [reviewed.id]).expect(200);

      const res = await validate(coordinator, [pending.id, reviewed.id]).expect(409);

      expect(res.body).toMatchObject({
        error: "ENTRY_NOT_PENDING",
        message: "Only pending hour entries can be reviewed.",
      });
      expect(fieldsOf(res.body as { details?: FieldError[] })).toEqual(["ids.1"]);
      expect((await reviewRowOf(pending.id)).status).toBe("pending");
      expect((await eventsOf(dataSource, reviewed.id)).map((event) => event.type)).toEqual([
        "created",
        "approved",
      ]);
    });

    it("answers 400 HOUR_ENTRY_NOT_FOUND for an unknown or removed id, and 400 DUPLICATE_HOUR_ENTRY for an id repeated in another letter case", async () => {
      const kept = await logOwn(memberTech);
      const removed = await logOwn(memberTech);
      await removeOwn(memberTech, removed.id).expect(204);

      const notFound = await validate(coordinator, [kept.id, removed.id, UNKNOWN_ID]).expect(400);
      expect(notFound.body).toMatchObject({
        error: "HOUR_ENTRY_NOT_FOUND",
        message: "One or more hour entries do not exist.",
      });
      expect(fieldsOf(notFound.body as { details?: FieldError[] })).toEqual(["ids.1", "ids.2"]);

      const duplicate = await validate(coordinator, [kept.id, kept.id.toUpperCase()]).expect(400);
      expect(duplicate.body).toMatchObject({
        error: "DUPLICATE_HOUR_ENTRY",
        message: "The same hour entry appears more than once.",
      });
      expect(fieldsOf(duplicate.body as { details?: FieldError[] })).toEqual(["ids.1"]);

      expect((await reviewRowOf(kept.id)).status).toBe("pending");
    });

    it("validates an id in upper case", async () => {
      const entry = await logOwn(memberTech);

      const res = await validate(coordinator, [entry.id.toUpperCase()]).expect(200);

      expect((res.body as HourEntryBody[])[0]).toMatchObject({ id: entry.id, status: "approved" });
    });

    it("answers 400 VALIDATION_FAILED for an empty list, 101 ids and a malformed id", async () => {
      const entry = await logOwn(memberTech);
      const tooMany = Array.from(
        { length: 101 },
        (_, index) => `01999a3e-7c1b-7000-8000-${index.toString(16).padStart(12, "0")}`,
      );

      for (const ids of [[], tooMany, [entry.id, "not-a-uuid"], entry.id]) {
        const res = await validate(coordinator, ids).expect(400);
        expect(res.body.error).toBe("VALIDATION_FAILED");
        expect(fieldsOf(res.body as { details?: FieldError[] })).toEqual(["ids"]);
      }
      expect((await reviewRowOf(entry.id)).status).toBe("pending");
    });

    it("validates once when two batches race on the same entry: one 200, one 409, a single approved event", async () => {
      const shared = await logOwn(memberTech);
      const first = await logOwn(memberTech2);
      const second = await logOwn(memberComms);

      const responses = await Promise.all([
        validate(coordinator, [first.id, shared.id]),
        validate(superadmin, [shared.id, second.id]),
      ]);

      expect(responses.map((res) => res.status).sort()).toEqual([200, 409]);
      const loser = responses.find((res) => res.status === 409);
      expect(loser?.body.error).toBe("ENTRY_NOT_PENDING");
      expect((await eventsOf(dataSource, shared.id)).map((event) => event.type)).toEqual([
        "created",
        "approved",
      ]);
    });

    it("serializes the review and the removal of the same entry: 200 and 409, or 204 and 400, and one event after created", async () => {
      const entry = await logOwn(memberTech);

      const [review, removal] = await Promise.all([
        validate(coordinator, [entry.id]),
        removeOwn(memberTech, entry.id),
      ]);

      expect([
        [200, 409],
        [400, 204],
      ]).toContainEqual([review.status, removal.status]);
      const history = await eventsOf(dataSource, entry.id);
      expect(history).toHaveLength(2);
      expect(history[1].type).toBe(review.status === 200 ? "approved" : "removed");
    });

    it("emits HOUR_ENTRY_APPROVED once per entry after the commit, without the review note", async () => {
      const first = await logOwn(memberTech);
      const second = await logOwn(memberTech2);
      const events = collectEvents();

      await validate(coordinator, [first.id, second.id]).expect(200);

      expect(events.map((event) => [event.action, event.targetId])).toEqual([
        [AuditableAction.HOUR_ENTRY_APPROVED, first.id],
        [AuditableAction.HOUR_ENTRY_APPROVED, second.id],
      ]);
      expect(events[0]).toMatchObject({
        actorId: coordinator.id,
        targetType: "hour_entry",
        after: { status: "approved", validatedMinutes: 150, reviewedById: coordinator.id },
      });
      expect(events[0].after).not.toHaveProperty("reviewNote");
    });

    it("answers 401 without a session cookie", async () => {
      const entry = await logOwn(memberTech);

      await request(app.getHttpServer())
        .patch("/hour-entries/validate")
        .send({ ids: [entry.id] })
        .expect(401);
    });
  });

  describe("PATCH /hour-entries/:id/adjust", () => {
    it("adjusts 4h to 2h keeping both values, and the justification shows in the statement of the member (CA2)", async () => {
      const entry = await logOwn(memberTech, { declaredMinutes: 240 });

      const res = await adjust(coordinator, entry.id, {
        validatedMinutes: 120,
        justification: JUSTIFICATION,
      }).expect(200);

      expect(res.body).toMatchObject({
        id: entry.id,
        status: "adjusted",
        declaredMinutes: 240,
        validatedMinutes: 120,
        reviewNote: JUSTIFICATION,
        reviewedById: coordinator.id,
      });
      const [inStatement] = await statementOf(memberTech);
      expect(inStatement).toMatchObject({
        id: entry.id,
        status: "adjusted",
        declaredMinutes: 240,
        validatedMinutes: 120,
        reviewNote: JUSTIFICATION,
      });
      const history = await eventsOf(dataSource, entry.id);
      expect(history[1]).toMatchObject({
        type: "adjusted",
        actor_id: coordinator.id,
        from_status: "pending",
        to_status: "adjusted",
        from_minutes: 240,
        to_minutes: 120,
        note: JUSTIFICATION,
      });
    });

    it("accepts more minutes than declared", async () => {
      const entry = await logOwn(memberTech, { declaredMinutes: 240 });

      const res = await adjust(superadmin, entry.id, {
        validatedMinutes: 300,
        justification: JUSTIFICATION,
      }).expect(200);

      expect(res.body).toMatchObject({ declaredMinutes: 240, validatedMinutes: 300 });
    });

    it("answers 400 ADJUSTED_MINUTES_UNCHANGED for the declared minutes, and VALIDATION_FAILED for 0, 1441 and a blank justification", async () => {
      const entry = await logOwn(memberTech, { declaredMinutes: 240 });

      const unchanged = await adjust(coordinator, entry.id, {
        validatedMinutes: 240,
        justification: JUSTIFICATION,
      }).expect(400);
      expect(unchanged.body).toMatchObject({
        error: "ADJUSTED_MINUTES_UNCHANGED",
        details: [
          {
            field: "validatedMinutes",
            message: "validatedMinutes must differ from the declared minutes",
          },
        ],
      });

      for (const [body, field] of [
        [{ validatedMinutes: 0, justification: JUSTIFICATION }, "validatedMinutes"],
        [{ validatedMinutes: 1441, justification: JUSTIFICATION }, "validatedMinutes"],
        [{ validatedMinutes: 120, justification: "   " }, "justification"],
        [{ validatedMinutes: 120 }, "justification"],
      ] as const) {
        const res = await adjust(coordinator, entry.id, body).expect(400);
        expect(res.body.error).toBe("VALIDATION_FAILED");
        expect(fieldsOf(res.body as { details?: FieldError[] })).toEqual([field]);
      }
      expect((await reviewRowOf(entry.id)).status).toBe("pending");
    });

    it("answers 404 HOUR_ENTRY_NOT_FOUND for an unknown, malformed or removed id, and 409 for a reviewed entry and for the coordinator's own", async () => {
      const removed = await logOwn(memberTech);
      await removeOwn(memberTech, removed.id).expect(204);
      const body = { validatedMinutes: 60, justification: JUSTIFICATION };

      for (const id of [UNKNOWN_ID, "not-a-uuid", removed.id]) {
        const res = await adjust(coordinator, id, body).expect(404);
        expect(res.body).toMatchObject({
          statusCode: 404,
          error: "HOUR_ENTRY_NOT_FOUND",
          message: "Hour entry not found.",
        });
      }

      const reviewed = await logOwn(memberTech);
      await validate(coordinator, [reviewed.id]).expect(200);
      const notPending = await adjust(coordinator, reviewed.id, body).expect(409);
      expect(notPending.body.error).toBe("ENTRY_NOT_PENDING");

      const own = await logOwn(coordinator);
      const self = await adjust(coordinator, own.id, body).expect(409);
      expect(self.body.error).toBe("SELF_REVIEW_NOT_ALLOWED");
      expect((await reviewRowOf(own.id)).status).toBe("pending");
    });

    it("answers 403 FORBIDDEN to a director", async () => {
      const entry = await logOwn(memberTech);

      const res = await adjust(directorTech, entry.id, {
        validatedMinutes: 60,
        justification: JUSTIFICATION,
      }).expect(403);

      expect(res.body.error).toBe("FORBIDDEN");
      expect((await reviewRowOf(entry.id)).status).toBe("pending");
    });
  });

  describe("PATCH /hour-entries/:id/reject", () => {
    it("rejects with the reason: rejected, 0 minutes, out of the bank, the reason in the statement", async () => {
      const entry = await logOwn(memberTech, { declaredMinutes: 240 });
      const events = collectEvents();

      const res = await reject(coordinator, entry.id, { reason: REASON }).expect(200);

      expect(res.body).toMatchObject({
        status: "rejected",
        declaredMinutes: 240,
        validatedMinutes: 0,
        reviewNote: REASON,
        reviewedById: coordinator.id,
      });
      const [inStatement] = await statementOf(memberTech);
      expect(inStatement).toMatchObject({ status: "rejected", reviewNote: REASON });
      const summary = await request(app.getHttpServer())
        .get("/me/hours/summary")
        .set("Cookie", memberTech.cookie)
        .expect(200);
      expect(summary.body.bankMinutes).toBe(0);
      expect(events.map((event) => event.action)).toEqual([AuditableAction.HOUR_ENTRY_REJECTED]);
      expect(JSON.stringify(events[0])).not.toContain(REASON);
    });

    it("answers 404 HOUR_ENTRY_NOT_FOUND for an unknown, malformed or removed id", async () => {
      const removed = await logOwn(memberTech);
      await removeOwn(memberTech, removed.id).expect(204);

      for (const id of [UNKNOWN_ID, "not-a-uuid", removed.id]) {
        const res = await reject(coordinator, id, { reason: REASON }).expect(404);
        expect(res.body).toMatchObject({
          statusCode: 404,
          error: "HOUR_ENTRY_NOT_FOUND",
          message: "Hour entry not found.",
        });
      }
      expect((await eventsOf(dataSource, removed.id)).map((event) => event.type)).toEqual([
        "created",
        "removed",
      ]);
    });

    it("requires the reason: 400 VALIDATION_FAILED without it or blank", async () => {
      const entry = await logOwn(memberTech);

      for (const body of [{}, { reason: "  " }, { reason: "a".repeat(501) }]) {
        const res = await reject(coordinator, entry.id, body).expect(400);
        expect(res.body.error).toBe("VALIDATION_FAILED");
        expect(fieldsOf(res.body as { details?: FieldError[] })).toEqual(["reason"]);
      }
      expect((await reviewRowOf(entry.id)).status).toBe("pending");
    });

    it("answers 409 ENTRY_NOT_PENDING and SELF_REVIEW_NOT_ALLOWED like the adjustment", async () => {
      const entry = await logOwn(memberTech);
      await reject(coordinator, entry.id, { reason: REASON }).expect(200);
      const again = await reject(superadmin, entry.id, { reason: REASON }).expect(409);
      expect(again.body.error).toBe("ENTRY_NOT_PENDING");

      const own = await logOwn(superadmin);
      const self = await reject(superadmin, own.id, { reason: REASON }).expect(409);
      expect(self.body.error).toBe("SELF_REVIEW_NOT_ALLOWED");

      const forbidden = await reject(directorComms, own.id, { reason: REASON }).expect(403);
      expect(forbidden.body.error).toBe("FORBIDDEN");
    });
  });

  describe("PATCH /hour-entries/:id/revise", () => {
    const BODY = { validatedMinutes: 120, justification: JUSTIFICATION };

    it("revises an approved entry from 4h to 2h: adjusted, both values kept, who and when in the history, and the bank of hours of the member and of the team move (CA1, CA3, CA4, CA6)", async () => {
      const entry = await logOwn(memberTech, { declaredMinutes: 240 });
      await validate(coordinator, [entry.id]).expect(200);
      const before = await memberHoursOf(memberTech);
      expect(before.summary.bankMinutes).toBe(240);
      expect(await teamBankMinutes()).toBe(240);

      const res = await revise(superadmin, entry.id, BODY).expect(200);

      const body = res.body as HourEntryBody;
      expect(body).toMatchObject({
        id: entry.id,
        personId: memberTech.id,
        status: "adjusted",
        declaredMinutes: 240,
        validatedMinutes: 120,
        reviewNote: JUSTIFICATION,
        reviewedById: superadmin.id,
      });
      const row = await reviewRowOf(entry.id);
      expect(row).toMatchObject({
        status: "adjusted",
        declared_minutes: 240,
        validated_minutes: 120,
        review_note: JUSTIFICATION,
        reviewed_by_id: superadmin.id,
      });
      expect(row.updated_at).toEqual(row.reviewed_at);
      expect(row.reviewed_at?.toISOString()).toBe(body.reviewedAt);

      const history = (await historyOf(coordinator, entry.id).expect(200)).body as HistoryItem[];
      expect(history.map((item) => item.type)).toEqual(["created", "approved", "adjusted"]);
      expect(history[1]).toMatchObject({
        actor: { id: coordinator.id, name: "Carla Coordenadora" },
        fromStatus: "pending",
        toStatus: "approved",
        fromMinutes: 240,
        toMinutes: 240,
        note: null,
      });
      expect(history[2]).toMatchObject({
        hourEntryId: entry.id,
        actor: { id: superadmin.id, name: "Sara Superadmin" },
        fromStatus: "approved",
        toStatus: "adjusted",
        fromMinutes: 240,
        toMinutes: 120,
        note: JUSTIFICATION,
      });
      expect(history[2].createdAt).toBe(body.reviewedAt);

      const after = await memberHoursOf(memberTech);
      expect(after.summary.bankMinutes).toBe(120);
      expect(totalOf(after, "approved")).toMatchObject({ entries: 0, validatedMinutes: 0 });
      expect(totalOf(after, "adjusted")).toEqual({
        status: "adjusted",
        entries: 1,
        declaredMinutes: 240,
        validatedMinutes: 120,
      });
      expect(after.entries.data[0]).toMatchObject({
        id: entry.id,
        status: "adjusted",
        declaredMinutes: 240,
        validatedMinutes: 120,
        reviewNote: JUSTIFICATION,
      });
      expect(await teamBankMinutes()).toBe(120);
    });

    it("revises an adjusted entry again, from 2h to 3h, and back to the declared 4h: approved with no review note, the justification only in the history (CA3, CA4)", async () => {
      const entry = await logOwn(memberTech, { declaredMinutes: 240 });
      await adjust(coordinator, entry.id, BODY).expect(200);

      const more = await revise(superadmin, entry.id, {
        validatedMinutes: 180,
        justification: REVISION,
      }).expect(200);
      expect(more.body).toMatchObject({
        status: "adjusted",
        declaredMinutes: 240,
        validatedMinutes: 180,
        reviewNote: REVISION,
        reviewedById: superadmin.id,
      });

      const back = await revise(coordinator, entry.id, {
        validatedMinutes: 240,
        justification: "Voltou ao valor declarado.",
      }).expect(200);
      expect(back.body).toMatchObject({
        status: "approved",
        declaredMinutes: 240,
        validatedMinutes: 240,
        reviewNote: null,
        reviewedById: coordinator.id,
      });
      expect(await reviewRowOf(entry.id)).toMatchObject({
        status: "approved",
        validated_minutes: 240,
        review_note: null,
        reviewed_by_id: coordinator.id,
      });

      const history = (await historyOf(coordinator, entry.id).expect(200)).body as HistoryItem[];
      expect(
        history.map((item) => [
          item.type,
          item.fromStatus,
          item.toStatus,
          item.fromMinutes,
          item.toMinutes,
          item.note,
        ]),
      ).toEqual([
        ["created", null, "pending", null, 240, null],
        ["adjusted", "pending", "adjusted", 240, 120, JUSTIFICATION],
        ["adjusted", "adjusted", "adjusted", 120, 180, REVISION],
        ["approved", "adjusted", "approved", 180, 240, "Voltou ao valor declarado."],
      ]);
      expect(await statementOf(memberTech)).toEqual([
        expect.objectContaining({
          id: entry.id,
          status: "approved",
          declaredMinutes: 240,
          validatedMinutes: 240,
          reviewNote: null,
        }),
      ]);
      expect((await memberHoursOf(memberTech)).summary.bankMinutes).toBe(240);
    });

    it("reopens a rejected entry: adjusted with the new minutes, in the bank of hours, and the statement of the member shows the new status and the justification (CA1, CA6)", async () => {
      const entry = await logOwn(memberTech, { declaredMinutes: 240 });
      await reject(coordinator, entry.id, { reason: REASON }).expect(200);
      expect((await memberHoursOf(memberTech)).summary.bankMinutes).toBe(0);

      const res = await revise(superadmin, entry.id, BODY).expect(200);

      expect(res.body).toMatchObject({
        status: "adjusted",
        declaredMinutes: 240,
        validatedMinutes: 120,
        reviewNote: JUSTIFICATION,
        reviewedById: superadmin.id,
      });
      const [inStatement] = await statementOf(memberTech);
      expect(inStatement).toMatchObject({
        id: entry.id,
        status: "adjusted",
        validatedMinutes: 120,
        reviewNote: JUSTIFICATION,
      });
      const summary = await request(app.getHttpServer())
        .get("/me/hours/summary")
        .set("Cookie", memberTech.cookie)
        .expect(200);
      expect(summary.body.bankMinutes).toBe(120);
      expect((await memberHoursOf(memberTech)).summary.bankMinutes).toBe(120);

      const history = (await historyOf(coordinator, entry.id).expect(200)).body as HistoryItem[];
      expect(history.map((item) => item.type)).toEqual(["created", "rejected", "adjusted"]);
      expect(history[1]).toMatchObject({ toStatus: "rejected", toMinutes: 0, note: REASON });
      expect(history[2]).toMatchObject({
        fromStatus: "rejected",
        toStatus: "adjusted",
        fromMinutes: 0,
        toMinutes: 120,
        note: JUSTIFICATION,
      });
    });

    it("reopens a rejected entry straight to its declared minutes: approved, with no review note", async () => {
      const entry = await logOwn(memberTech, { declaredMinutes: 240 });
      await reject(coordinator, entry.id, { reason: REASON }).expect(200);

      const res = await revise(coordinator, entry.id, {
        validatedMinutes: 240,
        justification: "A rejeição foi um engano.",
      }).expect(200);

      expect(res.body).toMatchObject({
        status: "approved",
        validatedMinutes: 240,
        reviewNote: null,
      });
      expect(await reviewRowOf(entry.id)).toMatchObject({ status: "approved", review_note: null });
      const history = (await historyOf(coordinator, entry.id).expect(200)).body as HistoryItem[];
      expect(history[2]).toMatchObject({
        type: "approved",
        fromStatus: "rejected",
        toStatus: "approved",
        fromMinutes: 0,
        toMinutes: 240,
        note: "A rejeição foi um engano.",
      });
      expect((await memberHoursOf(memberTech)).summary.bankMinutes).toBe(240);
    });

    it("accepts more minutes than declared, the id in upper case, and revises an entry of any member and any department", async () => {
      const ana = await logOwn(memberTech, { declaredMinutes: 240 });
      const clara = await logOwn(memberComms, { declaredMinutes: 60 });
      await validate(coordinator, [ana.id, clara.id]).expect(200);

      const more = await revise(coordinator, ana.id.toUpperCase(), {
        validatedMinutes: 300,
        justification: JUSTIFICATION,
      }).expect(200);
      const other = await revise(coordinator, clara.id, BODY).expect(200);

      expect(more.body).toMatchObject({
        id: ana.id,
        status: "adjusted",
        declaredMinutes: 240,
        validatedMinutes: 300,
      });
      expect(other.body).toMatchObject({
        personId: memberComms.id,
        status: "adjusted",
        declaredMinutes: 60,
        validatedMinutes: 120,
      });
      expect(await teamBankMinutes()).toBe(420);
    });

    it("revises the lesson hours of an attendance, which the presence approved: the origin does not matter", async () => {
      const { lesson } = await setUpLesson();
      const attendance = await recordPresence(memberTech, lesson);

      const res = await revise(coordinator, attendance, {
        validatedMinutes: 60,
        justification: "A aula terminou meia hora mais cedo.",
      }).expect(200);

      expect(res.body).toMatchObject({
        id: attendance,
        origin: "attendance",
        category: "lesson",
        lessonId: lesson.id,
        status: "adjusted",
        declaredMinutes: 90,
        validatedMinutes: 60,
        reviewNote: "A aula terminou meia hora mais cedo.",
      });
      const history = await eventsOf(dataSource, attendance);
      expect(history.map((event) => event.type)).toEqual(["created", "approved", "adjusted"]);
      expect(history[2]).toMatchObject({
        from_status: "approved",
        to_status: "adjusted",
        from_minutes: 90,
        to_minutes: 60,
        actor_id: coordinator.id,
      });
      expect((await memberHoursOf(memberTech)).summary.bankMinutes).toBe(60);
    });

    it("revises a manual entry linked to a cancelled lesson, and the answer says the lesson was cancelled: the work existed, and coordination decides (GUS-172)", async () => {
      const { lesson } = await setUpLesson();
      const entry = await logOwn(memberTech, { lessonId: lesson.id, declaredMinutes: 90 });
      await validate(coordinator, [entry.id]).expect(200);
      await lessonsService.cancel(lesson.id, { reason: "Feriado" }, coordinator.id);

      const res = await revise(superadmin, entry.id, BODY).expect(200);

      expect(res.body).toMatchObject({
        id: entry.id,
        origin: "manual",
        lessonId: lesson.id,
        lessonCancelled: true,
        status: "adjusted",
        validatedMinutes: 120,
      });
    });

    it("lets the coordinator revise an entry she logged on behalf of a member: only the person of the hours counts, not who logged it (V7)", async () => {
      const logged = await request(app.getHttpServer())
        .post(`/members/${memberTech.id}/hour-entries`)
        .set("Cookie", coordinator.cookie)
        .send(hourEntryBody({ declaredMinutes: 240 }))
        .expect(201);
      const entry = logged.body as HourEntryBody & { origin: string; createdById: string };
      expect(entry).toMatchObject({ origin: "on_behalf", createdById: coordinator.id });
      await validate(coordinator, [entry.id]).expect(200);

      const res = await revise(coordinator, entry.id, BODY).expect(200);

      expect(res.body).toMatchObject({ status: "adjusted", validatedMinutes: 120 });
    });

    it("answers 409 SELF_REVIEW_NOT_ALLOWED for an entry of the coordinator herself, approved or rejected, and lets the superadmin revise it (CA5)", async () => {
      const approved = await logOwn(coordinator, { declaredMinutes: 240 });
      await validate(superadmin, [approved.id]).expect(200);
      const rejected = await logOwn(coordinator);
      await reject(superadmin, rejected.id, { reason: REASON }).expect(200);

      for (const id of [approved.id, rejected.id]) {
        const res = await revise(coordinator, id, BODY).expect(409);
        expect(res.body).toEqual({
          statusCode: 409,
          message: "You cannot review your own hour entry.",
          error: "SELF_REVIEW_NOT_ALLOWED",
        });
      }
      expect(await reviewRowOf(approved.id)).toMatchObject({
        status: "approved",
        validated_minutes: 240,
        reviewed_by_id: superadmin.id,
      });
      expect(await reviewRowOf(rejected.id)).toMatchObject({
        status: "rejected",
        validated_minutes: 0,
        review_note: REASON,
      });
      expect((await eventsOf(dataSource, approved.id)).map((event) => event.type)).toEqual([
        "created",
        "approved",
      ]);

      const bySuperadmin = await revise(superadmin, approved.id, BODY).expect(200);
      expect(bySuperadmin.body).toMatchObject({ status: "adjusted", reviewedById: superadmin.id });
    });

    it("answers 409 ENTRY_NOT_REVIEWED for a pending entry, which is reviewed instead, and writes nothing", async () => {
      const entry = await logOwn(memberTech);

      const res = await revise(coordinator, entry.id, BODY).expect(409);

      expect(res.body).toEqual({
        statusCode: 409,
        message: "Only reviewed hour entries can be revised; review the pending entry instead.",
        error: "ENTRY_NOT_REVIEWED",
      });
      expect((await reviewRowOf(entry.id)).status).toBe("pending");
      expect((await eventsOf(dataSource, entry.id)).map((event) => event.type)).toEqual([
        "created",
      ]);
    });

    it("answers 400 VALIDATED_MINUTES_UNCHANGED for the validated minutes the entry already has, approved or adjusted, and writes nothing", async () => {
      const approved = await logOwn(memberTech, { declaredMinutes: 240 });
      await validate(coordinator, [approved.id]).expect(200);
      const adjusted = await logOwn(memberTech2, { declaredMinutes: 240 });
      await adjust(coordinator, adjusted.id, BODY).expect(200);

      for (const [entry, validatedMinutes] of [
        [approved, 240],
        [adjusted, 120],
      ] as const) {
        const res = await revise(superadmin, entry.id, {
          validatedMinutes,
          justification: JUSTIFICATION,
        }).expect(400);
        expect(res.body).toMatchObject({
          statusCode: 400,
          error: "VALIDATED_MINUTES_UNCHANGED",
          details: [
            {
              field: "validatedMinutes",
              message: "validatedMinutes must differ from the current validated minutes",
            },
          ],
        });
      }
      expect((await eventsOf(dataSource, approved.id)).map((event) => event.type)).toEqual([
        "created",
        "approved",
      ]);
      expect((await eventsOf(dataSource, adjusted.id)).map((event) => event.type)).toEqual([
        "created",
        "adjusted",
      ]);
    });

    it("answers 400 VALIDATION_FAILED for 0, 1441, a decimal, no minutes and no or blank justification, and the entry stays as it was (CA2)", async () => {
      const entry = await logOwn(memberTech, { declaredMinutes: 240 });
      await validate(coordinator, [entry.id]).expect(200);

      for (const [body, field] of [
        [{ validatedMinutes: 0, justification: JUSTIFICATION }, "validatedMinutes"],
        [{ validatedMinutes: 1441, justification: JUSTIFICATION }, "validatedMinutes"],
        [{ validatedMinutes: 1.5, justification: JUSTIFICATION }, "validatedMinutes"],
        [{ justification: JUSTIFICATION }, "validatedMinutes"],
        [{ validatedMinutes: 120 }, "justification"],
        [{ validatedMinutes: 120, justification: "   " }, "justification"],
        [{ validatedMinutes: 120, justification: "a".repeat(501) }, "justification"],
      ] as const) {
        const res = await revise(coordinator, entry.id, body).expect(400);
        expect(res.body.error).toBe("VALIDATION_FAILED");
        expect(fieldsOf(res.body as { details?: FieldError[] })).toEqual([field]);
      }
      expect(await reviewRowOf(entry.id)).toMatchObject({
        status: "approved",
        declared_minutes: 240,
        validated_minutes: 240,
        review_note: null,
        reviewed_by_id: coordinator.id,
      });
      expect((await eventsOf(dataSource, entry.id)).map((event) => event.type)).toEqual([
        "created",
        "approved",
      ]);
    });

    it("writes only the validated minutes and the justification: date, activity, category, notes, declared minutes, status and origin of the body are ignored", async () => {
      const entry = await logOwn(memberTech, { declaredMinutes: 240, notes: "Ata na pasta." });
      await validate(coordinator, [entry.id]).expect(200);
      const declaredBefore = await declaredRowOf(entry.id);

      const res = await revise(coordinator, entry.id, {
        ...BODY,
        date: "2026-01-01",
        activity: "Outra atividade",
        category: "meeting",
        notes: "Outra nota",
        declaredMinutes: 30,
        status: "rejected",
        origin: "attendance",
        reviewedById: memberTech.id,
      }).expect(200);

      expect(res.body).toMatchObject({
        status: "adjusted",
        declaredMinutes: 240,
        validatedMinutes: 120,
        reviewedById: coordinator.id,
      });
      expect(await declaredRowOf(entry.id)).toEqual(declaredBefore);
      expect(declaredBefore).toMatchObject({
        date: "2026-03-10",
        activity: "Planejamento da aula de teclado e mouse",
        category: "planning",
        declared_minutes: 240,
        notes: "Ata na pasta.",
        origin: "manual",
        created_by_id: memberTech.id,
      });
    });

    it("answers 404 HOUR_ENTRY_NOT_FOUND for an unknown, malformed, removed and reversed entry, and writes nothing", async () => {
      const removed = await logOwn(memberTech);
      await removeOwn(memberTech, removed.id).expect(204);
      const { lesson } = await setUpLesson();
      const attendance = await recordPresence(memberTech2, lesson);
      await reverseEntry(attendance);

      for (const id of [UNKNOWN_ID, "not-a-uuid", removed.id, attendance]) {
        const res = await revise(coordinator, id, BODY).expect(404);
        expect(res.body).toMatchObject({
          statusCode: 404,
          error: "HOUR_ENTRY_NOT_FOUND",
          message: "Hour entry not found.",
        });
      }
      expect((await eventsOf(dataSource, removed.id)).map((event) => event.type)).toEqual([
        "created",
        "removed",
      ]);
      expect((await eventsOf(dataSource, attendance)).map((event) => event.type)).toEqual([
        "created",
        "approved",
        "reversed",
      ]);
    });

    it("answers 403 FORBIDDEN to a director and to a member, the person of the entry included, and writes nothing (CA5)", async () => {
      const entry = await logOwn(memberTech, { declaredMinutes: 240 });
      await validate(coordinator, [entry.id]).expect(200);

      for (const actor of [
        directorTech,
        directorComms,
        directorWithoutDepartment,
        memberTech,
        memberTech2,
      ]) {
        const res = await revise(actor, entry.id, BODY).expect(403);
        expect(res.body.error).toBe("FORBIDDEN");
      }
      expect(await reviewRowOf(entry.id)).toMatchObject({
        status: "approved",
        validated_minutes: 240,
        reviewed_by_id: coordinator.id,
      });
      expect((await eventsOf(dataSource, entry.id)).map((event) => event.type)).toEqual([
        "created",
        "approved",
      ]);
    });

    it("answers 401 without a session cookie", async () => {
      const entry = await logOwn(memberTech);
      await validate(coordinator, [entry.id]).expect(200);

      await request(app.getHttpServer())
        .patch(`/hour-entries/${entry.id}/revise`)
        .send(BODY)
        .expect(401);
    });

    it("emits HOUR_ENTRY_REVISED once, with the status and the minutes before and after and without the justification, and nothing for a refused revision", async () => {
      const entry = await logOwn(memberTech, { declaredMinutes: 240 });
      await adjust(coordinator, entry.id, { validatedMinutes: 120, justification: REASON }).expect(
        200,
      );
      const events = collectEvents();

      await revise(superadmin, entry.id, BODY).expect(400);
      await revise(directorTech, entry.id, { ...BODY, validatedMinutes: 180 }).expect(403);
      await revise(coordinator, UNKNOWN_ID, BODY).expect(404);
      expect(events).toEqual([]);

      const res = await revise(superadmin, entry.id, {
        validatedMinutes: 180,
        justification: REVISION,
      }).expect(200);

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        actorId: superadmin.id,
        action: AuditableAction.HOUR_ENTRY_REVISED,
        targetType: "hour_entry",
        targetId: entry.id,
        before: { status: "adjusted", validatedMinutes: 120, reviewedById: coordinator.id },
        after: {
          personId: memberTech.id,
          status: "adjusted",
          declaredMinutes: 240,
          validatedMinutes: 180,
          reviewedById: superadmin.id,
        },
      });
      expect(events[0].occurredAt.toISOString()).toBe((res.body as HourEntryBody).reviewedAt);
      expect(JSON.stringify(events[0])).not.toContain(REVISION);
      expect(JSON.stringify(events[0])).not.toContain(REASON);
    });

    it("makes a revision wait for the lock of the entry, and answers 404 when the attendance reversed the entry meanwhile (v)", async () => {
      const { lesson } = await setUpLesson();
      const attendance = await recordPresence(memberTech, lesson);

      let waiting: Promise<{ status: number; body: unknown }> | undefined;
      await dataSource.transaction(async (manager) => {
        // The reversal holds the lock of the row, still uncommitted; the revision reaches it now.
        await lessonHours.reverseEntries(manager, [attendance], coordinator.id, new Date());
        waiting = revise(coordinator, attendance, BODY).then((res) => res);
        await untilWaitingForLock(1);
      });

      const res = await waiting;
      expect(res?.status).toBe(404);
      expect(res?.body).toMatchObject({ error: "HOUR_ENTRY_NOT_FOUND" });
      expect((await eventsOf(dataSource, attendance)).map((event) => event.type)).toEqual([
        "created",
        "approved",
        "reversed",
      ]);
    });

    it("reverses a revised attendance entry from the validated minutes of the revision, not from the ones it was born with (v)", async () => {
      const { lesson } = await setUpLesson();
      const attendance = await recordPresence(memberTech, lesson);
      await revise(coordinator, attendance, BODY).expect(200);

      await reverseEntry(attendance);

      const history = await eventsOf(dataSource, attendance);
      expect(history.map((event) => event.type)).toEqual([
        "created",
        "approved",
        "adjusted",
        "reversed",
      ]);
      expect(history[3]).toMatchObject({
        from_status: "adjusted",
        to_status: null,
        from_minutes: 120,
        to_minutes: null,
      });
    });

    it("runs a revision and the reversal of the same attendance entry at once without deadlock and without two incoherent rows (v)", async () => {
      const { lesson } = await setUpLesson();
      const attendance = await recordPresence(memberTech, lesson);

      const [revision] = await Promise.all([
        revise(coordinator, attendance, { validatedMinutes: 60, justification: JUSTIFICATION }),
        reverseEntry(attendance),
      ]);

      expect([200, 404]).toContain(revision.status);
      const history = await eventsOf(dataSource, attendance);
      const reversed = history.filter((event) => event.type === "reversed");
      const adjusted = history.filter((event) => event.type === "adjusted");
      expect(reversed).toHaveLength(1);
      if (revision.status === 200) {
        expect(adjusted).toHaveLength(1);
        expect(reversed[0]).toMatchObject({ from_status: "adjusted", from_minutes: 60 });
      } else {
        expect(adjusted).toHaveLength(0);
        expect(reversed[0]).toMatchObject({ from_status: "approved", from_minutes: 90 });
      }
      expect((await entryRow(dataSource, attendance))?.deleted_at).toBeInstanceOf(Date);
    });

    it("lets the last of two simultaneous revisions win and keeps both in the history, in the order they were applied (vii)", async () => {
      const entry = await logOwn(memberTech, { declaredMinutes: 240 });
      await validate(coordinator, [entry.id]).expect(200);

      const responses = await Promise.all([
        revise(coordinator, entry.id, { validatedMinutes: 120, justification: JUSTIFICATION }),
        revise(superadmin, entry.id, { validatedMinutes: 180, justification: REVISION }),
      ]);

      expect(responses.map((res) => res.status)).toEqual([200, 200]);
      const history = await eventsOf(dataSource, entry.id);
      expect(history.map((event) => event.type)).toEqual([
        "created",
        "approved",
        "adjusted",
        "adjusted",
      ]);
      const [, , first, last] = history;
      expect(first).toMatchObject({ from_status: "approved", from_minutes: 240 });
      expect(last).toMatchObject({ from_status: "adjusted", from_minutes: first.to_minutes });
      expect([first.to_minutes, last.to_minutes].sort()).toEqual([120, 180]);
      expect(await reviewRowOf(entry.id)).toMatchObject({
        status: "adjusted",
        validated_minutes: last.to_minutes,
        review_note: last.note,
        reviewed_by_id: last.actor_id,
      });
    });
  });
});
