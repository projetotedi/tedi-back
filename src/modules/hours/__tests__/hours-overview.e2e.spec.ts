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
import {
  insertDepartment,
  insertMemberProfile,
} from "@modules/people/__tests__/fixtures/member-registration.fixture";
import { PeopleModule } from "@modules/people/people.module";
import { PeopleService } from "@modules/people/services/people.service";
import { Role } from "@shared/enums/role.enum";
import { AUDITABLE_ACTION_EVENT } from "@shared/events/auditable-action.event";
import { HttpExceptionFilter } from "@shared/filters/http-exception.filter";
import { buildValidationPipe } from "@shared/filters/validation-pipe.factory";
import { HoursModule } from "../hours.module";
import { hourEntryBody, insertPendingEntries } from "./fixtures/hour-entries.fixture";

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

process.env.JWT_SECRET = "e2e-hours-overview-secret";

const SESSION_COOKIE_NAME = "tedi_session";

const UNKNOWN_ID = "01999a3e-0000-7000-8000-000000000000";
const JUSTIFICATION = "A reunião durou duas horas, conforme a ata.";
const MARCH = { from: "2026-03-01", to: "2026-03-31" };
const CATEGORIES = ["lesson", "planning", "event", "management", "meeting", "support", "other"];
const CATEGORY_OUTSIDE_THE_ENUM = {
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
};
const MEETING_NOTE = "Reuniões de março conferidas.";

interface Actor {
  id: string;
  cookie: string;
}

interface HourEntryBody {
  id: string;
  personId: string;
  status: string;
  date: string;
  declaredMinutes: number;
  validatedMinutes: number | null;
  reviewNote: string | null;
}

interface FieldError {
  field: string;
  message: string;
}

/** The fields of the details of an error, sorted: the order of the validators is not a contract. */
function fieldsOf(body: { details?: FieldError[] }): string[] {
  return (body.details ?? []).map((detail) => detail.field).sort();
}

interface StatusTotal {
  status: string;
  entries: number;
  declaredMinutes: number;
  validatedMinutes: number;
}

interface CategoryTotal {
  category: string;
  entries: number;
  declaredMinutes: number;
  bankMinutes: number;
  pendingMinutes: number;
  note: string | null;
}

interface Summary {
  from: string | null;
  to: string | null;
  bankMinutes: number;
  byStatus: StatusTotal[];
  byCategory: CategoryTotal[];
}

interface MemberRef {
  id: string;
  name: string;
  department: { id: string; name: string } | null;
}

interface MemberTotal {
  personId: string;
  member: MemberRef | null;
  entries: number;
  declaredMinutes: number;
  bankMinutes: number;
  pendingEntries: number;
  pendingMinutes: number;
}

interface Overview {
  summary: Summary;
  members: { data: MemberTotal[]; total: number; page: number; limit: number };
}

interface MemberHours {
  member: MemberRef;
  summary: Summary;
  planningCapMinutes: number | null;
  entries: { data: HourEntryBody[]; total: number; page: number; limit: number };
}

const CSV_HEADER =
  '"Membro";"Departamento";"Categoria";"Atividade";"Data";"Horas lançadas";"Horas validadas";"Situação";"Origem";"Observação da revisão";"Revisado em"';

/** Where the cells the tests read are in a line of the file, in the order of CSV_HEADER. */
const MEMBER_COLUMN = 0;
const DEPARTMENT_COLUMN = 1;
const CATEGORY_COLUMN = 2;
const DATE_COLUMN = 4;
const DECLARED_COLUMN = 5;
const VALIDATED_COLUMN = 6;
const STATUS_COLUMN = 7;
const ACTIVITY_COLUMN = 3;
const REVIEWED_AT_COLUMN = 10;

/** The lines of an exported file without the BOM and the last line end, each as its cells. */
function csvRows(text: string): string[][] {
  const lines = text.slice(1).split("\r\n");
  expect(lines.pop()).toBe("");
  return lines.map((line) => line.slice(1, -1).split('";"'));
}

function statusOf(summary: Summary, status: string): StatusTotal {
  const total = summary.byStatus.find((item) => item.status === status);
  if (total === undefined) throw new Error(`No total for status ${status}`);
  return total;
}

function categoryOf(summary: Summary, category: string): CategoryTotal {
  const total = summary.byCategory.find((item) => item.category === category);
  if (total === undefined) throw new Error(`No total for category ${category}`);
  return total;
}

/** The four numbers of the card, by the formulas of HoursOverviewResponseDto. */
function cardNumbers(summary: Summary) {
  const adjusted = statusOf(summary, "adjusted");
  const rejected = statusOf(summary, "rejected");
  return {
    logged: summary.byStatus.reduce((sum, item) => sum + item.declaredMinutes, 0),
    validated: summary.bankMinutes,
    pending: statusOf(summary, "pending").declaredMinutes,
    adjustedOrRejected: adjusted.entries + rejected.entries,
    notAccepted: adjusted.declaredMinutes - adjusted.validatedMinutes + rejected.declaredMinutes,
  };
}

const ZERO_CARD = { logged: 0, validated: 0, pending: 0, adjustedOrRejected: 0, notAccepted: 0 };

/** A category without entries in the reading, with the observation it may still carry. */
function zeroCategory(category: string, note: string | null = null): CategoryTotal {
  return { category, entries: 0, declaredMinutes: 0, bankMinutes: 0, pendingMinutes: 0, note };
}

