import "reflect-metadata";
import { join } from "node:path";
import { verify } from "argon2";
import { DataSource } from "typeorm";
import { DEV_SEED_DEFAULT_PASSWORD, DEV_SEED_MARKER_RA, seedDevData } from "../dev-data.seed";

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

const NOW = new Date("2026-12-01T15:00:00-03:00");

describe("seedDevData (e2e)", () => {
  let dataSource: DataSource;

  async function truncate(): Promise<void> {
    await dataSource.query(
      "TRUNCATE TABLE invites, people, departments, editions RESTART IDENTITY CASCADE",
    );
  }

  async function distinct(table: string, column: string): Promise<string[]> {
    const rows: Array<{ value: string }> = await dataSource.query(
      `SELECT DISTINCT "${column}"::text AS value FROM "${table}" WHERE "${column}" IS NOT NULL ORDER BY 1`,
    );
    return rows.map((row) => row.value);
  }

  async function count(table: string): Promise<number> {
    const rows: Array<{ total: string }> = await dataSource.query(
      `SELECT count(*) AS total FROM "${table}"`,
    );
    return Number(rows[0].total);
  }

  beforeAll(async () => {
    dataSource = new DataSource({
      type: "postgres",
      ...dbConnection,
      ssl: dbUrl ? { rejectUnauthorized: false } : false,
      entities: [join(__dirname, "..", "..", "..", "modules", "**", "*.entity.{ts,js}")],
      synchronize: false,
    });
    await dataSource.initialize();
  });

  beforeEach(truncate);

  afterAll(async () => {
    await truncate();
    await dataSource.destroy();
  });

  it("fills every module with rows that cover the states of each entity", async () => {
    const result = await seedDevData(dataSource, { now: NOW });

    expect(result.skipped).toBe(false);
    for (const table of [
      "people",
      "member_profiles",
      "student_profiles",
      "departments",
      "invites",
      "lesson_plans",
      "lesson_plan_contents",
      "courses",
      "course_lesson_plans",
      "course_prerequisites",
      "editions",
      "classes",
      "enrollments",
      "lessons",
      "lesson_assignments",
      "member_attendance",
      "member_attendance_corrections",
      "student_attendance",
      "attendance_corrections",
      "hour_entries",
      "hour_entry_events",
      "hour_category_notes",
    ]) {
      expect({ table, rows: await count(table) }).toEqual({ table, rows: result.counts[table] });
      expect(result.counts[table]).toBeGreaterThan(0);
    }

    expect(await distinct("people", "role")).toEqual([
      "coordinator",
      "director",
      "member",
      "superadmin",
    ]);
    expect(await distinct("member_profiles", "registration_status")).toEqual([
      "approved",
      "pending",
      "rejected",
    ]);
    expect(await distinct("member_profiles", "status")).toEqual(["active", "inactive"]);
    expect(await distinct("classes", "status")).toEqual(["completed", "in_progress", "planned"]);
    expect(await distinct("enrollments", "status")).toEqual(["active", "completed", "dropped"]);
    expect(await distinct("lessons", "status")).toEqual([
      "cancelled",
      "confirmed",
      "done",
      "planned",
    ]);
    expect(await distinct("lesson_assignments", "status")).toEqual([
      "cancelled",
      "confirmed",
      "declined",
      "expired",
      "pending",
    ]);
    expect(await distinct("member_attendance", "status")).toEqual(["absent", "present"]);
    expect(await distinct("student_attendance", "status")).toEqual(["absent", "present"]);
    expect(await distinct("hour_entries", "status")).toEqual([
      "adjusted",
      "approved",
      "pending",
      "rejected",
    ]);
    expect(await distinct("hour_entries", "origin")).toEqual(["attendance", "manual", "on_behalf"]);
  });

  it("gives every account the development password without a pending change", async () => {
    const result = await seedDevData(dataSource, { now: NOW });

    const rows: Array<{ password_hash: string; must_change_password: boolean }> =
      await dataSource.query(
        "SELECT password_hash, must_change_password FROM people WHERE ra = ANY($1)",
        [result.accounts.map((account) => account.ra)],
      );

    expect(rows).toHaveLength(result.accounts.length);
    for (const row of rows) {
      expect(row.must_change_password).toBe(false);
      await expect(verify(row.password_hash, DEV_SEED_DEFAULT_PASSWORD)).resolves.toBe(true);
    }
  });

  it("only adds: keeps the rows already in the database and reuses departments by name", async () => {
    await dataSource.query(
      `INSERT INTO departments (id, name) VALUES (gen_random_uuid(), 'ensino')`,
    );
    await dataSource.query(
      `INSERT INTO people (id, name, ra) VALUES (gen_random_uuid(), 'Pessoa Existente', 'a7654321')`,
    );

    await seedDevData(dataSource, { now: NOW });

    expect(await count("departments")).toBe(3);
    const existing: unknown[] = await dataSource.query(
      "SELECT 1 FROM people WHERE ra = 'a7654321'",
    );
    expect(existing).toHaveLength(1);
  });

  it("is a no-op on the second run", async () => {
    await seedDevData(dataSource, { now: NOW });
    const people = await count("people");
    const hours = await count("hour_entries");

    const second = await seedDevData(dataSource, { now: NOW });

    expect(second.skipped).toBe(true);
    expect(await count("people")).toBe(people);
    expect(await count("hour_entries")).toBe(hours);
    const markers: unknown[] = await dataSource.query("SELECT 1 FROM people WHERE ra = $1", [
      DEV_SEED_MARKER_RA,
    ]);
    expect(markers).toHaveLength(1);
  });

  it("refuses to run with NODE_ENV=production and writes nothing", async () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      await expect(seedDevData(dataSource, { now: NOW })).rejects.toThrow("NODE_ENV=production");
    } finally {
      process.env.NODE_ENV = previous;
    }

    expect(await count("people")).toBe(0);
  });
});
