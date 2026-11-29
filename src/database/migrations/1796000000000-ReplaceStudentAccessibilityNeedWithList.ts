import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * A student has more than one accessibility need (QA of 28/11): `student_profiles.accessibility_need`
 * (one category, `none` for no need) becomes `accessibility_needs`, a list of categories.
 *
 * - The list is an array of a NEW enum type, `student_profiles_accessibility_needs_enum`, without
 *   `none`: the empty list is "no need", so `none` would only allow the contradiction
 *   `{none,visual}`. Postgres does not drop a value of an enum, hence a new type.
 * - Backfill: each student keeps the category it had, as a list of one; `none` becomes the empty
 *   list. `NOT NULL DEFAULT '{}'`, as the old column was `NOT NULL DEFAULT 'none'`.
 * - No index: the list of students filters by category with `&&` over a few hundred rows, as it
 *   filtered the old column without one.
 * - `down()` goes back to one category: the FIRST of the list, in the order of the enum (the one
 *   the service stores), and `none` for an empty list. A student with more than one category loses
 *   the others; that is the only loss, and only in a revert. No IF EXISTS: a broken revert must fail
 *   loudly in CI.
 */
export class ReplaceStudentAccessibilityNeedWithList1796000000000 implements MigrationInterface {
  name = "ReplaceStudentAccessibilityNeedWithList1796000000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."student_profiles_accessibility_needs_enum" AS ENUM('visual', 'hearing', 'motor', 'cognitive', 'other')`,
    );
    await queryRunner.query(
      `ALTER TABLE "student_profiles" ADD "accessibility_needs" "public"."student_profiles_accessibility_needs_enum"[] NOT NULL DEFAULT '{}'`,
    );
    await queryRunner.query(
      `UPDATE "student_profiles"
          SET "accessibility_needs" = ARRAY["accessibility_need"::text]::"public"."student_profiles_accessibility_needs_enum"[]
        WHERE "accessibility_need" <> 'none'`,
    );
    await queryRunner.query(`ALTER TABLE "student_profiles" DROP COLUMN "accessibility_need"`);
    await queryRunner.query(`DROP TYPE "public"."student_profiles_accessibility_need_enum"`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."student_profiles_accessibility_need_enum" AS ENUM('none', 'visual', 'hearing', 'motor', 'cognitive', 'other')`,
    );
    await queryRunner.query(
      `ALTER TABLE "student_profiles" ADD "accessibility_need" "public"."student_profiles_accessibility_need_enum" NOT NULL DEFAULT 'none'`,
    );
    await queryRunner.query(
      `UPDATE "student_profiles"
          SET "accessibility_need" = "accessibility_needs"[1]::text::"public"."student_profiles_accessibility_need_enum"
        WHERE cardinality("accessibility_needs") > 0`,
    );
    await queryRunner.query(`ALTER TABLE "student_profiles" DROP COLUMN "accessibility_needs"`);
    await queryRunner.query(`DROP TYPE "public"."student_profiles_accessibility_needs_enum"`);
  }
}
