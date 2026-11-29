import "reflect-metadata";
import { INestApplication } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import { Test, TestingModule } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";
import cookieParser from "cookie-parser";
import { join } from "node:path";
import request from "supertest";
import { DataSource } from "typeorm";
import { AuthModule } from "@modules/auth/auth.module";
import { CatalogModule } from "@modules/catalog/catalog.module";
import { ClassesModule } from "@modules/classes/classes.module";
import {
  FIRST_ENROLLED_AT,
  insertClass,
  insertCourse,
  insertEdition,
  insertEnrollment,
  insertStudent,
} from "@modules/classes/__tests__/fixtures/classes.fixture";
import { ClassStatus } from "@modules/classes/services/classes.service";
import { EnrollmentStatus } from "@modules/classes/services/enrollment-roster.service";
import { PeopleModule } from "@modules/people/people.module";
import { PeopleService } from "@modules/people/services/people.service";
import { Clock } from "@shared/dates/clock";
import { Role } from "@shared/enums/role.enum";
import { HttpExceptionFilter } from "@shared/filters/http-exception.filter";
import { buildValidationPipe } from "@shared/filters/validation-pipe.factory";
import { LessonStatus } from "../enums/lesson-status.enum";
import { LessonsModule } from "../lessons.module";
import { insertLesson } from "./fixtures/lessons.fixture";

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

process.env.JWT_SECRET = "e2e-enrollment-schedule-conflicts-secret";

const SESSION_COOKIE_NAME = "tedi_session";

// The clock of the application: 12:00 in São Paulo on 2026-04-15, so "today" is 2026-04-15, inside
// the period of the classes of the fixture (2026-03-03 to 2026-06-27). Without it, the real today
// could fall after the period and every lesson of the scenery would be in the past.
const NOW = new Date("2026-04-15T15:00:00.000Z");
const EDITION_NAME = "2026.1";

interface Actor {
  id: string;
  cookie: string;
}

interface ClassRef {
  id: string;
  code: string;
  name: string | null;
  edition: { id: string; name: string };
}

interface ScheduleConflict {
  studentId: string;
  class: ClassRef;
  firstConflictDate: string;
}

interface EnrollBody {
  enrolled: Array<{ student: { id: string } }>;
  skipped: Array<{ studentId: string; reason: string; enrollmentId: string; status: string }>;
  warnings: unknown[];
  scheduleConflicts: ScheduleConflict[];
}

interface ClassOptions {
  status?: ClassStatus;
  archived?: boolean;
  editionId?: string;
}

/**
 * The warning of a schedule conflict of the enrollment (RN-19, GUS-196): `POST
 * /classes/:id/enrollments` with the lessons of `lessons` behind the port `ClassLessonsRegistry`.
 * It lives here, in the module that implements the port and can load both, like the e2e of GUS-195
 * and GUS-175. INFO-A is the class of the enrollment; the other classes are where the students
 * already are.
 */
