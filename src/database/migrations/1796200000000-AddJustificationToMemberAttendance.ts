import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * The justification of an absence of a member (GUS-200), the mirror of the one of a student
 * (GUS-166): why the teacher or the monitor missed the lesson, a note, who justified it and when.
 *
 * - The reason reuses `student_attendance_justification_reason_enum`, the type of the student: one
 *   TS enum (`AbsenceJustificationReason`) is one Postgres type, so a new reason is one
 *   `ADD VALUE`. The type belongs to `student_attendance` (1795000000900), which runs before this
 *   one, and is not touched here.
 * - The four columns are nullable and have no default, so every row that exists stays as it is
 *   (no justification) and the ALTER does not rewrite the table.
 * - The two CHECKs are the ones of the student: the justification only exists on an absence, and
 *   its reason, who and when come together, the note only with a reason.
 * - `down()` drops the foreign key, the two CHECKs and the four columns, with no IF EXISTS: a broken
 *   revert must fail loudly in CI.
 */
export class AddJustificationToMemberAttendance1796200000000 implements MigrationInterface {
  name = "AddJustificationToMemberAttendance1796200000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "member_attendance" ADD "justification_reason" "public"."student_attendance_justification_reason_enum"`,
    );
    await queryRunner.query(
      `ALTER TABLE "member_attendance" ADD "justification_note" character varying(500)`,
    );
    await queryRunner.query(`ALTER TABLE "member_attendance" ADD "justified_by_id" uuid`);
    await queryRunner.query(
      `ALTER TABLE "member_attendance" ADD "justified_at" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "member_attendance" ADD CONSTRAINT "ck_member_attendance_justification_absent" CHECK ("justification_reason" IS NULL OR "status" = 'absent')`,
    );
    await queryRunner.query(
      `ALTER TABLE "member_attendance" ADD CONSTRAINT "ck_member_attendance_justification_columns" CHECK (("justification_reason" IS NULL) = ("justified_by_id" IS NULL) AND ("justification_reason" IS NULL) = ("justified_at" IS NULL) AND ("justification_note" IS NULL OR "justification_reason" IS NOT NULL))`,
    );
    await queryRunner.query(
      `ALTER TABLE "member_attendance" ADD CONSTRAINT "fk_member_attendance_justified_by_id" FOREIGN KEY ("justified_by_id") REFERENCES "people"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "member_attendance" DROP CONSTRAINT "fk_member_attendance_justified_by_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "member_attendance" DROP CONSTRAINT "ck_member_attendance_justification_columns"`,
    );
    await queryRunner.query(
      `ALTER TABLE "member_attendance" DROP CONSTRAINT "ck_member_attendance_justification_absent"`,
    );
    await queryRunner.query(`ALTER TABLE "member_attendance" DROP COLUMN "justified_at"`);
    await queryRunner.query(`ALTER TABLE "member_attendance" DROP COLUMN "justified_by_id"`);
    await queryRunner.query(`ALTER TABLE "member_attendance" DROP COLUMN "justification_note"`);
    await queryRunner.query(`ALTER TABLE "member_attendance" DROP COLUMN "justification_reason"`);
  }
}