describe("hours views (e2e)", () => {
  let app: INestApplication;
  let module: TestingModule;
  let dataSource: DataSource;
  let peopleService: PeopleService;
  let jwtService: JwtService;
  let eventEmitter: EventEmitter2;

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
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await dataSource.query(
      `TRUNCATE TABLE hour_entry_events, hour_entries, invites, departments, people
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

  async function validate(ids: string[]): Promise<void> {
    await request(app.getHttpServer())
      .patch("/hour-entries/validate")
      .set("Cookie", superadmin.cookie)
      .send({ ids })
      .expect(200);
  }

  async function adjust(id: string, validatedMinutes: number): Promise<void> {
    await request(app.getHttpServer())
      .patch(`/hour-entries/${id}/adjust`)
      .set("Cookie", superadmin.cookie)
      .send({ validatedMinutes, justification: JUSTIFICATION })
      .expect(200);
  }

  async function reject(id: string): Promise<void> {
    await request(app.getHttpServer())
      .patch(`/hour-entries/${id}/reject`)
      .set("Cookie", superadmin.cookie)
      .send({ reason: "Fora do projeto." })
      .expect(200);
  }

  function overviewOf(actor: Actor, query: Record<string, string | number> = {}) {
    return request(app.getHttpServer())
      .get("/hours/overview")
      .query(query)
      .set("Cookie", actor.cookie);
  }

  function memberHoursOf(actor: Actor, id: string, query: Record<string, string | number> = {}) {
    return request(app.getHttpServer())
      .get(`/members/${id}/hours`)
      .query(query)
      .set("Cookie", actor.cookie);
  }

  async function overviewBody(actor: Actor, query: Record<string, string> = {}): Promise<Overview> {
    return (await overviewOf(actor, query).expect(200)).body as Overview;
  }

  async function memberHoursBody(
    actor: Actor,
    id: string,
    query: Record<string, string> = {},
  ): Promise<MemberHours> {
    return (await memberHoursOf(actor, id, query).expect(200)).body as MemberHours;
  }

  async function putNote(memberId: string, category: string, note: string): Promise<void> {
    await request(app.getHttpServer())
      .put(`/members/${memberId}/hours/notes`)
      .set("Cookie", coordinator.cookie)
      .send({ category, note })
      .expect(200);
  }

  /**
   * Ana (tech): 240 adjusted to 120, 60 approved, 90 pending. Bruno (tech): 300 rejected. Clara
   * (comms): 150 and 150 pending. All in March 2026.
   */
  async function logTheMonth(): Promise<void> {
    const anaMeeting = await logOwn(memberTech, { category: "meeting", declaredMinutes: 240 });
    const anaApproved = await logOwn(memberTech, { declaredMinutes: 60 });
    await logOwn(memberTech, { declaredMinutes: 90 });
    const brunoRejected = await logOwn(memberTech2, { declaredMinutes: 300 });
    await logOwn(memberComms, { declaredMinutes: 150 });
    await logOwn(memberComms, { declaredMinutes: 150, date: "2026-03-20" });
    await adjust(anaMeeting.id, 120);
    await validate([anaApproved.id]);
    await reject(brunoRejected.id);
  }

  describe("GET /hours/overview", () => {
    it("totals the period for coordination and lists the members with pending first (CA1)", async () => {
      await logTheMonth();

      const res = await overviewOf(coordinator, MARCH).expect(200);
      const overview = res.body as Overview;

      expect(overview.summary).toMatchObject({ from: "2026-03-01", to: "2026-03-31" });
      expect(statusOf(overview.summary, "pending")).toEqual({
        status: "pending",
        entries: 3,
        declaredMinutes: 390,
        validatedMinutes: 0,
      });
      expect(cardNumbers(overview.summary)).toEqual({
        logged: 990,
        validated: 180,
        pending: 390,
        adjustedOrRejected: 2,
        notAccepted: 420,
      });

      expect(overview.members).toMatchObject({ total: 3, page: 1, limit: 20 });
      expect(overview.members.data).toEqual([
        {
          personId: memberComms.id,
          member: {
            id: memberComms.id,
            name: "Clara Nunes",
            department: { id: comms, name: "Comunicação" },
          },
          entries: 2,
          declaredMinutes: 300,
          bankMinutes: 0,
          pendingEntries: 2,
          pendingMinutes: 300,
        },
        {
          personId: memberTech.id,
          member: {
            id: memberTech.id,
            name: "Ana Souza",
            department: { id: tech, name: "Tecnologia" },
          },
          entries: 3,
          declaredMinutes: 390,
          bankMinutes: 180,
          pendingEntries: 1,
          pendingMinutes: 90,
        },
        {
          personId: memberTech2.id,
          member: {
            id: memberTech2.id,
            name: "Bruno Lima",
            department: { id: tech, name: "Tecnologia" },
          },
          entries: 1,
          declaredMinutes: 300,
          bankMinutes: 0,
          pendingEntries: 0,
          pendingMinutes: 0,
        },
      ]);
    });

    it("shows a director only the members and the totals of her own department (CA3)", async () => {
      await logTheMonth();
      await logOwn(directorTech, { declaredMinutes: 30 });

      const res = await overviewOf(directorTech, MARCH).expect(200);
      const overview = res.body as Overview;

      expect(overview.members.data.map((line) => line.personId)).toEqual([
        memberTech.id,
        directorTech.id,
        memberTech2.id,
      ]);
      expect(overview.members.total).toBe(3);
      expect(cardNumbers(overview.summary)).toEqual({
        logged: 720,
        validated: 180,
        pending: 120,
        adjustedOrRejected: 2,
        notAccepted: 420,
      });

      const otherDepartment = await overviewOf(directorComms, MARCH).expect(200);
      expect((otherDepartment.body as Overview).members.data.map((line) => line.personId)).toEqual([
        memberComms.id,
      ]);
    });

    it("searches the members by name or RA, ignoring case and accents, and the totals follow the search", async () => {
      await logTheMonth();

      const byName = (await overviewOf(coordinator, { ...MARCH, search: "SÓUZA" }).expect(200))
        .body as Overview;
      expect(byName.members.data.map((line) => line.personId)).toEqual([memberTech.id]);
      expect(byName.summary.bankMinutes).toBe(180);
      expect(cardNumbers(byName.summary).logged).toBe(390);

      const byRa = (await overviewOf(coordinator, { ...MARCH, search: "a3" }).expect(200))
        .body as Overview;
      expect(byRa.members.data.map((line) => line.personId)).toEqual([memberComms.id]);
      expect(cardNumbers(byRa.summary).logged).toBe(300);

      const inDepartment = (await overviewOf(directorTech, { search: "Clara" }).expect(200))
        .body as Overview;
      expect(inDepartment.members.data).toEqual([]);
      expect(cardNumbers(inDepartment.summary).logged).toBe(0);
    });

    it("lists coordination without member profile with her own entries and department null, and leaves members without entries in the period out", async () => {
      await logOwn(coordinator, { declaredMinutes: 45 });
      await logOwn(memberTech, { date: "2026-02-10" });

      const res = await overviewOf(coordinator, MARCH).expect(200);
      const overview = res.body as Overview;

      expect(overview.members.data).toEqual([
        expect.objectContaining({
          personId: coordinator.id,
          member: { id: coordinator.id, name: "Carla Coordenadora", department: null },
          pendingMinutes: 45,
        }),
      ]);
      expect(overview.members.total).toBe(1);
    });

    it("paginates with a stable order and counts every member of the period", async () => {
      for (const actor of [memberTech, memberTech2, memberComms]) {
        await logOwn(actor, { declaredMinutes: 150 });
      }
      const byId = [memberTech.id, memberTech2.id, memberComms.id].sort();

      const first = (await overviewOf(coordinator, { page: 1, limit: 2 }).expect(200))
        .body as Overview;
      const second = (await overviewOf(coordinator, { page: 2, limit: 2 }).expect(200))
        .body as Overview;

      expect(first.members).toMatchObject({ total: 3, page: 1, limit: 2 });
      expect(second.members).toMatchObject({ total: 3, page: 2, limit: 2 });
      expect([...first.members.data, ...second.members.data].map((line) => line.personId)).toEqual(
        byId,
      );
    });

    it("leaves removed entries and entries outside the period out", async () => {
      await logOwn(memberTech, { declaredMinutes: 60 });
      await logOwn(memberTech, { declaredMinutes: 30, date: "2026-02-28" });
      await logOwn(memberTech, { declaredMinutes: 20, date: "2026-04-01" });
      const removed = await logOwn(memberTech, { declaredMinutes: 500 });
      await request(app.getHttpServer())
        .delete(`/me/hour-entries/${removed.id}`)
        .set("Cookie", memberTech.cookie)
        .expect(204);

      const overview = (await overviewOf(coordinator, MARCH).expect(200)).body as Overview;

      expect(cardNumbers(overview.summary).logged).toBe(60);
      expect(overview.members.data).toEqual([
        expect.objectContaining({ personId: memberTech.id, entries: 1, declaredMinutes: 60 }),
      ]);

      const open = (await overviewOf(coordinator).expect(200)).body as Overview;
      expect(cardNumbers(open.summary).logged).toBe(110);
    });

    it("returns numbers, not strings, for every total", async () => {
      await logTheMonth();

      const overview = (await overviewOf(coordinator).expect(200)).body as Overview;

      expect(typeof overview.summary.bankMinutes).toBe("number");
      for (const total of overview.summary.byStatus) {
        expect(typeof total.entries).toBe("number");
        expect(typeof total.declaredMinutes).toBe("number");
        expect(typeof total.validatedMinutes).toBe("number");
      }
      for (const line of overview.members.data) {
        for (const value of [
          line.entries,
          line.declaredMinutes,
          line.bankMinutes,
          line.pendingEntries,
          line.pendingMinutes,
        ]) {
          expect(typeof value).toBe("number");
        }
      }
      expect(typeof overview.members.total).toBe("number");
    });

    it("narrows the totals and the members to the category, combined with the period (GUS-177 CA1)", async () => {
      await logTheMonth();
      await logOwn(memberComms, { category: "meeting", declaredMinutes: 45, date: "2026-04-02" });
      const unfiltered = await overviewBody(coordinator, MARCH);

      const meeting = await overviewBody(coordinator, { ...MARCH, category: "meeting" });
      expect(meeting.summary).toMatchObject({ from: "2026-03-01", to: "2026-03-31" });
      expect(cardNumbers(meeting.summary)).toEqual({
        logged: 240,
        validated: 120,
        pending: 0,
        adjustedOrRejected: 1,
        notAccepted: 120,
      });
      expect(meeting.summary.byCategory).toHaveLength(7);
      expect(categoryOf(meeting.summary, "meeting")).toEqual(
        categoryOf(unfiltered.summary, "meeting"),
      );
      expect(categoryOf(meeting.summary, "planning")).toEqual(zeroCategory("planning"));
      expect(meeting.members).toEqual({
        data: [
          {
            personId: memberTech.id,
            member: {
              id: memberTech.id,
              name: "Ana Souza",
              department: { id: tech, name: "Tecnologia" },
            },
            entries: 1,
            declaredMinutes: 240,
            bankMinutes: 120,
            pendingEntries: 0,
            pendingMinutes: 0,
          },
        ],
        total: 1,
        page: 1,
        limit: 20,
      });

      const meetingAnyDay = await overviewBody(coordinator, { category: "meeting" });
      expect(cardNumbers(meetingAnyDay.summary).logged).toBe(285);
      expect(meetingAnyDay.members.total).toBe(2);
      expect(
        meetingAnyDay.members.data.map((line) => [line.personId, line.pendingMinutes]),
      ).toEqual([
        [memberComms.id, 45],
        [memberTech.id, 0],
      ]);

      const planning = await overviewBody(coordinator, { ...MARCH, category: "planning" });
      expect(cardNumbers(planning.summary)).toEqual({
        logged: 750,
        validated: 60,
        pending: 390,
        adjustedOrRejected: 1,
        notAccepted: 300,
      });
      expect(planning.members.total).toBe(3);
      expect(planning.members.data).toEqual([
        expect.objectContaining({
          personId: memberComms.id,
          entries: 2,
          declaredMinutes: 300,
          bankMinutes: 0,
          pendingEntries: 2,
          pendingMinutes: 300,
        }),
        expect.objectContaining({
          personId: memberTech.id,
          entries: 2,
          declaredMinutes: 150,
          bankMinutes: 60,
          pendingEntries: 1,
          pendingMinutes: 90,
        }),
        expect.objectContaining({
          personId: memberTech2.id,
          entries: 1,
          declaredMinutes: 300,
          bankMinutes: 0,
          pendingEntries: 0,
          pendingMinutes: 0,
        }),
      ]);
    });

    it("sums, over the seven categories, the totals of the overview without a category, which stays as it was (GUS-177 CA2)", async () => {
      await logTheMonth();

      const unfiltered = await overviewBody(coordinator, MARCH);
      expect(cardNumbers(unfiltered.summary)).toEqual({
        logged: 990,
        validated: 180,
        pending: 390,
        adjustedOrRejected: 2,
        notAccepted: 420,
      });
      expect(unfiltered.members.total).toBe(3);

      const cards: Array<ReturnType<typeof cardNumbers>> = [];
      for (const category of CATEGORIES) {
        const filtered = await overviewBody(coordinator, { ...MARCH, category });
        cards.push(cardNumbers(filtered.summary));
        expect(categoryOf(filtered.summary, category)).toEqual(
          categoryOf(unfiltered.summary, category),
        );
      }
      const summed = (key: keyof typeof ZERO_CARD) =>
        cards.reduce((total, card) => total + card[key], 0);
      expect({
        logged: summed("logged"),
        validated: summed("validated"),
        pending: summed("pending"),
        adjustedOrRejected: summed("adjustedOrRejected"),
        notAccepted: summed("notAccepted"),
      }).toEqual(cardNumbers(unfiltered.summary));

      for (const category of ["event", "lesson"]) {
        const empty = await overviewBody(coordinator, { ...MARCH, category });
        expect(empty.members).toEqual({ data: [], total: 0, page: 1, limit: 20 });
        expect(empty.summary).toMatchObject({
          from: "2026-03-01",
          to: "2026-03-31",
          bankMinutes: 0,
        });
        expect(cardNumbers(empty.summary)).toEqual(ZERO_CARD);
        expect(empty.summary.byCategory).toEqual(CATEGORIES.map((item) => zeroCategory(item)));
      }
    });

    it("narrows the department of a director and the search to the category too (GUS-177 CA1)", async () => {
      await logTheMonth();

      const department = await overviewBody(directorTech, { ...MARCH, category: "planning" });
      expect(department.members.data.map((line) => line.personId)).toEqual([
        memberTech.id,
        memberTech2.id,
      ]);
      expect(cardNumbers(department.summary).logged).toBe(450);

      const searched = await overviewBody(coordinator, {
        ...MARCH,
        category: "planning",
        search: "a3",
      });
      expect(searched.members.data.map((line) => line.personId)).toEqual([memberComms.id]);
      expect(cardNumbers(searched.summary).logged).toBe(300);

      const nobody = await overviewBody(directorWithoutDepartment, {
        ...MARCH,
        category: "planning",
      });
      expect(nobody.members).toEqual({ data: [], total: 0, page: 1, limit: 20 });
      expect(cardNumbers(nobody.summary)).toEqual(ZERO_CARD);
    });

    it("answers 400 VALIDATION_FAILED with the field for a category outside the enum", async () => {
      const res = await overviewOf(coordinator, { ...MARCH, category: "class" }).expect(400);

      expect(res.body).toEqual(CATEGORY_OUTSIDE_THE_ENUM);
    });

    it("answers 400 VALIDATION_FAILED for a search over 100 characters and a limit of 0, with the fields", async () => {
      const res = await overviewOf(coordinator, { search: "a".repeat(101), limit: 0 }).expect(400);

      expect(res.body.error).toBe("VALIDATION_FAILED");
      expect(fieldsOf(res.body as { details?: FieldError[] })).toEqual(["limit", "search"]);
    });

    it("answers 403 FORBIDDEN to a member, an empty overview to a director without department, and 400 INVALID_PERIOD", async () => {
      await logTheMonth();

      const member = await overviewOf(memberTech).expect(403);
      expect(member.body.error).toBe("FORBIDDEN");

      const empty = (await overviewOf(directorWithoutDepartment, MARCH).expect(200))
        .body as Overview;
      expect(empty.members).toEqual({ data: [], total: 0, page: 1, limit: 20 });
      expect(cardNumbers(empty.summary).logged).toBe(0);

      const invalid = await overviewOf(coordinator, {
        from: "2026-03-31",
        to: "2026-03-01",
      }).expect(400);
      expect(invalid.body).toMatchObject({
        error: "INVALID_PERIOD",
        details: [{ field: "to", message: "to must be on or after from" }],
      });
    });
  });

  describe("GET /hours/export", () => {
    function exportOf(actor: Actor, query: Record<string, string> = {}) {
      return request(app.getHttpServer())
        .get("/hours/export")
        .query(query)
        .set("Cookie", actor.cookie);
    }

    it("exports the entries of the period as CSV in Portuguese: BOM, header, one line per entry, text/csv and the file name", async () => {
      const meeting = await logOwn(memberTech, {
        category: "meeting",
        declaredMinutes: 240,
        date: "2026-03-12",
        notes: "Nota pessoal.",
      });
      const planning = await logOwn(memberComms, { declaredMinutes: 90, date: "2026-03-10" });
      await logOwn(memberTech, { date: "2026-04-01" });
      await adjust(meeting.id, 120);

      const res = await exportOf(coordinator, { ...MARCH, format: "csv" }).expect(200);

      expect(res.headers["content-type"]).toMatch(/^text\/csv/);
      expect(res.headers["content-disposition"]).toBe(
        'attachment; filename="planilha_de_horas_membros_2026-03-01_2026-03-31.csv"',
      );
      expect(res.text.startsWith("\uFEFF" + CSV_HEADER + "\r\n")).toBe(true);
      // By member (GUS-205): Ana, whose entry is of the 12th, comes before Clara, of the 10th.
      const rows = csvRows(res.text);
      expect(rows).toHaveLength(3);
      expect(rows[1].slice(0, REVIEWED_AT_COLUMN)).toEqual([
        "Ana Souza",
        "Tecnologia",
        "Reunião",
        "Planejamento da aula de teclado e mouse",
        "12/03/2026",
        "04:00",
        "02:00",
        "Ajustado",
        "Lançado pelo membro",
        JUSTIFICATION,
      ]);
      expect(rows[1][REVIEWED_AT_COLUMN]).toMatch(/^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/);
      // The last column is the review: no id of the entry in the file (QA of 28/11).
      expect(rows[1]).toHaveLength(REVIEWED_AT_COLUMN + 1);
      expect(rows[2]).toEqual([
        "Clara Nunes",
        "Comunicação",
        "Planejamento",
        "Planejamento da aula de teclado e mouse",
        "10/03/2026",
        "01:30",
        "",
        "Pendente",
        "Lançado pelo membro",
        "",
        "",
      ]);
      expect(res.text).not.toContain(meeting.id);
      expect(res.text).not.toContain(planning.id);
      expect(res.text).not.toContain("Nota pessoal.");
    });

    it("groups the lines by member in alphabetical order ignoring case and accents, each member by date (GUS-205)", async () => {
      const fabio = await createActor("Fábio Reis", Role.MEMBER, tech);
      const erica = await createActor("érica Melo", Role.MEMBER, tech);
      const angela = await createActor("Ângela Prado", Role.MEMBER, tech);
      const namesake = await createActor("Ana Souza", Role.MEMBER, comms);
      // The dates run in the reverse order of the names, and each member logs her latest day first.
      const logged: Array<[Actor, string[]]> = [
        [fabio, ["2026-03-03", "2026-03-01"]],
        [erica, ["2026-03-25", "2026-03-24"]],
        [angela, ["2026-03-28", "2026-03-27"]],
        [memberTech2, ["2026-03-26"]],
        [memberTech, ["2026-03-20", "2026-03-05"]],
        [namesake, ["2026-03-15", "2026-03-02"]],
      ];
      for (const [actor, dates] of logged) {
        for (const date of dates) await logOwn(actor, { date });
      }

      const res = await exportOf(coordinator).expect(200);

      // The two Ana Souza are told apart by the id of the person: one block each, and the dates of
      // the two would interleave if the file were ordered by the name and the date only.
      const anas = [
        { id: memberTech.id, department: "Tecnologia", dates: ["05/03/2026", "20/03/2026"] },
        { id: namesake.id, department: "Comunicação", dates: ["02/03/2026", "15/03/2026"] },
      ].sort((a, b) => (a.id < b.id ? -1 : 1));
      const rows = csvRows(res.text).slice(1);
      expect(
        rows.map((row) => [row[MEMBER_COLUMN], row[DEPARTMENT_COLUMN], row[DATE_COLUMN]]),
      ).toEqual([
        ["Ana Souza", anas[0].department, anas[0].dates[0]],
        ["Ana Souza", anas[0].department, anas[0].dates[1]],
        ["Ana Souza", anas[1].department, anas[1].dates[0]],
        ["Ana Souza", anas[1].department, anas[1].dates[1]],
        ["Ângela Prado", "Tecnologia", "27/03/2026"],
        ["Ângela Prado", "Tecnologia", "28/03/2026"],
        ["Bruno Lima", "Tecnologia", "26/03/2026"],
        ["érica Melo", "Tecnologia", "24/03/2026"],
        ["érica Melo", "Tecnologia", "25/03/2026"],
        ["Fábio Reis", "Tecnologia", "01/03/2026"],
        ["Fábio Reis", "Tecnologia", "03/03/2026"],
      ]);
    });

    it("writes every status and category in Portuguese with hours as hh:mm, and no code of the API in the file (HOR-10)", async () => {
      await logTheMonth();

      const res = await exportOf(coordinator, MARCH).expect(200);

      const rows = csvRows(res.text).slice(1);
      expect(new Set(rows.map((row) => row[STATUS_COLUMN]))).toEqual(
        new Set(["Pendente", "Aprovado", "Ajustado", "Rejeitado"]),
      );
      const cells = rows.map((row) => [
        row[MEMBER_COLUMN],
        row[CATEGORY_COLUMN],
        row[DECLARED_COLUMN],
        row[VALIDATED_COLUMN],
        row[STATUS_COLUMN],
      ]);
      expect(cells.sort()).toEqual([
        ["Ana Souza", "Planejamento", "01:00", "01:00", "Aprovado"],
        ["Ana Souza", "Planejamento", "01:30", "", "Pendente"],
        ["Ana Souza", "Reunião", "04:00", "02:00", "Ajustado"],
        ["Bruno Lima", "Planejamento", "05:00", "00:00", "Rejeitado"],
        ["Clara Nunes", "Planejamento", "02:30", "", "Pendente"],
        ["Clara Nunes", "Planejamento", "02:30", "", "Pendente"],
      ]);
      expect(res.text).not.toMatch(
        /"(pending|approved|adjusted|rejected|planning|meeting|manual|on_behalf|attendance)"/,
      );
    });

    it("exports to a director only the entries of her own department", async () => {
      await logOwn(memberTech, { activity: "Da Ana" });
      await logOwn(directorTech, { activity: "Do Diego" });
      await logOwn(memberComms, { activity: "Da Clara" });
      await logOwn(coordinator, { activity: "Da Carla" });

      const res = await exportOf(directorTech).expect(200);

      const rows = csvRows(res.text).slice(1);
      // Clara and Carla stay out (GUS-205 CA5); Ana Souza comes before Diego Diretor, by member.
      expect(rows.map((row) => row[ACTIVITY_COLUMN])).toEqual(["Da Ana", "Do Diego"]);
      expect(rows.every((row) => row[DEPARTMENT_COLUMN] === "Tecnologia")).toBe(true);
      expect(res.headers["content-disposition"]).toBe(
        'attachment; filename="planilha_de_horas_membros_start_end.csv"',
      );

      const empty = await exportOf(directorWithoutDepartment).expect(200);
      expect(empty.text).toBe("\uFEFF" + CSV_HEADER + "\r\n");
    });

    it("escapes quotes, semicolons and line breaks, and neutralizes a formula in the activity", async () => {
      await logOwn(memberTech, { activity: '=HYPERLINK("http://example.com")' });
      await logOwn(memberTech, { activity: 'Aula; "extra"\nsegunda linha', date: "2026-03-11" });

      const res = await exportOf(coordinator).expect(200);

      expect(res.text).toContain('"\'=HYPERLINK(""http://example.com"")"');
      expect(res.text).toContain('"Aula; ""extra""\nsegunda linha"');
      expect(res.text.split("\r\n")).toHaveLength(4);
    });

    it("exports more entries than one batch, each once, grouped by member in name order and by date and id within each (GUS-205)", async () => {
      const erica = await createActor("érica Melo", Role.MEMBER, tech);
      const angela = await createActor("Ângela Prado", Role.MEMBER, tech);
      const fabio = await createActor("Fábio Reis", Role.MEMBER, tech);
      await insertPendingEntries(dataSource, {
        personId: erica.id,
        date: "2026-03-10",
        declaredMinutes: 30,
        count: 501,
      });
      await logOwn(angela, { date: "2026-03-12", activity: "Da Ângela, dia 12" });
      await logOwn(angela, { date: "2026-03-11", activity: "Da Ângela, dia 11" });
      await logOwn(memberTech2, { date: "2026-03-13", activity: "Do Bruno" });
      // The day of Fábio is BEFORE the one Érica ends on: the cursor starts over for each member.
      await logOwn(fabio, { date: "2026-03-09", activity: "Do Fábio" });

      const res = await exportOf(coordinator).expect(200);

      // The file has no id: each entry is told apart by member and activity ("Planejamento <n>"
      // for the 501 of the same day), and the order of the same day is the one of the ids in the
      // table. Érica is the third member: her 501 lines come after the 3 of Ângela and Bruno.
      const rows = csvRows(res.text).slice(1);
      expect(rows).toHaveLength(505);
      const cellsOf = (row: string[]) => [row[MEMBER_COLUMN], row[ACTIVITY_COLUMN]];
      expect(new Set(rows.map((row) => cellsOf(row).join("|"))).size).toBe(505);
      expect(rows.slice(0, 3).map(cellsOf)).toEqual([
        ["Ângela Prado", "Da Ângela, dia 11"],
        ["Ângela Prado", "Da Ângela, dia 12"],
        ["Bruno Lima", "Do Bruno"],
      ]);
      const byId: Array<{ activity: string }> = await dataSource.query(
        `SELECT activity FROM hour_entries WHERE person_id = $1 AND date = '2026-03-10' ORDER BY id`,
        [erica.id],
      );
      expect(rows.slice(3, 504).map((row) => row[ACTIVITY_COLUMN])).toEqual(
        byId.map((row) => row.activity),
      );
      expect(rows.slice(3, 504).every((row) => row[MEMBER_COLUMN] === "érica Melo")).toBe(true);
      expect(cellsOf(rows[504])).toEqual(["Fábio Reis", "Do Fábio"]);
    });

    it("puts the lines of a person the people module no longer finds at the end, with name and department empty", async () => {
      // Aaron would come first by the name, but he is removed from the people after logging.
      const aaron = await createActor("Aaron Alves", Role.MEMBER, tech);
      await logOwn(aaron, { activity: "Do Aaron" });
      await logOwn(memberTech, { activity: "Da Ana" });
      await logOwn(memberTech2, { activity: "Do Bruno" });
      await dataSource.query(`UPDATE people SET deleted_at = now() WHERE id = $1`, [aaron.id]);

      const res = await exportOf(coordinator).expect(200);

      const rows = csvRows(res.text).slice(1);
      expect(
        rows.map((row) => [row[MEMBER_COLUMN], row[DEPARTMENT_COLUMN], row[ACTIVITY_COLUMN]]),
      ).toEqual([
        ["Ana Souza", "Tecnologia", "Da Ana"],
        ["Bruno Lima", "Tecnologia", "Do Bruno"],
        ["", "", "Do Aaron"],
      ]);
    });

    it("answers 400 VALIDATION_FAILED for format=xlsx and 400 INVALID_PERIOD as JSON, before any byte of CSV", async () => {
      const xlsx = await exportOf(coordinator, { format: "xlsx" }).expect(400);
      expect(xlsx.headers["content-type"]).toMatch(/^application\/json/);
      expect(xlsx.body.error).toBe("VALIDATION_FAILED");
      expect(xlsx.body.details).toEqual([expect.objectContaining({ field: "format" })]);

      const invalid = await exportOf(coordinator, { from: "2026-03-31", to: "2026-03-01" }).expect(
        400,
      );
      expect(invalid.headers["content-type"]).toMatch(/^application\/json/);
      expect(invalid.body.error).toBe("INVALID_PERIOD");
    });

    it("leaves removed entries out of the file", async () => {
      await logOwn(memberTech, { activity: "Mantido" });
      const removed = await logOwn(memberTech, { activity: "Removido" });
      await request(app.getHttpServer())
        .delete(`/me/hour-entries/${removed.id}`)
        .set("Cookie", memberTech.cookie)
        .expect(204);

      const res = await exportOf(coordinator).expect(200);

      expect(
        csvRows(res.text)
          .slice(1)
          .map((row) => row[ACTIVITY_COLUMN]),
      ).toEqual(["Mantido"]);
    });

    it("answers 403 FORBIDDEN to a member", async () => {
      const res = await exportOf(memberTech).expect(403);

      expect(res.body.error).toBe("FORBIDDEN");
    });
  });

  describe("GET /members/:id/hours", () => {
    it("answers the member, the totals, the hours by category and the entries of the period (CA2: the adjustment with its justification)", async () => {
      const meeting = await logOwn(memberTech, {
        category: "meeting",
        declaredMinutes: 240,
        date: "2026-03-12",
      });
      const planning = await logOwn(memberTech, { declaredMinutes: 90, date: "2026-03-10" });
      await logOwn(memberTech, { declaredMinutes: 60, date: "2026-04-02" });
      await logOwn(memberTech2, { declaredMinutes: 30 });
      await adjust(meeting.id, 120);

      const res = await memberHoursOf(coordinator, memberTech.id, MARCH).expect(200);
      const hours = res.body as MemberHours;

      expect(hours.member).toEqual({
        id: memberTech.id,
        name: "Ana Souza",
        department: { id: tech, name: "Tecnologia" },
      });
      expect(hours.summary).toMatchObject({
        from: "2026-03-01",
        to: "2026-03-31",
        bankMinutes: 120,
      });
      expect(categoryOf(hours.summary, "meeting")).toEqual({
        category: "meeting",
        entries: 1,
        declaredMinutes: 240,
        bankMinutes: 120,
        pendingMinutes: 0,
        note: null,
      });
      expect(categoryOf(hours.summary, "planning")).toMatchObject({ pendingMinutes: 90 });
      expect(hours.summary.byCategory).toHaveLength(7);
      expect(hours.entries).toMatchObject({ total: 2, page: 1, limit: 20 });
      expect(hours.entries.data.map((entry) => entry.id)).toEqual([meeting.id, planning.id]);
      expect(hours.entries.data[0]).toMatchObject({
        status: "adjusted",
        declaredMinutes: 240,
        validatedMinutes: 120,
        reviewNote: JUSTIFICATION,
      });
    });

    it("GET /members/:id/hours answers planningCapMinutes 1200, whatever the period and the category (GUS-200)", async () => {
      await logOwn(memberTech, { declaredMinutes: 90, date: "2026-03-10" });

      const queries: Array<Record<string, string>> = [
        {},
        MARCH,
        { ...MARCH, category: "planning" },
        { category: "event" },
      ];
      for (const query of queries) {
        const hours = await memberHoursBody(coordinator, memberTech.id, query);

        expect(hours.planningCapMinutes).toBe(1200);
      }
      const withoutEntries = await memberHoursBody(coordinator, memberTech2.id, MARCH);
      expect(withoutEntries.planningCapMinutes).toBe(1200);
    });

    it("GET /hours/overview and GET /me/hours/summary have no planningCapMinutes (GUS-200)", async () => {
      await logOwn(memberTech, { declaredMinutes: 90, date: "2026-03-10" });

      const overview = await overviewOf(coordinator, MARCH).expect(200);
      expect(overview.body).not.toHaveProperty("planningCapMinutes");
      expect(overview.body.summary).not.toHaveProperty("planningCapMinutes");

      const mine = await request(app.getHttpServer())
        .get("/me/hours/summary")
        .query(MARCH)
        .set("Cookie", memberTech.cookie)
        .expect(200);
      expect(mine.body).not.toHaveProperty("planningCapMinutes");
      expect(mine.body.bankMinutes).toEqual(expect.any(Number));

      const member = await memberHoursBody(coordinator, memberTech.id, MARCH);
      expect(member.summary).not.toHaveProperty("planningCapMinutes");
    });

    it("lets a director read a member of her department and answers 403 FORBIDDEN_SCOPE for another department", async () => {
      await memberHoursOf(directorTech, memberTech.id).expect(200);
      await memberHoursOf(directorTech, directorTech.id).expect(200);

      const res = await memberHoursOf(directorTech, memberComms.id).expect(403);
      expect(res.body).toMatchObject({ statusCode: 403, error: "FORBIDDEN_SCOPE" });
      await memberHoursOf(directorWithoutDepartment, memberTech.id).expect(403);
      await memberHoursOf(directorTech, coordinator.id).expect(403);
    });

    it("opens the hours of coordination without member profile for coordination", async () => {
      await logOwn(coordinator, { declaredMinutes: 45 });

      const res = await memberHoursOf(superadmin, coordinator.id).expect(200);

      expect((res.body as MemberHours).member).toEqual({
        id: coordinator.id,
        name: "Carla Coordenadora",
        department: null,
      });
      expect((res.body as MemberHours).entries.total).toBe(1);
    });

    it("answers 400 INVALID_PERIOD and 400 VALIDATION_FAILED for a bad period or page", async () => {
      const invalid = await memberHoursOf(coordinator, memberTech.id, {
        from: "2026-03-31",
        to: "2026-03-01",
      }).expect(400);
      expect(invalid.body).toMatchObject({
        error: "INVALID_PERIOD",
        details: [{ field: "to", message: "to must be on or after from" }],
      });

      const malformed = await memberHoursOf(coordinator, memberTech.id, {
        limit: 101,
        to: "2026-02-30",
      }).expect(400);
      expect(malformed.body.error).toBe("VALIDATION_FAILED");
      expect(fieldsOf(malformed.body as { details?: FieldError[] })).toEqual(["limit", "to"]);
    });

    it("answers 404 MEMBER_NOT_FOUND for a student, an unknown id and a malformed id, and 403 FORBIDDEN to a member", async () => {
      const student = await peopleService.save({ name: "Estudante" });

      for (const id of [student.id, UNKNOWN_ID, "not-a-uuid"]) {
        const res = await memberHoursOf(coordinator, id).expect(404);
        expect(res.body).toMatchObject({
          statusCode: 404,
          error: "MEMBER_NOT_FOUND",
          message: "Member not found.",
        });
      }
      const notFoundFirst = await memberHoursOf(directorComms, UNKNOWN_ID).expect(404);
      expect(notFoundFirst.body.error).toBe("MEMBER_NOT_FOUND");

      const member = await memberHoursOf(memberTech, memberTech2.id).expect(403);
      expect(member.body.error).toBe("FORBIDDEN");
    });

    /**
     * Ana (tech): meeting 240 on 12/03 adjusted to 120, planning 90 on 10/03, planning 60 on 02/04,
     * and the observation of coordination on meeting. Bruno (tech): planning 30.
     */
    async function logTheMember() {
      const meeting = await logOwn(memberTech, {
        category: "meeting",
        declaredMinutes: 240,
        date: "2026-03-12",
      });
      const planning = await logOwn(memberTech, { declaredMinutes: 90, date: "2026-03-10" });
      const april = await logOwn(memberTech, { declaredMinutes: 60, date: "2026-04-02" });
      await logOwn(memberTech2, { declaredMinutes: 30 });
      await adjust(meeting.id, 120);
      await putNote(memberTech.id, "meeting", MEETING_NOTE);
      return { meeting, planning, april };
    }

    it("narrows the summary and the statement of the member to the category, combined with the period, and keeps the observations (GUS-177 CA1)", async () => {
      const { meeting, planning, april } = await logTheMember();

      const hours = await memberHoursBody(coordinator, memberTech.id, {
        ...MARCH,
        category: "planning",
      });
      expect(hours.summary).toMatchObject({ from: "2026-03-01", to: "2026-03-31", bankMinutes: 0 });
      expect(statusOf(hours.summary, "pending")).toEqual({
        status: "pending",
        entries: 1,
        declaredMinutes: 90,
        validatedMinutes: 0,
      });
      expect(categoryOf(hours.summary, "planning")).toEqual({
        category: "planning",
        entries: 1,
        declaredMinutes: 90,
        bankMinutes: 0,
        pendingMinutes: 90,
        note: null,
      });
      expect(categoryOf(hours.summary, "meeting")).toEqual(zeroCategory("meeting", MEETING_NOTE));
      expect(hours.summary.byCategory).toHaveLength(7);
      expect(hours.entries).toMatchObject({ total: 1, page: 1, limit: 20 });
      expect(hours.entries.data.map((entry) => entry.id)).toEqual([planning.id]);

      const anyDay = await memberHoursBody(coordinator, memberTech.id, { category: "planning" });
      expect(anyDay.entries.total).toBe(2);
      expect(anyDay.entries.data.map((entry) => entry.id)).toEqual([april.id, planning.id]);

      const meetings = await memberHoursBody(coordinator, memberTech.id, {
        ...MARCH,
        category: "meeting",
      });
      expect(meetings.summary.bankMinutes).toBe(120);
      expect(meetings.entries.data).toEqual([
        expect.objectContaining({
          id: meeting.id,
          status: "adjusted",
          validatedMinutes: 120,
          reviewNote: JUSTIFICATION,
        }),
      ]);
      expect(categoryOf(meetings.summary, "meeting").note).toBe(MEETING_NOTE);
    });

    it("answers an empty statement and zero totals for a category without entries, and the totals of today without a category (GUS-177 CA2)", async () => {
      await logTheMember();

      const empty = await memberHoursBody(coordinator, memberTech.id, {
        ...MARCH,
        category: "event",
      });
      expect(empty.member).toEqual({
        id: memberTech.id,
        name: "Ana Souza",
        department: { id: tech, name: "Tecnologia" },
      });
      expect(empty.entries).toEqual({ data: [], total: 0, page: 1, limit: 20 });
      expect(empty.summary).toMatchObject({ from: "2026-03-01", to: "2026-03-31", bankMinutes: 0 });
      expect(cardNumbers(empty.summary)).toEqual(ZERO_CARD);

      const unfiltered = await memberHoursBody(coordinator, memberTech.id, MARCH);
      expect(unfiltered.summary.bankMinutes).toBe(120);
      expect(unfiltered.entries.total).toBe(2);
      expect(cardNumbers(unfiltered.summary).logged).toBe(330);
    });

    it("keeps the 403 FORBIDDEN_SCOPE of a director and answers 400 VALIDATION_FAILED for a category outside the enum", async () => {
      await logTheMember();

      const inDepartment = await memberHoursBody(directorTech, memberTech.id, {
        category: "planning",
      });
      expect(inDepartment.entries.total).toBe(2);

      const outside = await memberHoursOf(directorTech, memberComms.id, {
        category: "planning",
      }).expect(403);
      expect(outside.body).toMatchObject({ statusCode: 403, error: "FORBIDDEN_SCOPE" });

      const invalid = await memberHoursOf(coordinator, memberTech.id, { category: "class" }).expect(
        400,
      );
      expect(invalid.body).toEqual(CATEGORY_OUTSIDE_THE_ENUM);
    });
  });
});
