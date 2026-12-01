import { Check, Column, Entity, ForeignKey, Index } from "typeorm";
import { BaseEntity } from "@shared/entities/base.entity";
import { HourEntryCategory } from "../enums/hour-entry-category.enum";
import { HourEntryOrigin } from "../enums/hour-entry-origin.enum";
import { HourEntryStatus } from "../enums/hour-entry-status.enum";

/**
 * An hour entry (lançamento de horas): minutes of work of a person, on a day, in a category,
 * waiting for or after the review by coordination (E7). The bank of hours of a person is made of
 * the validated minutes of her approved and adjusted entries.
 *
 * What the person declared (day, activity, category, notes and declared minutes) is never edited
 * once the entry is sent: to fix it, the person removes the entry (only while it is `pending`) and
 * logs it again. What coordination accepted can be corrected, though: it revises the validated
 * minutes of an entry already reviewed, with a justification (GUS-208). Removing is a soft delete
 * (`deleted_at`): the row stays, so the history that points to it stays whole, and every read of
 * TypeORM leaves it out unless it asks `withDeleted`. Each change is a row of `hour_entry_events`,
 * which is append-only.
 *
 * `declaredMinutes` is what the person says she worked, in whole minutes; `validatedMinutes` is
 * what coordination accepted, null until the review, and changed only by a revision afterwards
 * (`reviewedById` and `reviewedAt` then say who revised it last, and when). `createdById` is who
 * logged it: the person herself (`manual`), someone on her behalf (`on_behalf`) or whoever
 * confirmed the attendance (`attendance`). `classId` and `lessonId` are only filled by the
 * attendance (GUS-168).
 *
 * The checks are the safety net of what the service already answers, since the service is not the
 * only way in:
 * - `ck_hour_entries_declared_minutes`: from 1 minute to one day;
 * - `ck_hour_entries_validated_minutes`: null, or from 0 to one day;
 * - `ck_hour_entries_pending_not_validated`: a pending entry has no validated minutes;
 * - `ck_hour_entries_origin_author`: a manual entry is logged by its person, an on_behalf one by
 *   someone else; the attendance takes either;
 * - `ck_hour_entries_review_columns`: pending if and only if there are no validated minutes, no
 *   reviewer and no instant of review (GUS-164);
 * - `ck_hour_entries_review_minutes`: approved keeps the declared minutes, adjusted changes them and
 *   rejected is 0 (GUS-164);
 * - `ck_hour_entries_review_note`: a review note if and only if adjusted or rejected (GUS-164);
 * - `ck_hour_entries_attendance_lesson`: an attendance entry is lesson hours, with its lesson and
 *   its class (GUS-168). Without it the unique index below would have a hole: NULLs are distinct.
 *
 * `uq_hour_entries_lesson_id_person_id_attendance` keeps at most one ACTIVE attendance entry per
 * person per lesson (GUS-168): a reversed one is soft-deleted and leaves the index, so a presence
 * corrected to absent and back to present gets a new entry.
 *
 * The foreign keys are declared on the class, by table name and without relations, the same
 * pattern as Lesson: `people`, `classes` and `lessons` belong to other modules, whose entities this
 * one does not import. A string only resolves when the DataSource loads those entities too, so an
 * e2e of this module loads the entities of every module.
 *
 * The index on `(person_id, date)` serves the statement and the summary of a person.
 */
