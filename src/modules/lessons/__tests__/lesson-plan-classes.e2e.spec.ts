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
import { CourseLessonPlansService } from "@modules/catalog/services/course-lesson-plans.service";
import { CoursesService } from "@modules/catalog/services/courses.service";
import { LessonPlansService } from "@modules/catalog/services/lesson-plans.service";
import { ClassesModule } from "@modules/classes/classes.module";
import { ClassesService, ClassStatus } from "@modules/classes/services/classes.service";
import { PeopleModule } from "@modules/people/people.module";
import { PeopleService } from "@modules/people/services/people.service";
import { Role } from "@shared/enums/role.enum";
import { HttpExceptionFilter } from "@shared/filters/http-exception.filter";
import { buildValidationPipe } from "@shared/filters/validation-pipe.factory";
import { Lesson } from "../entities/lesson.entity";
import { LessonStatus } from "../enums/lesson-status.enum";
import { LessonsModule } from "../lessons.module";
import { CLASS_PERIOD, generationBody, insertLesson } from "./fixtures/lessons.fixture";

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

process.env.JWT_SECRET = "e2e-lesson-plan-classes-secret";

const SESSION_COOKIE_NAME = "tedi_session";

const COURSE_NAME = "Informática Básica";
const PLAN_TITLE = "Teclado, mouse e janelas";

/** The keys of one item of `usedInClasses`: the DTO says them all, and nothing else gets through. */
const USED_IN_CLASS_KEYS = [
  "classId",
  "classCode",
  "className",
  "courseId",
  "courseName",
  "editionId",
  "editionName",
  "classStatus",
  "classArchivedAt",
];

type CreateCourseInput = Parameters<CoursesService["create"]>[0];

interface Actor {
  id: string;
  cookie: string;
}

/** A class of the scenery, with the edition the service gave it. */
interface ClassFixture {
  id: string;
  editionId: string;
}

interface ClassOptions {
  editionName?: string;
  name?: string;
  status?: ClassStatus;
}

interface UsedInClassItem {
  classId: string;
  classCode: string;
  className: string | null;
  courseId: string;
  courseName: string;
  editionId: string;
  editionName: string;
  classStatus: string;
  classArchivedAt: string | null;
}

interface DetailBody {
  id: string;
  status: string;
  usedIn: Array<{ courseId: string }>;
  usedInClasses: UsedInClassItem[];
}

interface ListItem {
  id: string;
  title: string;
  courseCount: number;
  classCount: number;
  status: string;
}

interface ListPage {
  data: ListItem[];
  total: number;
  page: number;
  limit: number;
}

interface LessonValues {
  status?: LessonStatus;
  date?: string;
}

