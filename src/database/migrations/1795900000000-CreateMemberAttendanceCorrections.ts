import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * The history of the corrections of the attendance of the members (GUS-180): from which status to
 * which, why (optionally), who did it and when.
 *
 * - `member_attendance_corrections`: append-only, by the trigger
 *   `trg_member_attendance_corrections_append_only` (UPDATE and DELETE raise 23001), the pattern of
 *   `attendance_corrections` and `hour_entry_events`. A row trigger does not fire on TRUNCATE, so the
 *   cleanup of the e2e still works. A correction changes the status, and its reason is optional but
 *   never blank (the two CHECKs). The reason is free text that may carry health data (RNF-13): it
 *   never goes to an audit event.
 * - `member_attendance_status_enum` is NOT created here: the from and to of a correction reuse the
 *   type of `member_attendance.status`, created by CreateMemberAttendance1795000000500, as
 *   `attendance_corrections` reuses `student_attendance_status_enum`.
 * - There is no backfill: before this migration a correction overwrote the row of the attendance and
 *   was kept nowhere else (the audit events are not persisted yet, E9.b), so the corrections made
 *   until now have no row here.
 * - `down()` drops everything in the reverse order, with no IF EXISTS: a broken revert must fail
 *   loudly in CI.
 */
export class CreateMemberAttendanceCorrections1795900000000 implements MigrationInterface {
  name = "CreateMemberAttendanceCorrections1795900000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "member_attendance_corrections" (
        "id"                   uuid                                     NOT NULL,
        "created_at"           TIMESTAMP WITH TIME ZONE                 NOT NULL DEFAULT now(),
        "updated_at"           TIMESTAMP WITH TIME ZONE                 NOT NULL DEFAULT now(),
        "deleted_at"           TIMESTAMP WITH TIME ZONE,
        "member_attendance_id" uuid                                     NOT NULL,
        "from_status"          "public"."member_attendance_status_enum" NOT NULL,
        "to_status"            "public"."member_attendance_status_enum" NOT NULL,
        "reason"               character varying(500),
        "corrected_by_id"      uuid                                     NOT NULL,
        CONSTRAINT "PK_member_attendance_corrections" PRIMARY KEY ("id"),
        CONSTRAINT "ck_member_attendance_corrections_status_changed" CHECK ("from_status" <> "to_status"),
        CONSTRAINT "ck_member_attendance_corrections_reason" CHECK ("reason" IS NULL OR length(btrim("reason")) > 0)
      )
    `);
    // The history of one attendance.
    await queryRunner.query(
      `CREATE INDEX "idx_member_attendance_corrections_member_attendance_id" ON "member_attendance_corrections" ("member_attendance_id")`,
    );
    await queryRunner.query(
      `ALTER TABLE "member_attendance_corrections" ADD CONSTRAINT "fk_member_attendance_corrections_member_attendance_id" FOREIGN KEY ("member_attendance_id") REFERENCES "member_attendance"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "member_attendance_corrections" ADD CONSTRAINT "fk_member_attendance_corrections_corrected_by_id" FOREIGN KEY ("corrected_by_id") REFERENCES "people"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
    await queryRunner.query(`
      CREATE FUNCTION "public"."member_attendance_corrections_append_only"() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'member_attendance_corrections is append-only: % is not allowed', TG_OP
          USING ERRCODE = 'restrict_violation';
      END
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER "trg_member_attendance_corrections_append_only"
      BEFORE UPDATE OR DELETE ON "member_attendance_corrections"
      FOR EACH ROW EXECUTE FUNCTION "public"."member_attendance_corrections_append_only"()
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP TRIGGER "trg_member_attendance_corrections_append_only" ON "member_attendance_corrections"`,
    );
    await queryRunner.query(`DROP FUNCTION "public"."member_attendance_corrections_append_only"()`);
    await queryRunner.query(
      `ALTER TABLE "member_attendance_corrections" DROP CONSTRAINT "fk_member_attendance_corrections_corrected_by_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "member_attendance_corrections" DROP CONSTRAINT "fk_member_attendance_corrections_member_attendance_id"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."idx_member_attendance_corrections_member_attendance_id"`,
    );
    await queryRunner.query(`DROP TABLE "member_attendance_corrections"`);
  }
}