@Entity({ name: "hour_entries" })
@Index("idx_hour_entries_person_id_date", ["personId", "date"])
@Index("uq_hour_entries_lesson_id_person_id_attendance", ["lessonId", "personId"], {
  unique: true,
  where: `"origin" = 'attendance' AND "deleted_at" IS NULL`,
})
@Check("ck_hour_entries_declared_minutes", '"declared_minutes" > 0 AND "declared_minutes" <= 1440')
@Check(
  "ck_hour_entries_validated_minutes",
  '"validated_minutes" IS NULL OR ("validated_minutes" >= 0 AND "validated_minutes" <= 1440)',
)
@Check(
  "ck_hour_entries_pending_not_validated",
  `"status" <> 'pending' OR "validated_minutes" IS NULL`,
)
@Check(
  "ck_hour_entries_origin_author",
  `"origin" = 'attendance' OR (("origin" = 'manual') = ("created_by_id" = "person_id"))`,
)
@Check(
  "ck_hour_entries_review_columns",
  `("status" = 'pending') = ("validated_minutes" IS NULL) AND ("status" = 'pending') = ("reviewed_by_id" IS NULL) AND ("status" = 'pending') = ("reviewed_at" IS NULL)`,
)
@Check(
  "ck_hour_entries_review_minutes",
  `("status" <> 'approved' OR "validated_minutes" = "declared_minutes") AND ("status" <> 'adjusted' OR "validated_minutes" <> "declared_minutes") AND ("status" <> 'rejected' OR "validated_minutes" = 0)`,
)
@Check(
  "ck_hour_entries_review_note",
  `("status" IN ('adjusted', 'rejected')) = ("review_note" IS NOT NULL)`,
)
@Check(
  "ck_hour_entries_attendance_lesson",
  `"origin" <> 'attendance' OR ("category" = 'lesson' AND "lesson_id" IS NOT NULL AND "class_id" IS NOT NULL)`,
)
@ForeignKey("people", ["person_id"], ["id"], { name: "fk_hour_entries_person_id" })
@ForeignKey("people", ["created_by_id"], ["id"], { name: "fk_hour_entries_created_by_id" })
@ForeignKey("people", ["reviewed_by_id"], ["id"], { name: "fk_hour_entries_reviewed_by_id" })
@ForeignKey("classes", ["class_id"], ["id"], { name: "fk_hour_entries_class_id" })
@ForeignKey("lessons", ["lesson_id"], ["id"], { name: "fk_hour_entries_lesson_id" })
export class HourEntry extends BaseEntity {
  /** Whose hours these are. */
  @Column({ name: "person_id", type: "uuid" })
  personId: string;

  /** What was done. Free text (RNF-13): it never goes to an audit event. */
  @Column({ name: "activity", type: "varchar", length: 200 })
  activity: string;

  @Column({
    name: "category",
    type: "enum",
    enum: HourEntryCategory,
    enumName: "hour_entries_category_enum",
  })
  category: HourEntryCategory;

  /** Day of the work, "YYYY-MM-DD", never after today in APP_TIME_ZONE. */
  @Column({ name: "date", type: "date" })
  date: string;

  /** Minutes the person declares, from 1 to 1440. */
  @Column({ name: "declared_minutes", type: "integer" })
  declaredMinutes: number;

  /** Minutes accepted by coordination; null until the review (GUS-164). */
  @Column({ name: "validated_minutes", type: "integer", nullable: true, default: null })
  validatedMinutes: number | null;

  /** Free text of the person (RNF-13). */
  @Column({ name: "notes", type: "text", nullable: true, default: null })
  notes: string | null;

  @Column({
    name: "status",
    type: "enum",
    enum: HourEntryStatus,
    enumName: "hour_entries_status_enum",
    default: HourEntryStatus.PENDING,
  })
  status: HourEntryStatus;

  @Column({
    name: "origin",
    type: "enum",
    enum: HourEntryOrigin,
    enumName: "hour_entries_origin_enum",
  })
  origin: HourEntryOrigin;

  /** Who logged it: the person herself, someone on her behalf, or whoever confirmed the attendance. */
  @Column({ name: "created_by_id", type: "uuid" })
  createdById: string;

  /** The class of the lesson whose attendance created the entry (GUS-168). */
  @Column({ name: "class_id", type: "uuid", nullable: true, default: null })
  classId: string | null;

  /** The lesson whose attendance created the entry (GUS-168). */
  @Column({ name: "lesson_id", type: "uuid", nullable: true, default: null })
  lessonId: string | null;

  /** Justification of an adjustment or reason of a rejection (GUS-164). Free text (RNF-13). */
  @Column({ name: "review_note", type: "text", nullable: true, default: null })
  reviewNote: string | null;

  @Column({ name: "reviewed_by_id", type: "uuid", nullable: true, default: null })
  reviewedById: string | null;

  @Column({ name: "reviewed_at", type: "timestamptz", nullable: true, default: null })
  reviewedAt: Date | null;
}
