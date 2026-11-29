/**
 * E2e spec for PATCH /members/me (updateMyProfile) — GUS-176 ("Meu perfil: editar meus dados").
 *
 * CA1: the member saves her own data and they come back in GET /members/me
 * CA2: administrative fields sent by the member are dropped (200), never written
 *
 * The members come from the real flow (POST /invites → POST /auth/invites/accept →
 * PATCH /member-registrations/:id/approve). Sessions are cookies signed with the JwtService (no
 * login), so the login throttler is not involved. No seedAdmin: it writes the ADMIN_* variables,
 * which would leak into the other files of the serial e2e run. Fictitious data: 111.444.777-35 is
 * the public example of a valid CPF.
 */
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
import { Role } from "@shared/enums/role.enum";
import {
  AUDITABLE_ACTION_EVENT,
  AuditableAction,
  AuditableActionEvent,
} from "@shared/events/auditable-action.event";
import { HttpExceptionFilter } from "@shared/filters/http-exception.filter";
import { buildValidationPipe } from "@shared/filters/validation-pipe.factory";
import { PeopleModule } from "../people.module";
import { PeopleService } from "../services/people.service";
import {
  buildRegistration,
  insertDepartment,
  insertMemberProfile,
  REGISTRATION_SENSITIVE_VALUES,
} from "./fixtures/member-registration.fixture";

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

process.env.JWT_SECRET = "e2e-my-profile-update-secret";
process.env.APP_URL = "http://localhost:5173";

const SESSION_COOKIE_NAME = "tedi_session";

const PASSWORD = "Senha@123";
const MAIN_FUNCTION = "Monitora de informática";
const JOINED_AT = "2025-03-01";

/** The nine fields of the modal, in the shapes a form sends (formatting and case to normalize). */
const FULL_EDIT = {
  personalEmail: "Ana.Souza@Example.ORG",
  phone: "(41) 99999-0000",
  address: "Rua das Araucárias, 10",
  city: "Curitiba",
  state: "pr",
  institutionalEmail: "ana.souza@utfpr.edu.br",
  course: "Engenharia de Software",
  semester: 8,
  className: "ES-2025",
};

/** What the validation of the nine fields is expected to leave out of the audit event. */
const NEW_PERSONAL_VALUES = [
  "ana.souza@example.org",
  "41999990000",
  "Rua das Araucárias",
  "Curitiba",
  "ana.souza@utfpr.edu.br",
  "Engenharia de Software",
  "ES-2025",
];

interface Actor {
  id: string;
  cookie: string;
}

/** The Person and member profile columns of a member, read straight from the database. */
interface MemberRow {
  name: string;
  ra: string | null;
  email: string | null;
  phone: string | null;
  birth_date: string | null;
  role: string | null;
  access_enabled: boolean;
  person_updated_at: Date;
  cpf: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  institutional_email: string | null;
  course: string | null;
  semester: number | null;
  class_name: string | null;
  department_id: string | null;
  main_function: string | null;
  joined_at: string | null;
  volunteer_term_url: string | null;
  registration_status: string;
  status: string;
  exit_date: string | null;
  profile_updated_at: Date;
}

/** Overrides of buildRegistration with a name, an RA and e-mails that are unique per applicant. */
function applicant(n: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: `Membro ${n}`,
    ra: `u22101${n}`,
    personalEmail: `membro${n}@example.com`,
    ...overrides,
  };
}

/**
 * A body made of everything the member must not edit here, with a department that is not hers: the
 * whitelist drops every key, so none of them may reach the database.
 */
function administrativeBody(departmentId: string): Record<string, unknown> {
  return {
    name: "Outro Nome",
    ra: "A2219999",
    cpf: "111.444.777-35",
    birthDate: "1998-01-15",
    email: "outro@example.com",
    departmentId,
    mainFunction: "Professora",
    joinedAt: "2025-02-01",
    volunteerTermUrl: "https://drive.google.com/file/d/novo/view",
    role: "coordinator",
    accessEnabled: false,
    status: "inactive",
    registrationStatus: "pending",
    exitDate: "2026-01-01",
  };
}