describe("Classes that already used a lesson plan (GUS-175) (e2e)", () => {
  let app: INestApplication;
  let module: TestingModule;
  let dataSource: DataSource;
  let peopleService: PeopleService;
  let jwtService: JwtService;
  let coursesService: CoursesService;
  let classesService: ClassesService;
  let lessonPlansService: LessonPlansService;
  let courseLessonPlansService: CourseLessonPlansService;

  let director: Actor;
  let member: Actor;
  let courseId: string;
  /** The lesson plan at position 1 of the sequence of the course. */
  let planId: string;
  /** INFO-A, in 2026.1: the class of the scenery. */
  let infoA: ClassFixture;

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
    }).compile();

    app = module.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(buildValidationPipe());
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();

    dataSource = module.get(DataSource);
    peopleService = module.get(PeopleService);
    jwtService = module.get(JwtService);
    coursesService = module.get(CoursesService);
    classesService = module.get(ClassesService);
    lessonPlansService = module.get(LessonPlansService);
    courseLessonPlansService = module.get(CourseLessonPlansService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await dataSource.query(
      `TRUNCATE TABLE lessons, classes, editions, course_lesson_plans, lesson_plan_contents,
                      lesson_plans, course_prerequisites, courses, people
       RESTART IDENTITY CASCADE`,
    );

    director = await createActor("Director", Role.DIRECTOR);
    member = await createActor("Member", Role.MEMBER);

    courseId = await createCourse(COURSE_NAME);
    planId = await createPlan(PLAN_TITLE);
    await courseLessonPlansService.replace(courseId, { lessonPlanIds: [planId] }, director.id);
    infoA = await createClassOf(courseId, "INFO-A");
  });

  async function createActor(name: string, role: Role): Promise<Actor> {
    const person = await peopleService.save({ name, role, accessEnabled: true });
    const token = await jwtService.signAsync({ sub: person.id });
    return { id: person.id, cookie: `${SESSION_COOKIE_NAME}=${token}` };
  }

  /** The scenery comes from the services that the other modules export, not from their tables. */
  async function createCourse(name: string): Promise<string> {
    const course = await coursesService.create(
      {
        name,
        description: "Fundamentos do uso do computador.",
        category: "basic",
      } as unknown as CreateCourseInput,
      director.id,
    );
    return course.id;
  }

  async function createPlan(title: string): Promise<string> {
    const plan = await lessonPlansService.create(
      { title, objective: null, expectedDurationMinutes: 90, contents: ["Teclado e mouse"] },
      director.id,
    );
    return plan.id;
  }

  /** A class of the course in 2026.1, from 2026-03-03 to 2026-06-27, unless `options` say otherwise. */
  async function createClassOf(
    forCourseId: string,
    code: string,
    options: ClassOptions = {},
  ): Promise<ClassFixture> {
    const schoolClass = await classesService.create(
      {
        courseId: forCourseId,
        code,
        editionName: options.editionName ?? "2026.1",
        ...CLASS_PERIOD,
        capacity: 15,
        ...(options.name === undefined ? {} : { name: options.name }),
        ...(options.status === undefined ? {} : { status: options.status }),
      },
      director.id,
    );
    return { id: schoolClass.id, editionId: schoolClass.edition.id };
  }

  /**
   * A lesson of the plan in the class, straight into the table: the tests of the rules need lessons
   * in known classes and statuses, and do not go through the rules of `POST /lessons`.
   */
  function lessonOf(
    schoolClass: ClassFixture,
    forPlanId: string,
    values: LessonValues = {},
  ): Promise<Lesson> {
    return insertLesson(dataSource, {
      classId: schoolClass.id,
      createdById: director.id,
      lessonPlanId: forPlanId,
      ...values,
    });
  }

  /** The route of the card: the lessons of the class come out of the sequence of its course. */
  function generateLessons(forClassId: string, actor: Actor = director) {
    return request(app.getHttpServer())
      .post(`/classes/${forClassId}/lessons/generate`)
      .set("Cookie", actor.cookie)
      .send(generationBody());
  }

  async function detailOf(id: string, actor: Actor = director): Promise<DetailBody> {
    const res = await request(app.getHttpServer())
      .get(`/lesson-plans/${id}`)
      .set("Cookie", actor.cookie)
      .expect(200);
    return res.body as DetailBody;
  }

  async function listPlans(
    query: Record<string, unknown> = {},
    actor: Actor = director,
  ): Promise<ListPage> {
    const res = await request(app.getHttpServer())
      .get("/lesson-plans")
      .set("Cookie", actor.cookie)
      .query(query)
      .expect(200);
    return res.body as ListPage;
  }

  function classCountOf(page: ListPage, forPlanId: string): number | undefined {
    return page.data.find((item) => item.id === forPlanId)?.classCount;
  }

  async function softDeleteClass(schoolClass: ClassFixture): Promise<void> {
    await dataSource.query(`UPDATE classes SET deleted_at = now() WHERE id = $1`, [schoolClass.id]);
  }

  describe("GET /lesson-plans/:id (usedInClasses)", () => {
    it("lists the class of a lesson generated from the plan (PLA-04, CA1)", async () => {
      await generateLessons(infoA.id).expect(201);

      const detail = await detailOf(planId);

      expect(detail.usedInClasses).toEqual([
        {
          classId: infoA.id,
          classCode: "INFO-A",
          className: null,
          courseId,
          courseName: COURSE_NAME,
          editionId: infoA.editionId,
          editionName: "2026.1",
          classStatus: "planned",
          classArchivedAt: null,
        },
      ]);
      expect(Object.keys(detail.usedInClasses[0]).sort()).toEqual([...USED_IN_CLASS_KEYS].sort());
    });

    it("answers the label of the class when it has one", async () => {
      const named = await createClassOf(courseId, "INFO-B", { name: "Turma da noite" });
      await lessonOf(named, planId);

      const detail = await detailOf(planId);

      expect(detail.usedInClasses).toHaveLength(1);
      expect(detail.usedInClasses[0]).toMatchObject({
        classId: named.id,
        classCode: "INFO-B",
        className: "Turma da noite",
      });
    });

    it("answers an empty list for a plan without lessons, while another plan has them (CA2)", async () => {
      const withoutLessons = await createPlan("Senhas e privacidade");
      await generateLessons(infoA.id).expect(201);

      const empty = await detailOf(withoutLessons);
      const used = await detailOf(planId);
      const page = await listPlans();

      expect(empty.usedInClasses).toEqual([]);
      expect(used.usedInClasses.map((item) => item.classId)).toEqual([infoA.id]);
      expect(classCountOf(page, withoutLessons)).toBe(0);
      expect(classCountOf(page, planId)).toBe(1);
    });

    it("lists a class once when it has several lessons of the plan", async () => {
      await lessonOf(infoA, planId, { date: "2026-03-10" });
      await lessonOf(infoA, planId, { date: "2026-03-17" });
      await lessonOf(infoA, planId, { date: "2026-03-24", status: LessonStatus.DONE });

      const detail = await detailOf(planId);

      expect(detail.usedInClasses.map((item) => item.classId)).toEqual([infoA.id]);
      expect(classCountOf(await listPlans(), planId)).toBe(1);
    });

    it("orders by edition, the newest first, then by code without telling upper from lower case", async () => {
      // Created out of order on purpose, and "info-a" sorts after "INFO-B" in ASCII, not in pt-BR.
      const infoB = await createClassOf(courseId, "INFO-B", { editionName: "2025.2" });
      const infoZ = await createClassOf(courseId, "INFO-Z", { editionName: "2026.2" });
      const lowerA = await createClassOf(courseId, "info-a", { editionName: "2025.2" });
      for (const schoolClass of [infoA, infoB, infoZ, lowerA]) await lessonOf(schoolClass, planId);

      const detail = await detailOf(planId);

      expect(detail.usedInClasses.map((item) => [item.editionName, item.classCode])).toEqual([
        ["2026.2", "INFO-Z"],
        ["2026.1", "INFO-A"],
        ["2025.2", "info-a"],
        ["2025.2", "INFO-B"],
      ]);
    });

    it("keeps each plan's own classes apart", async () => {
      const otherPlan = await createPlan("Senhas e privacidade");
      const infoB = await createClassOf(courseId, "INFO-B");
      await lessonOf(infoA, planId);
      await lessonOf(infoB, otherPlan);

      const first = await detailOf(planId);
      const second = await detailOf(otherPlan);
      const page = await listPlans();

      expect(first.usedInClasses.map((item) => item.classId)).toEqual([infoA.id]);
      expect(second.usedInClasses.map((item) => item.classId)).toEqual([infoB.id]);
      expect(classCountOf(page, planId)).toBe(1);
      expect(classCountOf(page, otherPlan)).toBe(1);
    });

    describe("cancelled and deleted lessons (U2)", () => {
      it("answers an empty list and 0 when every lesson of the plan is cancelled", async () => {
        await lessonOf(infoA, planId, { status: LessonStatus.CANCELLED });

        const detail = await detailOf(planId);

        expect(detail.usedInClasses).toEqual([]);
        expect(classCountOf(await listPlans(), planId)).toBe(0);
      });

      it("leaves out a class whose lessons of the plan are all cancelled and keeps one that has any other", async () => {
        const mixed = await createClassOf(courseId, "INFO-B");
        const confirmed = await createClassOf(courseId, "INFO-C");
        const done = await createClassOf(courseId, "INFO-D");
        await lessonOf(infoA, planId, { status: LessonStatus.CANCELLED });
        await lessonOf(mixed, planId, { status: LessonStatus.CANCELLED });
        await lessonOf(mixed, planId, { status: LessonStatus.PLANNED, date: "2026-03-17" });
        await lessonOf(confirmed, planId, { status: LessonStatus.CONFIRMED });
        await lessonOf(done, planId, { status: LessonStatus.DONE });

        const detail = await detailOf(planId);

        expect(detail.usedInClasses.map((item) => item.classCode)).toEqual([
          "INFO-B",
          "INFO-C",
          "INFO-D",
        ]);
        expect(classCountOf(await listPlans(), planId)).toBe(3);
      });

      it("leaves out a lesson that was deleted", async () => {
        const lesson = await lessonOf(infoA, planId);
        await dataSource.query(`UPDATE lessons SET deleted_at = now() WHERE id = $1`, [lesson.id]);

        const detail = await detailOf(planId);

        expect(detail.usedInClasses).toEqual([]);
        expect(classCountOf(await listPlans(), planId)).toBe(0);
      });
    });

    describe("archived, cancelled and deleted classes (U3)", () => {
      it("keeps an archived class, with classArchivedAt, and counts it", async () => {
        await lessonOf(infoA, planId);
        const archived = await classesService.archive(infoA.id, undefined, director.id);

        const detail = await detailOf(planId);
        const [item] = detail.usedInClasses;

        expect(detail.usedInClasses).toHaveLength(1);
        expect(item).toMatchObject({ classId: infoA.id, classStatus: "planned" });
        expect(typeof item.classArchivedAt).toBe("string");
        expect(new Date(item.classArchivedAt as string).getTime()).toBe(
          new Date(archived.archivedAt as Date).getTime(),
        );
        expect(classCountOf(await listPlans(), planId)).toBe(1);
      });

      it.each([ClassStatus.IN_PROGRESS, ClassStatus.COMPLETED, ClassStatus.CANCELLED])(
        "lists a class whose status is %s, with classStatus",
        async (status) => {
          const other = await createClassOf(courseId, "INFO-B", { status });
          await lessonOf(other, planId);

          const detail = await detailOf(planId);

          expect(detail.usedInClasses).toHaveLength(1);
          expect(detail.usedInClasses[0]).toMatchObject({
            classId: other.id,
            classStatus: status,
            classArchivedAt: null,
          });
          expect(classCountOf(await listPlans(), planId)).toBe(1);
        },
      );

      it("leaves out a class that was deleted, in the detail and in the count alike", async () => {
        const infoB = await createClassOf(courseId, "INFO-B");
        await lessonOf(infoA, planId);
        await lessonOf(infoB, planId);
        await softDeleteClass(infoB);

        const detail = await detailOf(planId);
        const page = await listPlans();

        expect(detail.usedInClasses.map((item) => item.classId)).toEqual([infoA.id]);
        expect(classCountOf(page, planId)).toBe(1);
        expect(classCountOf(page, planId)).toBe(detail.usedInClasses.length);
      });
    });

    it("keeps the class after the plan leaves the sequence of its course, and the plan is then unused (RN-18, U5)", async () => {
      await generateLessons(infoA.id).expect(201);
      const replacement = await createPlan("Senhas e privacidade");
      await courseLessonPlansService.replace(
        courseId,
        { lessonPlanIds: [replacement] },
        director.id,
      );

      const detail = await detailOf(planId);
      const item = (await listPlans()).data.find((plan) => plan.id === planId);

      expect(detail.usedIn).toEqual([]);
      expect(detail.status).toBe("unused");
      expect(detail.usedInClasses.map((entry) => entry.classId)).toEqual([infoA.id]);
      expect(item).toMatchObject({ courseCount: 0, classCount: 1, status: "unused" });
    });

    it("keeps the classes of an archived plan, in the detail and in the list of archived plans", async () => {
      await lessonOf(infoA, planId);
      await lessonPlansService.archive(planId, undefined, director.id);

      const detail = await detailOf(planId);
      const archivedPage = await listPlans({ usage: "archived" });

      expect(detail.usedInClasses.map((item) => item.classId)).toEqual([infoA.id]);
      expect(archivedPage.data.map((item) => [item.id, item.status, item.classCount])).toEqual([
        [planId, "archived", 1],
      ]);
    });

    it("answers the classes to a member, who reads the catalog", async () => {
      await lessonOf(infoA, planId);

      const detail = await detailOf(planId, member);
      const page = await listPlans({}, member);

      expect(detail.usedInClasses.map((item) => item.classId)).toEqual([infoA.id]);
      expect(classCountOf(page, planId)).toBe(1);
    });
  });

  describe("GET /lesson-plans (classCount)", () => {
    it("counts the classes of each plan of a page, the same as usedInClasses of its detail", async () => {
      const second = await createPlan("Senhas e privacidade");
      const third = await createPlan("Navegando na internet");
      const infoB = await createClassOf(courseId, "INFO-B");
      const infoC = await createClassOf(courseId, "INFO-C", { editionName: "2026.2" });
      const infoD = await createClassOf(courseId, "INFO-D");

      // The first plan: INFO-A (two lessons, one class), INFO-B and INFO-C, which is archived.
      await lessonOf(infoA, planId, { date: "2026-03-10" });
      await lessonOf(infoA, planId, { date: "2026-03-17" });
      await lessonOf(infoB, planId);
      await lessonOf(infoC, planId);
      await classesService.archive(infoC.id, undefined, director.id);
      // The second: a cancelled lesson, and a lesson of a class that was deleted afterwards.
      await lessonOf(infoA, second, { status: LessonStatus.CANCELLED });
      await lessonOf(infoD, second);
      await softDeleteClass(infoD);
      // The third: one lesson.
      await lessonOf(infoB, third);

      const page = await listPlans({ limit: 100 });

      expect(Object.fromEntries(page.data.map((item) => [item.id, item.classCount]))).toEqual({
        [planId]: 3,
        [second]: 0,
        [third]: 1,
      });
      for (const item of page.data) {
        expect((await detailOf(item.id)).usedInClasses).toHaveLength(item.classCount);
      }
    });

    it("answers classCount 0 for every plan when no lesson was generated yet", async () => {
      await createPlan("Senhas e privacidade");

      const page = await listPlans();

      expect(page.data).toHaveLength(2);
      expect(page.data.map((item) => item.classCount)).toEqual([0, 0]);
    });

    it("answers classCount as an integer next to courseCount, without touching status", async () => {
      await lessonOf(infoA, planId);

      const [item] = (await listPlans()).data;

      expect(item).toMatchObject({
        id: planId,
        title: PLAN_TITLE,
        courseCount: 1,
        classCount: 1,
        status: "in_use",
      });
      expect(Number.isInteger(item.classCount)).toBe(true);
    });
  });
});