describe("Schedule conflicts of the enrollment (GUS-196) (e2e)", () => {
  let app: INestApplication;
  let module: TestingModule;
  let dataSource: DataSource;
  let peopleService: PeopleService;
  let jwtService: JwtService;

  let director: Actor;
  let courseId: string;
  /** 2026.1, the edition of every class unless one says otherwise. */
  let editionId: string;
  /** INFO-A in 2026.1, planned: the class of the enrollment. */
  let infoA: string;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        TypeOrmModule.forRoot({
          type: "postgres",
          ...dbConnection,
          ssl: dbUrl ? { rejectUnauthorized: false } : false,
          // Every entity: the foreign keys of Lesson point to other modules' tables by name.
          entities: [join(__dirname, "..", "..", "..", "**", "*.entity.{ts,js}")],
          synchronize: false,
          migrationsRun: false,
        }),
        AuthModule,
        PeopleModule,
        CatalogModule,
        ClassesModule,
        LessonsModule,
      ],
    })
      .overrideProvider(Clock)
      .useValue({ now: () => new Date(NOW) })
      .compile();

    app = module.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(buildValidationPipe());
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();

    dataSource = module.get(DataSource);
    peopleService = module.get(PeopleService);
    jwtService = module.get(JwtService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await dataSource.query(
      `TRUNCATE TABLE lessons, enrollments, classes, editions, course_prerequisites, courses,
                      student_profiles, people RESTART IDENTITY CASCADE`,
    );

    director = await createActor("Director", Role.DIRECTOR);
    courseId = await insertCourse(dataSource, director.id);
    editionId = await insertEdition(dataSource, EDITION_NAME);
    infoA = await addClass("INFO-A");
  });

  async function createActor(name: string, role: Role): Promise<Actor> {
    const person = await peopleService.save({ name, role, accessEnabled: true });
    const token = await jwtService.signAsync({ sub: person.id });
    return { id: person.id, cookie: `${SESSION_COOKIE_NAME}=${token}` };
  }

  function addClass(code: string, options: ClassOptions = {}): Promise<string> {
    return insertClass(dataSource, {
      courseId,
      editionId: options.editionId ?? editionId,
      createdById: director.id,
      code,
      status: options.status,
      archivedById: options.archived === true ? director.id : undefined,
    });
  }

  function student(name: string): Promise<string> {
    return insertStudent(dataSource, { name, createdById: director.id });
  }

  /** An enrollment by SQL, enrolled on 2026-03-03: scenery, not the rule under test. */
  function enrollOne(
    classId: string,
    studentId: string,
    values: { status?: EnrollmentStatus; deletedAt?: Date } = {},
  ): Promise<string> {
    return insertEnrollment(dataSource, {
      classId,
      studentId,
      createdById: director.id,
      enrolledAt: FIRST_ENROLLED_AT,
      status: values.status,
      deletedAt: values.deletedAt,
    });
  }

  /** A lesson of the class on `date`, from `startTime` to `endTime`, planned unless told. */
  async function lesson(
    classId: string,
    date: string,
    startTime: string,
    endTime: string,
    status: LessonStatus = LessonStatus.PLANNED,
  ): Promise<void> {
    await insertLesson(dataSource, {
      classId,
      createdById: director.id,
      date,
      startTime,
      endTime,
      status,
    });
  }

  async function enroll(classId: string, studentIds: string[]): Promise<EnrollBody> {
    const res = await request(app.getHttpServer())
      .post(`/classes/${classId}/enrollments`)
      .set("Cookie", director.cookie)
      .send({ studentIds })
      .expect(201);
    return res.body as EnrollBody;
  }

  async function countActive(classId: string): Promise<number> {
    const rows: Array<{ total: number }> = await dataSource.query(
      `SELECT COUNT(*)::int AS total FROM enrollments
        WHERE class_id = $1 AND status = 'active' AND deleted_at IS NULL`,
      [classId],
    );
    return rows[0].total;
  }

  function refOf(classId: string, code: string, edition = { id: editionId, name: EDITION_NAME }) {
    return { id: classId, code, name: null, edition };
  }

  function enrolledIds(body: EnrollBody): string[] {
    return body.enrolled.map((item) => item.student.id);
  }

  it("CA1: enrolls a student whose active class has a lesson at an overlapping time and answers that class in scheduleConflicts", async () => {
    const ana = await student("Ana Souza");
    const infoB = await addClass("INFO-B");
    await enrollOne(infoB, ana);
    for (const date of ["2026-04-08", "2026-04-22", "2026-04-29"]) {
      await lesson(infoB, date, "14:00", "15:30");
      await lesson(infoA, date, "15:00", "16:00");
    }

    // The id in upper case: the warning is about the student, whatever the case of the body.
    const body = await enroll(infoA, [ana.toUpperCase()]);

    expect(enrolledIds(body)).toEqual([ana]);
    expect(await countActive(infoA)).toBe(1);
    // 2026-04-08 overlaps too, but it is before today: the first day is 2026-04-22.
    expect(body.scheduleConflicts).toEqual([
      { studentId: ana, class: refOf(infoB, "INFO-B"), firstConflictDate: "2026-04-22" },
    ]);
  });

  it("CA2: answers scheduleConflicts [] when the lessons only touch, fall on another day or are in the past", async () => {
    const ana = await student("Ana Souza");
    const infoB = await addClass("INFO-B");
    await enrollOne(infoB, ana);
    await lesson(infoB, "2026-04-22", "14:00", "15:30");
    await lesson(infoB, "2026-04-08", "14:00", "15:30");
    // Starts when the lesson of INFO-B ends.
    await lesson(infoA, "2026-04-22", "15:30", "17:00");
    // The same time, on the next day.
    await lesson(infoA, "2026-04-23", "14:00", "15:30");
    // The same time and day as a lesson of INFO-B, a week before today.
    await lesson(infoA, "2026-04-08", "14:00", "15:30");

    const body = await enroll(infoA, [ana]);

    expect(enrolledIds(body)).toEqual([ana]);
    expect(body.scheduleConflicts).toEqual([]);
    expect(await countActive(infoA)).toBe(1);
  });

  it("counts a lesson of today", async () => {
    const ana = await student("Ana Souza");
    const infoB = await addClass("INFO-B");
    await enrollOne(infoB, ana);
    await lesson(infoB, "2026-04-15", "19:00", "21:00");
    await lesson(infoA, "2026-04-15", "20:00", "22:00");

    const body = await enroll(infoA, [ana]);

    expect(body.scheduleConflicts).toEqual([
      { studentId: ana, class: refOf(infoB, "INFO-B"), firstConflictDate: "2026-04-15" },
    ]);
  });

  it("ignores cancelled lessons on either side, and counts confirmed and done ones", async () => {
    const ana = await student("Ana Souza");
    const infoB = await addClass("INFO-B");
    await enrollOne(infoB, ana);
    // The lesson of the other class is cancelled.
    await lesson(infoB, "2026-04-22", "14:00", "15:30", LessonStatus.CANCELLED);
    await lesson(infoA, "2026-04-22", "15:00", "16:00");
    // The lesson of the class of the enrollment is cancelled.
    await lesson(infoB, "2026-04-29", "14:00", "15:30");
    await lesson(infoA, "2026-04-29", "15:00", "16:00", LessonStatus.CANCELLED);
    // Neither is cancelled.
    await lesson(infoB, "2026-05-06", "14:00", "15:30", LessonStatus.DONE);
    await lesson(infoA, "2026-05-06", "15:00", "16:00", LessonStatus.CONFIRMED);

    const body = await enroll(infoA, [ana]);

    expect(body.scheduleConflicts).toEqual([
      { studentId: ana, class: refOf(infoB, "INFO-B"), firstConflictDate: "2026-05-06" },
    ]);
  });

  it("ignores the classes where the student is dropped, completed or removed, and archived, completed or cancelled classes", async () => {
    const [ana, bruno, carla, davi, eva] = [
      await student("Ana Souza"),
      await student("Bruno Lima"),
      await student("Carla Dias"),
      await student("Davi Rocha"),
      await student("Eva Martins"),
    ];
    const infoB = await addClass("INFO-B");
    const infoC = await addClass("INFO-C");
    const infoD = await addClass("INFO-D");
    const infoE = await addClass("INFO-E", { archived: true });
    const infoF = await addClass("INFO-F", { status: ClassStatus.COMPLETED });
    const infoG = await addClass("INFO-G", { status: ClassStatus.CANCELLED });
    const infoH = await addClass("INFO-H", { status: ClassStatus.IN_PROGRESS });
    await enrollOne(infoB, ana, { status: EnrollmentStatus.DROPPED });
    await enrollOne(infoC, bruno, { status: EnrollmentStatus.COMPLETED });
    await enrollOne(infoD, carla, { deletedAt: new Date("2026-03-10T12:00:00.000Z") });
    await enrollOne(infoE, davi);
    await enrollOne(infoF, davi);
    await enrollOne(infoG, davi);
    // The control: an active enrollment in an in_progress class does count.
    await enrollOne(infoH, eva);
    await lesson(infoA, "2026-04-22", "15:00", "16:00");
    for (const other of [infoB, infoC, infoD, infoE, infoF, infoG, infoH]) {
      await lesson(other, "2026-04-22", "14:00", "15:30");
    }

    const body = await enroll(infoA, [ana, bruno, carla, davi, eva]);

    expect(enrolledIds(body)).toEqual([ana, bruno, carla, davi, eva]);
    expect(body.scheduleConflicts).toEqual([
      { studentId: eva, class: refOf(infoH, "INFO-H"), firstConflictDate: "2026-04-22" },
    ]);
  });

  it("reports one item per student and class in a batch, in the order of the body and then of the edition and code, never for a skipped student", async () => {
    const [ana, bruno, carla, davi] = [
      await student("Ana Souza"),
      await student("Bruno Lima"),
      await student("Carla Dias"),
      await student("Davi Rocha"),
    ];
    const olderEdition = await insertEdition(dataSource, "2025.2");
    const infoB = await addClass("INFO-B");
    const infoC = await addClass("INFO-C");
    // An older edition comes after, even with a code that comes first.
    const alfa = await addClass("ALFA", { editionId: olderEdition });
    const infoH = await addClass("INFO-H");
    await enrollOne(infoB, ana);
    await enrollOne(infoH, bruno);
    await enrollOne(infoC, carla);
    await enrollOne(infoB, carla);
    await enrollOne(alfa, carla);
    await enrollOne(infoB, davi);
    // Davi is already in INFO-A: he is skipped, and the warning is about who is enrolled now.
    const daviInA = await enrollOne(infoA, davi);
    await lesson(infoA, "2026-04-22", "15:00", "16:00");
    await lesson(infoA, "2026-04-29", "15:00", "16:00");
    await lesson(infoB, "2026-04-22", "14:00", "15:30");
    await lesson(infoB, "2026-04-29", "14:00", "15:30");
    await lesson(infoC, "2026-04-29", "15:30", "16:30");
    await lesson(alfa, "2026-04-22", "15:59", "17:00");
    // INFO-H only touches the lessons of INFO-A.
    await lesson(infoH, "2026-04-22", "16:00", "17:00");

    const body = await enroll(infoA, [carla, ana, bruno, davi]);

    expect(enrolledIds(body)).toEqual([carla, ana, bruno]);
    expect(body.skipped).toEqual([
      { studentId: davi, reason: "ALREADY_ENROLLED", enrollmentId: daviInA, status: "active" },
    ]);
    expect(body.scheduleConflicts).toEqual([
      { studentId: carla, class: refOf(infoB, "INFO-B"), firstConflictDate: "2026-04-22" },
      { studentId: carla, class: refOf(infoC, "INFO-C"), firstConflictDate: "2026-04-29" },
      {
        studentId: carla,
        class: refOf(alfa, "ALFA", { id: olderEdition, name: "2025.2" }),
        firstConflictDate: "2026-04-22",
      },
      { studentId: ana, class: refOf(infoB, "INFO-B"), firstConflictDate: "2026-04-22" },
    ]);
    expect(await countActive(infoA)).toBe(4);
  });
});