describe("PATCH /members/me (e2e)", () => {
  let app: INestApplication;
  let module: TestingModule;
  let dataSource: DataSource;
  let peopleService: PeopleService;
  let jwtService: JwtService;
  let eventEmitter: EventEmitter2;

  let coordinator: Actor;
  let superadmin: Actor;
  let director: Actor;
  let tech: string;
  let comms: string;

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
      ],
    }).compile();

    app = module.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(buildValidationPipe());
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();

    dataSource = module.get(DataSource);
    peopleService = module.get(PeopleService);
    jwtService = module.get(JwtService);
    eventEmitter = module.get(EventEmitter2);
  });

  afterAll(async () => {
    await module.close();
  });

  beforeEach(async () => {
    await dataSource.query("TRUNCATE TABLE invites, departments, people RESTART IDENTITY CASCADE");

    tech = await insertDepartment(dataSource, "Tecnologia");
    comms = await insertDepartment(dataSource, "Comunicação");

    coordinator = await createActor("Coordinator", Role.COORDINATOR);
    superadmin = await createActor("Superadmin", Role.SUPERADMIN);
    director = await createActor("Director Tech", Role.DIRECTOR);
    await insertMemberProfile(dataSource, {
      personId: director.id,
      status: "approved",
      departmentId: tech,
    });
  });

  afterEach(() => {
    eventEmitter.removeAllListeners(AUDITABLE_ACTION_EVENT);
  });

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  /** A session cookie for a person, signed without a login. */
  async function cookieOf(personId: string): Promise<string> {
    const token = await jwtService.signAsync({ sub: personId });
    return `${SESSION_COOKIE_NAME}=${token}`;
  }

  /** A Person with a role and no member profile, with a session cookie. */
  async function createActor(name: string, role: Role): Promise<Actor> {
    const person = await peopleService.save({ name, role, accessEnabled: true });
    return { id: person.id, cookie: await cookieOf(person.id) };
  }

  async function personIdOf(ra: string): Promise<string> {
    const rows = (await dataSource.query("SELECT id FROM people WHERE ra = $1", [ra])) as Array<{
      id: string;
    }>;
    return rows[0].id;
  }

  /**
   * Registers a member through the real flow: coordination creates an invite, the applicant
   * accepts it with the registration form and coordination approves it in the technology
   * department with JOINED_AT. Returns the Person id.
   */
  async function registerMember(registration: Record<string, unknown>): Promise<string> {
    const created = await request(app.getHttpServer())
      .post("/invites")
      .set("Cookie", coordinator.cookie)
      .send({ role: "member" })
      .expect(201);
    const token = new URL(created.body.url as string).searchParams.get("token") ?? "";

    const form = buildRegistration({ departmentId: tech, ...registration });
    await request(app.getHttpServer())
      .post("/auth/invites/accept")
      .send({ token, password: PASSWORD, registration: form })
      .expect(204);

    const personId = await personIdOf(String(form.ra).toLowerCase());

    await request(app.getHttpServer())
      .patch(`/member-registrations/${personId}/approve`)
      .set("Cookie", coordinator.cookie)
      .send({
        role: "member",
        departmentId: tech,
        mainFunction: MAIN_FUNCTION,
        joinedAt: JOINED_AT,
      })
      .expect(200);
    return personId;
  }

  /** PATCH /members/me; without a cookie when `cookie` is undefined. */
  function updateMe(cookie: string | undefined, body: Record<string, unknown>) {
    const req = request(app.getHttpServer()).patch("/members/me");
    return (cookie === undefined ? req : req.set("Cookie", cookie)).send(body);
  }

  function getMe(cookie: string) {
    return request(app.getHttpServer()).get("/members/me").set("Cookie", cookie);
  }

  /** PATCH /members/:id, the edit of coordination. */
  function updateMember(id: string, cookie: string, body: Record<string, unknown>) {
    return request(app.getHttpServer()).patch(`/members/${id}`).set("Cookie", cookie).send(body);
  }

  async function memberRow(personId: string): Promise<MemberRow> {
    const rows = (await dataSource.query(
      `SELECT p.name, p.ra, p.email, p.phone, p.birth_date::text AS birth_date, p.role,
              p.access_enabled, p.updated_at AS person_updated_at,
              m.cpf, m.address, m.city, m.state, m.institutional_email, m.course, m.semester,
              m.class_name, m.department_id, m.main_function, m.joined_at::text AS joined_at,
              m.volunteer_term_url, m.registration_status, m.status, m.exit_date::text AS exit_date,
              m.updated_at AS profile_updated_at
         FROM people p
         JOIN member_profiles m ON m.person_id = p.id
        WHERE p.id = $1`,
      [personId],
    )) as MemberRow[];
    return rows[0];
  }

  /** The columns of a person that has no member profile (the profile is never created here). */
  async function personRow(
    personId: string,
  ): Promise<{ name: string; phone: string | null; profiles: number }> {
    const rows = (await dataSource.query(
      `SELECT p.name, p.phone,
              (SELECT count(*)::int FROM member_profiles m WHERE m.person_id = p.id) AS profiles
         FROM people p
        WHERE p.id = $1`,
      [personId],
    )) as Array<{ name: string; phone: string | null; profiles: number }>;
    return rows[0];
  }

  function listenToAuditEvents(): AuditableActionEvent[] {
    const events: AuditableActionEvent[] = [];
    eventEmitter.on(AUDITABLE_ACTION_EVENT, (event: AuditableActionEvent) => events.push(event));
    return events;
  }

  // ---------------------------------------------------------------------------
  // CA1: the member saves her own data and reads them back
  // ---------------------------------------------------------------------------

  it("member edits every field of the modal and GET /members/me returns the new values (200)", async () => {
    const personId = await registerMember(applicant(1));
    const session = await cookieOf(personId);

    const res = await updateMe(session, FULL_EDIT).expect(200);

    const edited = {
      name: "Membro 1",
      ra: "u221011",
      role: "member",
      accessEnabled: true,
      birthDate: "1999-07-22",
      phone: "41999990000",
      email: "ana.souza@example.org",
      personalEmail: "ana.souza@example.org",
      hasMemberProfile: true,
      address: "Rua das Araucárias, 10",
      city: "Curitiba",
      state: "PR",
      institutionalEmail: "ana.souza@utfpr.edu.br",
      course: "Engenharia de Software",
      semester: 8,
      className: "ES-2025",
      volunteerTermUrl: "https://drive.google.com/file/d/exemplo/view",
      mainFunction: MAIN_FUNCTION,
      department: { id: tech, name: "Tecnologia" },
      joinedAt: JOINED_AT,
      cpfMasked: "***.***.247-25",
      lastLoginAt: null,
    };
    expect(res.body).toStrictEqual(edited);
    expect(res.body).not.toHaveProperty("cpf");
    expect(JSON.stringify(res.body)).not.toContain("52998224725");

    const read = await getMe(session).expect(200);
    expect(read.body).toStrictEqual(edited);

    expect(await memberRow(personId)).toMatchObject({
      name: "Membro 1",
      ra: "u221011",
      email: "ana.souza@example.org",
      phone: "41999990000",
      birth_date: "1999-07-22",
      role: "member",
      access_enabled: true,
      cpf: "52998224725",
      address: "Rua das Araucárias, 10",
      city: "Curitiba",
      state: "PR",
      institutional_email: "ana.souza@utfpr.edu.br",
      course: "Engenharia de Software",
      semester: 8,
      class_name: "ES-2025",
      department_id: tech,
      main_function: MAIN_FUNCTION,
      joined_at: JOINED_AT,
      volunteer_term_url: "https://drive.google.com/file/d/exemplo/view",
      registration_status: "approved",
      status: "active",
      exit_date: null,
    });
  });

  it("keeps omitted fields and clears address, city and state with null (200)", async () => {
    const personId = await registerMember(applicant(1));
    const session = await cookieOf(personId);
    const before = await memberRow(personId);

    const res = await updateMe(session, { address: null, city: null, state: null }).expect(200);

    expect(res.body).toMatchObject({
      address: null,
      city: null,
      state: null,
      name: "Membro 1",
      phone: "11981813030",
      personalEmail: "membro1@example.com",
      institutionalEmail: "ana.torres@example.edu",
      course: "Sistemas de Informação",
      semester: 7,
      className: "SI-2024-N",
      cpfMasked: "***.***.247-25",
    });
    // Only the profile was written: the Person keeps her updated_at.
    expect(await memberRow(personId)).toEqual({
      ...before,
      address: null,
      city: null,
      state: null,
      profile_updated_at: expect.any(Date),
    });
    const read = await getMe(session).expect(200);
    expect(read.body).toMatchObject({ address: null, city: null, state: null });
  });

  it("clears the personal e-mail and the phone with null, optional since the QA of 28/11 (200)", async () => {
    const personId = await registerMember(applicant(1));
    const session = await cookieOf(personId);
    const before = await memberRow(personId);

    const res = await updateMe(session, { personalEmail: null, phone: "  " }).expect(200);

    expect(res.body).toMatchObject({
      email: null,
      personalEmail: null,
      phone: null,
      hasMemberProfile: true,
      course: "Sistemas de Informação",
    });
    expect(await memberRow(personId)).toEqual({
      ...before,
      email: null,
      phone: null,
      person_updated_at: expect.any(Date),
    });
  });

  it("a member who signed up without personal e-mail nor phone edits another field without them (200)", async () => {
    const personId = await registerMember(
      applicant(1, { personalEmail: undefined, phone: undefined }),
    );
    const session = await cookieOf(personId);
    expect(await memberRow(personId)).toMatchObject({ email: null, phone: null });

    const res = await updateMe(session, { course: "Engenharia de Software" }).expect(200);

    expect(res.body).toMatchObject({
      course: "Engenharia de Software",
      personalEmail: null,
      phone: null,
      hasMemberProfile: true,
    });
  });

  // ---------------------------------------------------------------------------
  // CA2: administrative fields are dropped
  // ---------------------------------------------------------------------------

  it("drops the administrative fields (name, ra, cpf, birthDate, email, departmentId, mainFunction, joinedAt, volunteerTermUrl, role, accessEnabled, status, registrationStatus, exitDate) and changes none of them (200)", async () => {
    const personId = await registerMember(applicant(1));
    const session = await cookieOf(personId);
    const before = await memberRow(personId);

    const res = await updateMe(session, {
      ...administrativeBody(comms),
      phone: "(41) 99999-0000",
    }).expect(200);

    expect(res.body).toMatchObject({
      name: "Membro 1",
      ra: "u221011",
      role: "member",
      accessEnabled: true,
      birthDate: "1999-07-22",
      email: "membro1@example.com",
      mainFunction: MAIN_FUNCTION,
      joinedAt: JOINED_AT,
      volunteerTermUrl: "https://drive.google.com/file/d/exemplo/view",
      department: { id: tech, name: "Tecnologia" },
      cpfMasked: "***.***.247-25",
      phone: "41999990000",
    });
    expect(await memberRow(personId)).toEqual({
      ...before,
      phone: "41999990000",
      person_updated_at: expect.any(Date),
    });
  });

  it("a body with only administrative fields, an empty body or the same values answer 200 without writing (updated_at unchanged) and without event", async () => {
    const personId = await registerMember(applicant(1));
    const session = await cookieOf(personId);
    const before = await memberRow(personId);
    const events = listenToAuditEvents();

    for (const body of [
      {},
      administrativeBody(comms),
      {
        personalEmail: "Membro1@Example.com",
        phone: "(11) 98181-3030",
        address: "Rua das Acácias, 120, apto 42",
        city: "São Paulo",
        state: "sp",
        institutionalEmail: "ana.torres@example.edu",
        course: "Sistemas de Informação",
        semester: 7,
        className: "SI-2024-N",
      },
    ]) {
      const res = await updateMe(session, body).expect(200);

      expect(res.body).toMatchObject({
        name: "Membro 1",
        role: "member",
        phone: "11981813030",
        personalEmail: "membro1@example.com",
        department: { id: tech, name: "Tecnologia" },
      });
    }

    expect(await memberRow(personId)).toEqual(before);
    expect(events.filter((event) => event.action === AuditableAction.MEMBER_UPDATED)).toEqual([]);
  });

  // ---------------------------------------------------------------------------
  // PER-02: who reaches the route, and whose data it edits
  // ---------------------------------------------------------------------------

  it("a member, a director and a coordinator with a member profile reach PATCH /members/me, not PATCH /members/:id", async () => {
    const memberId = await registerMember(applicant(1));
    const memberSession = await cookieOf(memberId);
    const coordinatorWithProfile = await createActor("Coordinator With Profile", Role.COORDINATOR);
    await insertMemberProfile(dataSource, {
      personId: coordinatorWithProfile.id,
      status: "approved",
    });

    for (const { id, cookie, name, role } of [
      { id: memberId, cookie: memberSession, name: "Membro 1", role: "member" },
      { id: director.id, cookie: director.cookie, name: "Director Tech", role: "director" },
      {
        id: coordinatorWithProfile.id,
        cookie: coordinatorWithProfile.cookie,
        name: "Coordinator With Profile",
        role: "coordinator",
      },
    ]) {
      const res = await updateMe(cookie, {
        phone: "(41) 99999-0000",
        course: "Engenharia de Software",
      }).expect(200);

      expect(res.body).toMatchObject({
        name,
        role,
        phone: "41999990000",
        course: "Engenharia de Software",
      });
      expect(await memberRow(id)).toMatchObject({
        phone: "41999990000",
        course: "Engenharia de Software",
      });
    }

    // The edit of a member by id is the coordination's: a member gets 403 even on her own id.
    const byId = await updateMember(memberId, memberSession, { phone: "(11) 90000-0000" }).expect(
      403,
    );
    expect(byId.body.error).toBe("FORBIDDEN");
    expect((await memberRow(memberId)).phone).toBe("41999990000");
  });

  it("edits only the session person: an id in the query or in the body takes nobody else", async () => {
    const first = await registerMember(applicant(1));
    const second = await registerMember(applicant(2));
    const secondBefore = await memberRow(second);

    const res = await request(app.getHttpServer())
      .patch("/members/me")
      .query({ id: second, personId: second })
      .set("Cookie", await cookieOf(first))
      .send({ id: second, personId: second, phone: "(41) 99999-0000" })
      .expect(200);

    expect(res.body).toMatchObject({ name: "Membro 1", phone: "41999990000" });
    expect((await memberRow(first)).phone).toBe("41999990000");
    expect(await memberRow(second)).toEqual(secondBefore);
  });

  // ---------------------------------------------------------------------------
  // Errors
  // ---------------------------------------------------------------------------

  it("409 EMAIL_ALREADY_IN_USE with details on personalEmail when the e-mail belongs to another person, a student included; nothing is written", async () => {
    const target = await registerMember(applicant(1));
    await registerMember(applicant(2));
    await peopleService.save({
      name: "Aluna",
      email: "aluna@example.com",
      role: null,
      accessEnabled: false,
    });
    const session = await cookieOf(target);
    const before = await memberRow(target);

    for (const personalEmail of ["MEMBRO2@EXAMPLE.COM", "Aluna@Example.com"]) {
      const res = await updateMe(session, {
        personalEmail,
        phone: "(41) 99999-0000",
        city: "Curitiba",
      }).expect(409);

      expect(res.body).toStrictEqual({
        statusCode: 409,
        error: "EMAIL_ALREADY_IN_USE",
        message: "Email already in use.",
        details: [{ field: "personalEmail", message: "personalEmail is already in use" }],
      });
    }

    expect(await memberRow(target)).toEqual(before);
  });

  it("409 NO_MEMBER_PROFILE for a coordinator and the superadmin without member profile; the profile is not created", async () => {
    for (const { actor, name } of [
      { actor: coordinator, name: "Coordinator" },
      { actor: superadmin, name: "Superadmin" },
    ]) {
      for (const body of [{ phone: "(41) 99999-0000" }, {}]) {
        const res = await updateMe(actor.cookie, body).expect(409);

        expect(res.body).toStrictEqual({
          statusCode: 409,
          error: "NO_MEMBER_PROFILE",
          message: "This person has no member profile.",
        });
      }
      expect(await personRow(actor.id)).toEqual({ name, phone: null, profiles: 0 });
    }
  });

  it("409 MEMBER_INACTIVE for an inactive member whose access is enabled", async () => {
    const personId = await registerMember(applicant(1));
    const session = await cookieOf(personId);
    await request(app.getHttpServer())
      .patch(`/members/${personId}/deactivate`)
      .set("Cookie", coordinator.cookie)
      .send({ exitDate: "2025-12-15", reason: "Formou-se." })
      .expect(200);
    // The deactivation closes the access: the member gets 401 until coordination opens it again
    // (PATCH /access/:id/enabled does not refuse an inactive member).
    await updateMe(session, { phone: "(41) 99999-0000" }).expect(401);
    await request(app.getHttpServer())
      .patch(`/access/${personId}/enabled`)
      .set("Cookie", coordinator.cookie)
      .send({ enabled: true })
      .expect(200);
    const before = await memberRow(personId);

    for (const body of [{ phone: "(41) 99999-0000" }, {}]) {
      const res = await updateMe(session, body).expect(409);

      expect(res.body).toStrictEqual({
        statusCode: 409,
        error: "MEMBER_INACTIVE",
        message: "The member is inactive.",
      });
    }
    expect(await memberRow(personId)).toEqual(before);
  });

  it("400 VALIDATION_FAILED with details[].field for null in a never-null field, a phone with letters, an unknown UF, a malformed e-mail, a blank text and a semester out of range", async () => {
    const personId = await registerMember(applicant(1));
    const session = await cookieOf(personId);
    const before = await memberRow(personId);

    const res = await updateMe(session, {
      personalEmail: "not-an-email",
      phone: "(11) 9abc1-3030",
      institutionalEmail: "ana",
      course: "   ",
      semester: 21,
      className: null,
      state: "XX",
    }).expect(400);

    expect(res.body.error).toBe("VALIDATION_FAILED");
    expect(res.body.details.map((detail: { field: string }) => detail.field).sort()).toEqual([
      "className",
      "course",
      "institutionalEmail",
      "personalEmail",
      "phone",
      "semester",
      "state",
    ]);
    expect(await memberRow(personId)).toEqual(before);
  });

  it("401 without the session cookie, with a cookie that is no session and after the access was disabled", async () => {
    const personId = await registerMember(applicant(1));
    const session = await cookieOf(personId);

    const withoutCookie = await updateMe(undefined, { phone: "(41) 99999-0000" }).expect(401);
    expect(withoutCookie.body.statusCode).toBe(401);
    expect(withoutCookie.body.error).toBe("UNAUTHORIZED");
    await updateMe(`${SESSION_COOKIE_NAME}=not-a-valid-token`, {
      phone: "(41) 99999-0000",
    }).expect(401);

    await updateMe(session, { phone: "(41) 99999-0000" }).expect(200);
    await dataSource.query("UPDATE people SET access_enabled = false WHERE id = $1", [personId]);
    const before = await memberRow(personId);

    const revoked = await updateMe(session, { phone: "(41) 98888-0000" }).expect(401);

    expect(revoked.body.error).toBe("UNAUTHORIZED");
    expect(JSON.stringify(revoked.body)).not.toContain("Membro 1");
    expect(await memberRow(personId)).toEqual(before);
  });

  // ---------------------------------------------------------------------------
  // Audit
  // ---------------------------------------------------------------------------

  it("emits one MEMBER_UPDATED with actorId equal to targetId, before {} and after { changedFields }, and no personal value", async () => {
    const personId = await registerMember(applicant(1));
    const session = await cookieOf(personId);
    const events = listenToAuditEvents();

    await updateMe(session, FULL_EDIT).expect(200);

    const updated = events.filter((event) => event.action === AuditableAction.MEMBER_UPDATED);
    expect(updated).toHaveLength(1);
    expect(updated[0]).toMatchObject({
      actorId: personId,
      targetType: "member",
      targetId: personId,
    });
    expect(updated[0].before).toStrictEqual({});
    expect(updated[0].after).toStrictEqual({
      changedFields: [
        "email",
        "phone",
        "address",
        "city",
        "state",
        "institutionalEmail",
        "course",
        "semester",
        "className",
      ],
    });
    const serialized = JSON.stringify(updated[0]);
    for (const value of [...REGISTRATION_SENSITIVE_VALUES, ...NEW_PERSONAL_VALUES]) {
      expect(serialized).not.toContain(value);
    }
  });
});
