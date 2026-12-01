import "reflect-metadata";
import { EventEmitterModule } from "@nestjs/event-emitter";
import { Test, TestingModule } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";
import { DataSource, EntityTarget, QueryFailedError } from "typeorm";
import { config } from "dotenv";
import { join } from "node:path";
import { BACKFILL_APPROVED_MEMBERS_SQL } from "@database/migrations/1790836110251-CreateMemberProfiles";
import { Role } from "@shared/enums/role.enum";
import { PeopleModule } from "../people.module";
import { PeopleService } from "../services/people.service";
import { StudentsService } from "../services/students.service";
import { MEMBER_EXIT_REASON_MAX_LENGTH } from "../dto/member-exit-limits";
import { Department } from "../entities/department.entity";
import { MemberProfile } from "../entities/member-profile.entity";
import { Person } from "../entities/person.entity";
import { StudentProfile } from "../entities/student-profile.entity";
import { AccessibilityNeed } from "../enums/accessibility-need.enum";
import { MemberRegistrationStatus } from "../enums/member-registration-status.enum";
import { MemberStatus } from "../enums/member-status.enum";

config();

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

describe("people repository (e2e)", () => {
  let module: TestingModule;
  let service: PeopleService;
  let studentsService: StudentsService;
  let dataSource: DataSource;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        // StudentsService (provided by PeopleModule) injects EventEmitter2.
        EventEmitterModule.forRoot(),
        TypeOrmModule.forRoot({
          type: "postgres",
          ...dbConnection,
          ssl: dbUrl ? { rejectUnauthorized: false } : false,
          entities: [join(__dirname, "..", "entities", "*.entity.{ts,js}")],
          synchronize: false,
          migrationsRun: false,
        }),
        PeopleModule,
      ],
    }).compile();

    service = module.get(PeopleService);
    studentsService = module.get(StudentsService);
    dataSource = module.get(DataSource);
  });

  afterAll(async () => {
    await module.close();
  });

  beforeEach(async () => {
    await dataSource.query(
      `TRUNCATE TABLE member_profiles, student_profiles, departments, people RESTART IDENTITY CASCADE`,
    );
  });

  describe("schema", () => {
    it("has exactly the 16 expected columns", async () => {
      const rows: Array<{ column_name: string }> = await dataSource.query(
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'people' ORDER BY ordinal_position`,
      );
      const names = rows.map((r) => r.column_name);
      expect(names).toEqual(
        expect.arrayContaining([
          "id",
          "created_at",
          "updated_at",
          "deleted_at",
          "name",
          "email",
          "ra",
          "password_hash",
          "role",
          "access_enabled",
          "must_change_password",
          "birth_date",
          "phone",
          "phone_digits",
          "last_login_at",
          "previous_login_at",
        ]),
      );
      expect(names).toHaveLength(16);
    });

    it("has phone_digits as a stored generated column with the digits of phone", async () => {
      const columns: Array<{ is_generated: string; generation_expression: string | null }> =
        await dataSource.query(
          `SELECT is_generated, generation_expression FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'people' AND column_name = 'phone_digits'`,
        );
      expect(columns).toHaveLength(1);
      expect(columns[0].is_generated).toBe("ALWAYS");
      expect(columns[0].generation_expression).toContain("regexp_replace");

      const phoneDigitsOf = async (id: string): Promise<string | null> => {
        const rows: Array<{ phone_digits: string | null }> = await dataSource.query(
          `SELECT phone_digits FROM people WHERE id = $1`,
          [id],
        );
        return rows[0].phone_digits;
      };

      const ana = await service.save({ name: "Ana", phone: "43999990000" });
      expect(await phoneDigitsOf(ana.id)).toBe("43999990000");

      // A mask only comes in by SQL: the column keeps the digits anyway.
      await dataSource.query(`UPDATE people SET phone = '(11) 98888-7777' WHERE id = $1`, [ana.id]);
      expect(await phoneDigitsOf(ana.id)).toBe("11988887777");

      const bruno = await service.save({ name: "Bruno", phone: null });
      expect(await phoneDigitsOf(bruno.id)).toBeNull();

      // TypeORM reads the column and never writes it: saving a loaded person does not fail.
      const repository = dataSource.getRepository(Person);
      const loaded = await repository.findOneByOrFail({ id: ana.id });
      expect(loaded.phoneDigits).toBe("11988887777");
      loaded.name = "Ana Souza";
      loaded.phone = "43988887777";
      await repository.save(loaded);
      expect(await phoneDigitsOf(ana.id)).toBe("43988887777");
    });
  });

  describe("id format", () => {
    it("generates a UUID v7 id on save", async () => {
      const person = await service.save({ name: "Alice" });
      expect(person.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      );
    });
  });

  describe("RA uniqueness", () => {
    it("rejects a duplicate non-null RA with error code 23505", async () => {
      await service.save({ name: "A", ra: "a2210001" });
      await expect(service.save({ name: "B", ra: "a2210001" })).rejects.toMatchObject({
        code: "23505",
      });
    });

    it("accepts two people with null RA", async () => {
      const a = await service.save({ name: "C", ra: null });
      const b = await service.save({ name: "D", ra: null });
      expect(a.id).toBeDefined();
      expect(b.id).toBeDefined();
      expect(a.id).not.toBe(b.id);
    });
  });

  describe("email round-trip", () => {
    it("stores lowercased email and retrieves by lowercase key", async () => {
      await service.save({ name: "Maria", email: "Maria@X.com" });

      const repo = dataSource.getRepository(Person);
      const found = await repo.findOne({ where: { email: "maria@x.com" } });
      expect(found).not.toBeNull();
      expect(found?.email).toBe("maria@x.com");
    });
  });

  describe("soft delete", () => {
    it("hides soft-deleted records from normal find but shows them with withDeleted", async () => {
      const person = await service.save({ name: "Bob" });

      const repo = dataSource.getRepository(Person);
      await repo.softRemove(person);

      const visible = await repo.find();
      expect(visible.find((p) => p.id === person.id)).toBeUndefined();

      const all = await repo.find({ withDeleted: true });
      const found = all.find((p) => p.id === person.id);
      expect(found).toBeDefined();
      expect(found?.deletedAt).not.toBeNull();
    });
  });

  describe("error type", () => {
    it("duplicate RA throws QueryFailedError", async () => {
      await service.save({ name: "E", ra: "b1234567" });
      await expect(service.save({ name: "F", ra: "b1234567" })).rejects.toBeInstanceOf(
        QueryFailedError,
      );
    });
  });

  describe("recordLogin", () => {
    interface LoginRow {
      last_login_at: Date | null;
      previous_login_at: Date | null;
      updated_at: Date;
      // Same instants as text: microsecond precision, which a JS Date (milliseconds) loses.
      last_login_text: string | null;
      previous_login_text: string | null;
      moved_forward: boolean | null;
    }

    async function loginRow(id: string): Promise<LoginRow> {
      const rows: LoginRow[] = await dataSource.query(
        `SELECT last_login_at, previous_login_at, updated_at,
                last_login_at::text AS last_login_text,
                previous_login_at::text AS previous_login_text,
                last_login_at > previous_login_at AS moved_forward
           FROM people WHERE id = $1`,
        [id],
      );
      return rows[0];
    }

    it("starts with both login columns null", async () => {
      const person = await service.save({ name: "Alice", ra: "a0000001" });

      const row = await loginRow(person.id);

      expect(row.last_login_at).toBeNull();
      expect(row.previous_login_at).toBeNull();
    });

    it("recordLogin moves last_login_at to previous_login_at and keeps updated_at", async () => {
      const person = await service.save({ name: "Alice", ra: "a0000001" });
      const created = await loginRow(person.id);

      await service.recordLogin(person.id);
      const first = await loginRow(person.id);

      // First login: only last_login_at is set.
      expect(first.last_login_at).toBeInstanceOf(Date);
      expect(first.previous_login_at).toBeNull();

      await service.recordLogin(person.id);
      const second = await loginRow(person.id);

      // Second login: the first one is now the previous one, and the last one moved forward.
      expect(second.previous_login_text).toBe(first.last_login_text);
      expect(second.moved_forward).toBe(true);
      // A login is not a change to the person: updated_at stays the creation instant.
      expect(first.updated_at).toEqual(created.updated_at);
      expect(second.updated_at).toEqual(created.updated_at);
    });

    it("recordLogin touches only the row of the given person", async () => {
      const alice = await service.save({ name: "Alice", ra: "a0000001" });
      const bruno = await service.save({ name: "Bruno", ra: "a0000002" });

      await service.recordLogin(alice.id);

      expect((await loginRow(alice.id)).last_login_at).toBeInstanceOf(Date);
      const untouched = await loginRow(bruno.id);
      expect(untouched.last_login_at).toBeNull();
      expect(untouched.previous_login_at).toBeNull();
    });
  });

  describe("schema vs entities", () => {
    // Postgres udt_name for each TypeORM column type used by the entities.
    const UDT_NAME: Record<string, string> = {
      uuid: "uuid",
      varchar: "varchar",
      text: "text",
      date: "date",
      timestamptz: "timestamptz",
      boolean: "bool",
      smallint: "int2",
    };

    interface ColumnShape {
      name: string;
      type: string;
      length: number | null;
      nullable: boolean;
    }

    function byName(a: ColumnShape, b: ColumnShape): number {
      return a.name.localeCompare(b.name);
    }

    /** What the entity declares. TypeORM keeps `length` as a string ("200") and "" when unset. */
    function declaredColumns(entity: EntityTarget<unknown>): ColumnShape[] {
      return dataSource
        .getMetadata(entity)
        .columns.map((column) => ({
          name: column.databaseName,
          // An array column is the type of its element with "_" in front, as Postgres names it.
          type:
            (column.isArray ? "_" : "") +
            (column.type === "enum" ? (column.enumName ?? "") : UDT_NAME[String(column.type)]),
          length: column.length ? Number(column.length) : null,
          nullable: column.isNullable,
        }))
        .sort(byName);
    }

    /** What the migrations created. is_nullable is YES or NO and the length may be null. */
    async function actualColumns(table: string): Promise<ColumnShape[]> {
      const rows: Array<{
        column_name: string;
        udt_name: string;
        character_maximum_length: number | null;
        is_nullable: "YES" | "NO";
      }> = await dataSource.query(
        `SELECT column_name, udt_name, character_maximum_length, is_nullable
           FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = $1`,
        [table],
      );
      return rows
        .map((row) => ({
          name: row.column_name,
          type: row.udt_name,
          length: row.character_maximum_length ?? null,
          nullable: row.is_nullable === "YES",
        }))
        .sort(byName);
    }

    interface ForeignKeyShape {
      constraint_name: string;
      column_name: string;
      referenced_table: string;
      referenced_column: string;
      delete_rule: string | undefined;
      update_rule: string | undefined;
    }

    /** What the migrations created: name, column, target and rules of each foreign key. */
    async function actualForeignKeys(table: string): Promise<ForeignKeyShape[]> {
      return dataSource.query(
        `SELECT tc.constraint_name, kcu.column_name, ccu.table_name AS referenced_table,
                ccu.column_name AS referenced_column, rc.delete_rule, rc.update_rule
           FROM information_schema.table_constraints tc
           JOIN information_schema.key_column_usage kcu
             ON kcu.constraint_name = tc.constraint_name AND kcu.table_schema = tc.table_schema
           JOIN information_schema.constraint_column_usage ccu
             ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
           JOIN information_schema.referential_constraints rc
             ON rc.constraint_name = tc.constraint_name AND rc.constraint_schema = tc.table_schema
          WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = 'public'
            AND tc.table_name = $1
          ORDER BY tc.constraint_name`,
        [table],
      );
    }

    /** What the entity declares with @ForeignKey. */
    function declaredForeignKeys(entity: EntityTarget<unknown>): ForeignKeyShape[] {
      return dataSource
        .getMetadata(entity)
        .foreignKeys.map((foreignKey) => ({
          constraint_name: foreignKey.name,
          column_name: foreignKey.columnNames[0],
          referenced_table: foreignKey.referencedTablePath,
          referenced_column: foreignKey.referencedColumnNames[0],
          delete_rule: foreignKey.onDelete,
          update_rule: foreignKey.onUpdate,
        }))
        .sort((a, b) => a.constraint_name.localeCompare(b.constraint_name));
    }

    async function indexDefinition(table: string, name: string): Promise<string[]> {
      const rows: Array<{ indexdef: string }> = await dataSource.query(
        `SELECT indexdef FROM pg_indexes
          WHERE schemaname = 'public' AND tablename = $1 AND indexname = $2`,
        [table, name],
      );
      return rows.map((row) => row.indexdef);
    }

    it("matches the entity metadata column by column (name, type, length, nullability)", async () => {
      expect(await actualColumns("people")).toEqual(declaredColumns(Person));
      expect(await actualColumns("student_profiles")).toEqual(declaredColumns(StudentProfile));
      expect(await actualColumns("member_profiles")).toEqual(declaredColumns(MemberProfile));
      expect(await actualColumns("departments")).toEqual(declaredColumns(Department));
    });

    it("has the unique index uq_student_profiles_person_id", async () => {
      const rows: Array<{ indexdef: string }> = await dataSource.query(
        `SELECT indexdef FROM pg_indexes
          WHERE schemaname = 'public' AND tablename = 'student_profiles'
            AND indexname = 'uq_student_profiles_person_id'`,
      );

      expect(rows).toHaveLength(1);
      expect(rows[0].indexdef).toContain("CREATE UNIQUE INDEX");
      expect(rows[0].indexdef).toContain("(person_id)");
    });

    it("has the three named foreign keys to people", async () => {
      const declared = declaredForeignKeys(StudentProfile);

      expect(declared.map((foreignKey) => foreignKey.constraint_name)).toEqual([
        "fk_student_profiles_archived_by_id",
        "fk_student_profiles_created_by_id",
        "fk_student_profiles_person_id",
      ]);
      expect(await actualForeignKeys("student_profiles")).toEqual(declared);
    });

    it("has the unique indexes uq_member_profiles_person_id and uq_departments_name", async () => {
      const profileIndex = await indexDefinition("member_profiles", "uq_member_profiles_person_id");
      const departmentIndex = await indexDefinition("departments", "uq_departments_name");

      expect(profileIndex).toHaveLength(1);
      expect(profileIndex[0]).toContain("CREATE UNIQUE INDEX");
      expect(profileIndex[0]).toContain("(person_id)");
      // The name is unique ignoring case: the index is on lower(name), not on name. It is an
      // expression index, which the Department entity cannot declare (see its JSDoc), so this
      // is where it is checked.
      expect(departmentIndex).toHaveLength(1);
      expect(departmentIndex[0]).toContain("CREATE UNIQUE INDEX");
      expect(departmentIndex[0]).toMatch(/lower\(.*name.*\)/i);
    });

    it("rejects two department names that differ only in case with 23505 on uq_departments_name", async () => {
      const repository = dataSource.getRepository(Department);
      await repository.save(repository.create({ name: "Tecnologia" }));

      await expect(
        repository.save(repository.create({ name: "TECNOLOGIA" })),
      ).rejects.toMatchObject({ code: "23505", constraint: "uq_departments_name" });
      // A different name is fine.
      await repository.save(repository.create({ name: "Comunicação" }));
    });

    it("has the trigram search indexes on people", async () => {
      const nameIndex = await indexDefinition("people", "idx_people_name_search");
      const raIndex = await indexDefinition("people", "idx_people_ra_search");

      expect(nameIndex).toHaveLength(1);
      expect(nameIndex[0]).toMatch(/USING gin \(.*search_normalize\(.*\bname\b.*\) gin_trgm_ops\)/);
      expect(raIndex).toHaveLength(1);
      expect(raIndex[0]).toMatch(/USING gin \(.*search_normalize\(.*\bra\b.*\) gin_trgm_ops\)/);

      const plan = await dataSource.transaction(async (manager) => {
        await manager.query("SET LOCAL enable_seqscan = off");
        const rows: Array<{ "QUERY PLAN": string }> = await manager.query(
          `EXPLAIN SELECT id FROM people
            WHERE public.search_normalize(name) LIKE public.search_normalize($1) ESCAPE '\\'`,
          ["%jose%"],
        );
        return rows.map((row) => row["QUERY PLAN"]).join("\n");
      });
      expect(plan).toContain("idx_people_name_search");
    });

    it("has the GUS-106 search indexes idx_people_email_search and idx_people_phone_digits_search", async () => {
      const emailIndex = await indexDefinition("people", "idx_people_email_search");
      const phoneIndex = await indexDefinition("people", "idx_people_phone_digits_search");

      expect(emailIndex).toHaveLength(1);
      expect(emailIndex[0]).toMatch(
        /USING gin \(.*search_normalize\(.*\bemail\b.*\) gin_trgm_ops\)/,
      );
      expect(phoneIndex).toHaveLength(1);
      expect(phoneIndex[0]).toMatch(/USING gin \(phone_digits gin_trgm_ops\)/);

      // The expression of each query is the one of its index (section 12). On a near-empty table
      // the partial uq_people_email (its WHERE email IS NOT NULL follows from the LIKE) is cheaper
      // than the GIN, so it is dropped in a transaction that is always rolled back, as
      // lessons.repository.e2e does with idx_lessons_class_id_date.
      const queryRunner = dataSource.createQueryRunner();
      await queryRunner.connect();
      await queryRunner.startTransaction();
      try {
        await queryRunner.query("SET LOCAL enable_seqscan = off");
        await queryRunner.query("DROP INDEX uq_people_email");
        const explain = async (sql: string, term: string): Promise<string> => {
          const rows: Array<{ "QUERY PLAN": string }> = await queryRunner.query(`EXPLAIN ${sql}`, [
            term,
          ]);
          return rows.map((row) => row["QUERY PLAN"]).join("\n");
        };

        expect(
          await explain(
            `SELECT id FROM people
              WHERE public.search_normalize(email) LIKE public.search_normalize($1) ESCAPE '\\'`,
            "%souza%",
          ),
        ).toContain("idx_people_email_search");
        expect(
          await explain(`SELECT id FROM people WHERE phone_digits LIKE $1`, "%98888%"),
        ).toContain("idx_people_phone_digits_search");
      } finally {
        await queryRunner.rollbackTransaction();
        await queryRunner.release();
      }
    });

    it("has the four named foreign keys of member_profiles", async () => {
      const declared = declaredForeignKeys(MemberProfile);

      expect(declared.map((foreignKey) => foreignKey.constraint_name)).toEqual([
        "fk_member_profiles_deactivated_by_id",
        "fk_member_profiles_department_id",
        "fk_member_profiles_person_id",
        "fk_member_profiles_reviewed_by_id",
      ]);
      expect(declared.map((foreignKey) => foreignKey.referenced_table)).toEqual([
        "people",
        "departments",
        "people",
        "people",
      ]);
      expect(await actualForeignKeys("member_profiles")).toEqual(declared);
    });

    it("has the enum type member_profiles_status_enum with the values of MemberStatus, in order", async () => {
      const rows: Array<{ enumlabel: string }> = await dataSource.query(
        `SELECT e.enumlabel
           FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
          WHERE t.typname = 'member_profiles_status_enum'
          ORDER BY e.enumsortorder`,
      );

      expect(rows.map((row) => row.enumlabel)).toEqual(["active", "inactive"]);
      expect(rows.map((row) => row.enumlabel)).toEqual(Object.values(MemberStatus));
    });

    it("has the check constraint ck_member_profiles_exit_date declared by the entity", async () => {
      const declared = dataSource
        .getMetadata(MemberProfile)
        .checks.map((check) => ({ name: check.name, expression: check.expression }));
      expect(declared).toEqual([
        {
          name: "ck_member_profiles_exit_date",
          expression: `("status" = 'inactive') = ("exit_date" IS NOT NULL)`,
        },
      ]);

      const actual: Array<{ conname: string; definition: string }> = await dataSource.query(
        `SELECT conname, pg_get_constraintdef(oid) AS definition
           FROM pg_constraint
          WHERE conrelid = 'member_profiles'::regclass AND contype = 'c'`,
      );

      expect(actual.map((check) => check.conname)).toEqual(["ck_member_profiles_exit_date"]);
      expect(actual[0].definition).toMatch(/status.*'inactive'/);
      expect(actual[0].definition).toMatch(/exit_date IS NOT NULL/);
    });

    it("keeps MEMBER_EXIT_REASON_MAX_LENGTH equal to the length of exit_reason, and exit_note as text", async () => {
      const columns = Object.fromEntries(
        (await actualColumns("member_profiles")).map((column) => [column.name, column]),
      );

      expect(columns.exit_reason.length).toBe(MEMBER_EXIT_REASON_MAX_LENGTH);
      expect(columns.exit_note).toMatchObject({ type: "text", length: null });
    });

    it("defaults accessibility_needs to the empty list", async () => {
      const person = await service.save({ name: "Maria" });

      await dataSource.query(
        `INSERT INTO student_profiles (id, person_id, created_by_id)
         VALUES (gen_random_uuid(), $1, $1)`,
        [person.id],
      );

      const rows: Array<{ accessibility_needs: string[] }> = await dataSource.query(
        `SELECT accessibility_needs::text[] AS accessibility_needs
           FROM student_profiles WHERE person_id = $1`,
        [person.id],
      );
      expect(rows).toEqual([{ accessibility_needs: [] }]);
    });

    it("has the enum type student_profiles_accessibility_needs_enum with the values of AccessibilityNeed, in order, and no none", async () => {
      const rows: Array<{ enumlabel: string }> = await dataSource.query(
        `SELECT e.enumlabel
           FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
          WHERE t.typname = 'student_profiles_accessibility_needs_enum'
          ORDER BY e.enumsortorder`,
      );

      expect(rows.map((row) => row.enumlabel)).toEqual(Object.values(AccessibilityNeed));
      expect(rows.map((row) => row.enumlabel)).not.toContain("none");

      // The type of the single category is gone with its column.
      const old: Array<{ typname: string }> = await dataSource.query(
        `SELECT typname FROM pg_type WHERE typname = 'student_profiles_accessibility_need_enum'`,
      );
      expect(old).toEqual([]);
    });

    it("rejects a value outside the enum in accessibility_needs with 22P02", async () => {
      const person = await service.save({ name: "Maria" });

      await expect(
        dataSource.query(
          `INSERT INTO student_profiles (id, person_id, created_by_id, accessibility_needs)
           VALUES (gen_random_uuid(), $1, $1, '{visual,none}')`,
          [person.id],
        ),
      ).rejects.toMatchObject({ code: "22P02" });
    });

    it("rejects a second profile for the same person with 23505", async () => {
      const person = await service.save({ name: "Maria" });
      const repository = dataSource.getRepository(StudentProfile);
      const newProfile = () =>
        repository.save(repository.create({ personId: person.id, createdById: person.id }));

      await newProfile();

      await expect(newProfile()).rejects.toMatchObject({
        code: "23505",
        constraint: "uq_student_profiles_person_id",
      });
    });

    it("round-trips every StudentProfile and Person field, with birthDate as YYYY-MM-DD", async () => {
      const actor = await service.save({ name: "Coordinator" });
      const person = await service.save({
        name: "Maria Silva Santos",
        email: "maria.santos@example.com",
        birthDate: "1958-04-12",
        phone: "43999990000",
      });
      const archivedAt = new Date("2026-09-15T10:00:00.000Z");

      const repository = dataSource.getRepository(StudentProfile);
      await repository.save(
        repository.create({
          personId: person.id,
          education: "Ensino fundamental completo",
          hasSmartphone: true,
          hasComputer: false,
          howFoundUs: "Indicação de uma amiga",
          emergencyContactName: "Ana Santos",
          emergencyContactPhone: "43988887777",
          accessibilityNeeds: [AccessibilityNeed.HEARING, AccessibilityNeed.COGNITIVE],
          supportResource: "Fonte ampliada",
          classNeeds: "Sentar perto do projetor",
          createdById: actor.id,
          archive: { archivedAt, archivedById: actor.id, archiveReason: "Mudou de cidade." },
        }),
      );

      const loadedPerson = await dataSource
        .getRepository(Person)
        .findOneByOrFail({ id: person.id });
      expect(loadedPerson.birthDate).toBe("1958-04-12");
      expect(loadedPerson.phone).toBe("43999990000");

      const loaded = await repository.findOneByOrFail({ personId: person.id });
      expect(loaded).toMatchObject({
        personId: person.id,
        education: "Ensino fundamental completo",
        hasSmartphone: true,
        hasComputer: false,
        howFoundUs: "Indicação de uma amiga",
        emergencyContactName: "Ana Santos",
        emergencyContactPhone: "43988887777",
        accessibilityNeeds: [AccessibilityNeed.HEARING, AccessibilityNeed.COGNITIVE],
        supportResource: "Fonte ampliada",
        classNeeds: "Sentar perto do projetor",
        createdById: actor.id,
        deletedAt: null,
      });
      expect(loaded.archive.archivedAt).toEqual(archivedAt);
      expect(loaded.archive.archivedById).toBe(actor.id);
      expect(loaded.archive.archiveReason).toBe("Mudou de cidade.");

      // The column is a plain date: no time, no time zone.
      const rows: Array<{ birth_date: string }> = await dataSource.query(
        `SELECT birth_date::text AS birth_date FROM people WHERE id = $1`,
        [person.id],
      );
      expect(rows).toEqual([{ birth_date: "1958-04-12" }]);
    });

    it("keeps the archive columns null for an active student", async () => {
      const person = await service.save({ name: "Maria" });
      const repository = dataSource.getRepository(StudentProfile);
      await repository.save(repository.create({ personId: person.id, createdById: person.id }));

      const loaded = await repository.findOneByOrFail({ personId: person.id });

      expect(loaded.archive).toMatchObject({
        archivedAt: null,
        archivedById: null,
        archiveReason: null,
      });
      expect(loaded.accessibilityNeeds).toEqual([]);
    });

    it("defaults must_change_password to false", async () => {
      const person = await service.save({ name: "Maria" });

      const rows: Array<{ must_change_password: boolean }> = await dataSource.query(
        `SELECT must_change_password FROM people WHERE id = $1`,
        [person.id],
      );
      expect(rows).toEqual([{ must_change_password: false }]);

      // The entity reads the column back as a boolean, never as null or undefined.
      const loaded = await dataSource.getRepository(Person).findOneByOrFail({ id: person.id });
      expect(loaded.mustChangePassword).toBe(false);
    });

    it("defaults registration_status to pending", async () => {
      const person = await service.save({ name: "Ana Torres" });

      await dataSource.query(
        `INSERT INTO member_profiles (id, person_id) VALUES (gen_random_uuid(), $1)`,
        [person.id],
      );

      const rows: Array<{ registration_status: string }> = await dataSource.query(
        `SELECT registration_status FROM member_profiles WHERE person_id = $1`,
        [person.id],
      );
      expect(rows).toEqual([{ registration_status: "pending" }]);
    });

    it("rejects a second member profile for the same person with 23505", async () => {
      const person = await service.save({ name: "Ana Torres" });
      const repository = dataSource.getRepository(MemberProfile);
      const newProfile = () => repository.save(repository.create({ personId: person.id }));

      await newProfile();

      await expect(newProfile()).rejects.toMatchObject({
        code: "23505",
        constraint: "uq_member_profiles_person_id",
      });
    });

    it("round-trips every MemberProfile field, with joinedAt as YYYY-MM-DD", async () => {
      const reviewer = await service.save({ name: "Coordinator", role: Role.COORDINATOR });
      const person = await service.save({ name: "Ana Torres", email: "ana.torres@example.com" });
      const department = await dataSource
        .getRepository(Department)
        .save(dataSource.getRepository(Department).create({ name: "Tecnologia" }));
      const submittedAt = new Date("2026-09-20T12:00:00.000Z");
      const reviewedAt = new Date("2026-09-21T15:30:00.000Z");

      const repository = dataSource.getRepository(MemberProfile);
      await repository.save(
        repository.create({
          personId: person.id,
          registrationStatus: MemberRegistrationStatus.APPROVED,
          requestedRole: Role.DIRECTOR,
          cpf: "52998224725",
          address: "Rua das Acácias, 120, apto 42",
          city: "São Paulo",
          state: "SP",
          institutionalEmail: "ana.torres@example.edu",
          course: "Sistemas de Informação",
          semester: 7,
          className: "SI-2024-N",
          departmentId: department.id,
          volunteerTermUrl: "https://drive.google.com/file/d/exemplo/view",
          mainFunction: "Monitora de informática",
          joinedAt: "2026-09-01",
          submittedAt,
          reviewedAt,
          reviewedById: reviewer.id,
          reviewNote: "Documentos conferidos.",
        }),
      );

      const loaded = await repository.findOneByOrFail({ personId: person.id });
      expect(loaded).toMatchObject({
        personId: person.id,
        registrationStatus: MemberRegistrationStatus.APPROVED,
        requestedRole: Role.DIRECTOR,
        cpf: "52998224725",
        address: "Rua das Acácias, 120, apto 42",
        city: "São Paulo",
        state: "SP",
        institutionalEmail: "ana.torres@example.edu",
        course: "Sistemas de Informação",
        semester: 7,
        className: "SI-2024-N",
        departmentId: department.id,
        volunteerTermUrl: "https://drive.google.com/file/d/exemplo/view",
        mainFunction: "Monitora de informática",
        joinedAt: "2026-09-01",
        reviewedById: reviewer.id,
        reviewNote: "Documentos conferidos.",
        deletedAt: null,
      });
      expect(loaded.submittedAt).toEqual(submittedAt);
      expect(loaded.reviewedAt).toEqual(reviewedAt);

      // The column is a plain date: no time, no time zone.
      const rows: Array<{ joined_at: string }> = await dataSource.query(
        `SELECT joined_at::text AS joined_at FROM member_profiles WHERE person_id = $1`,
        [person.id],
      );
      expect(rows).toEqual([{ joined_at: "2026-09-01" }]);
    });

    it("defaults status to active with the exit columns null", async () => {
      const person = await service.save({ name: "Ana Torres" });

      await dataSource.query(
        `INSERT INTO member_profiles (id, person_id) VALUES (gen_random_uuid(), $1)`,
        [person.id],
      );

      const rows: unknown[] = await dataSource.query(
        `SELECT status, exit_date, exit_reason, exit_note, deactivated_at, deactivated_by_id
           FROM member_profiles WHERE person_id = $1`,
        [person.id],
      );
      expect(rows).toEqual([
        {
          status: "active",
          exit_date: null,
          exit_reason: null,
          exit_note: null,
          deactivated_at: null,
          deactivated_by_id: null,
        },
      ]);
    });

    it("rejects status inactive without exit_date, and an exit_date on an active profile, with 23514 on ck_member_profiles_exit_date", async () => {
      const person = await service.save({ name: "Ana Torres" });

      await expect(
        dataSource.query(
          `INSERT INTO member_profiles (id, person_id, status) VALUES (gen_random_uuid(), $1, 'inactive')`,
          [person.id],
        ),
      ).rejects.toMatchObject({ code: "23514", constraint: "ck_member_profiles_exit_date" });
      await expect(
        dataSource.query(
          `INSERT INTO member_profiles (id, person_id, exit_date) VALUES (gen_random_uuid(), $1, '2026-09-30')`,
          [person.id],
        ),
      ).rejects.toMatchObject({ code: "23514", constraint: "ck_member_profiles_exit_date" });

      await dataSource.query(
        `INSERT INTO member_profiles (id, person_id, status, exit_date)
         VALUES (gen_random_uuid(), $1, 'inactive', '2026-09-30')`,
        [person.id],
      );
    });

    it("round-trips the exit of an inactive profile, with exitDate as YYYY-MM-DD", async () => {
      const coordinator = await service.save({ name: "Coordinator", role: Role.COORDINATOR });
      const person = await service.save({ name: "Ana Torres", role: Role.MEMBER });
      const deactivatedAt = new Date("2026-10-01T13:00:00.000Z");

      const repository = dataSource.getRepository(MemberProfile);
      await repository.save(
        repository.create({
          personId: person.id,
          registrationStatus: MemberRegistrationStatus.APPROVED,
          joinedAt: "2026-03-01",
          status: MemberStatus.INACTIVE,
          exitDate: "2026-09-30",
          exitReason: "Formou-se.",
          exitNote: "Vai fazer mestrado em outra cidade.",
          deactivatedAt,
          deactivatedById: coordinator.id,
        }),
      );

      const loaded = await repository.findOneByOrFail({ personId: person.id });
      expect(loaded).toMatchObject({
        status: MemberStatus.INACTIVE,
        exitDate: "2026-09-30",
        exitReason: "Formou-se.",
        exitNote: "Vai fazer mestrado em outra cidade.",
        deactivatedById: coordinator.id,
      });
      expect(loaded.deactivatedAt).toEqual(deactivatedAt);

      const rows: Array<{ exit_date: string }> = await dataSource.query(
        `SELECT exit_date::text AS exit_date FROM member_profiles WHERE person_id = $1`,
        [person.id],
      );
      expect(rows).toEqual([{ exit_date: "2026-09-30" }]);
    });

    it("backfill approves existing members and directors once and skips coordinators, superadmin, people without role and soft-deleted people", async () => {
      const member = await service.save({ name: "Member", ra: "a0000001", role: Role.MEMBER });
      const director = await service.save({
        name: "Director",
        ra: "a0000002",
        role: Role.DIRECTOR,
      });
      const coordinator = await service.save({ name: "Coordinator", role: Role.COORDINATOR });
      const superadmin = await service.save({ name: "Superadmin", role: Role.SUPERADMIN });
      const noRole = await service.save({ name: "No role", ra: "a0000003" });
      const deleted = await service.save({ name: "Deleted", ra: "a0000004", role: Role.MEMBER });
      await dataSource.query(`UPDATE people SET deleted_at = now() WHERE id = $1`, [deleted.id]);
      // A member that already has a profile (pending) must keep it untouched.
      const alreadyPending = await service.save({
        name: "Already pending",
        ra: "a0000005",
        role: Role.MEMBER,
      });
      const repository = dataSource.getRepository(MemberProfile);
      await repository.save(
        repository.create({
          personId: alreadyPending.id,
          registrationStatus: MemberRegistrationStatus.PENDING,
        }),
      );

      // Twice: the second run must not insert again (NOT EXISTS) nor fail on the unique index.
      await dataSource.query(BACKFILL_APPROVED_MEMBERS_SQL);
      await dataSource.query(BACKFILL_APPROVED_MEMBERS_SQL);

      const rows: Array<{
        person_id: string;
        registration_status: string;
        requested_role: string | null;
        reviewed_at: Date | null;
      }> = await dataSource.query(
        `SELECT person_id, registration_status, requested_role, reviewed_at FROM member_profiles`,
      );
      const byPerson = new Map(rows.map((row) => [row.person_id, row]));

      expect(rows).toHaveLength(3);
      expect(byPerson.get(member.id)).toMatchObject({
        registration_status: "approved",
        requested_role: "member",
        reviewed_at: null,
      });
      expect(byPerson.get(director.id)).toMatchObject({
        registration_status: "approved",
        requested_role: "director",
        reviewed_at: null,
      });
      expect(byPerson.get(alreadyPending.id)).toMatchObject({ registration_status: "pending" });
      for (const skipped of [coordinator, superadmin, noRole, deleted]) {
        expect(byPerson.has(skipped.id)).toBe(false);
      }
    });
  });

  describe("StudentsService.findByIds", () => {
    const UNKNOWN_ID = "01999a3e-0000-7000-8000-000000000000";

    async function registerStudent(actorId: string, name: string) {
      return studentsService.create({ name, birthDate: "1958-04-12" }, actorId);
    }

    it("returns the students of the given ids and ignores unknown ids", async () => {
      const actor = await service.save({ name: "Coordinator" });
      const maria = await registerStudent(actor.id, "Maria Silva Santos");
      const jose = await registerStudent(actor.id, "José Souza");

      const found = await studentsService.findByIds([maria.id, UNKNOWN_ID, jose.id, maria.id]);

      expect(found.map((student) => student.id).sort()).toEqual([maria.id, jose.id].sort());
      expect(found.find((student) => student.id === maria.id)?.name).toBe("Maria Silva Santos");
      // The actor is a Person without a student profile: not a student.
      expect(await studentsService.findByIds([actor.id])).toEqual([]);
      expect(await studentsService.findByIds([])).toEqual([]);
    });

    it("skips archived students when excludeArchived is true and keeps them by default", async () => {
      const actor = await service.save({ name: "Coordinator" });
      const maria = await registerStudent(actor.id, "Maria Silva Santos");
      const jose = await registerStudent(actor.id, "José Souza");
      await studentsService.archive(jose.id, { reason: "Mudou de cidade." }, actor.id);

      const byDefault = await studentsService.findByIds([maria.id, jose.id]);
      const onlyActive = await studentsService.findByIds([maria.id, jose.id], {
        excludeArchived: true,
      });

      expect(byDefault.map((student) => student.id).sort()).toEqual([maria.id, jose.id].sort());
      expect(byDefault.find((student) => student.id === jose.id)?.archivedAt).not.toBeNull();
      expect(onlyActive.map((student) => student.id)).toEqual([maria.id]);
    });
  });
});
