import { Check, Column, Entity, ForeignKey, Index } from "typeorm";
import { BaseEntity } from "@shared/entities/base.entity";
import { MemberAttendanceStatus } from "../enums/member-attendance-status.enum";
import { MemberAttendance } from "./member-attendance.entity";

/**
 * One correction of the attendance of a member (GUS-180): from which status to which, why
 * (optionally), and who did it. `createdAt` is the instant of the correction. The corrections made
 * before this table existed were kept nowhere else, so they have no row.
 *
 * Append-only: the trigger `trg_member_attendance_corrections_append_only` of the migration refuses
 * UPDATE and DELETE (23001), the pattern of `attendance_corrections` and `hour_entry_events`. A
 * correction always changes the status (`ck_member_attendance_corrections_status_changed`) and its
 * reason is either null or not blank (`ck_member_attendance_corrections_reason`). The reason is free
 * text that may carry health data: it never goes to an event (RNF-13), and the lists show it only to
 * whoever can correct attendance.
 *
 * The foreign keys are declared on the class and without relations, the pattern of
 * AttendanceCorrection: the attendance by its entity (this module), the person by table name.
 */
@Entity({ name: "member_attendance_corrections" })
@Index("idx_member_attendance_corrections_member_attendance_id", ["memberAttendanceId"])
@Check("ck_member_attendance_corrections_status_changed", `"from_status" <> "to_status"`)
@Check("ck_member_attendance_corrections_reason", `"reason" IS NULL OR length(btrim("reason")) > 0`)
@ForeignKey(() => MemberAttendance, ["member_attendance_id"], ["id"], {
  name: "fk_member_attendance_corrections_member_attendance_id",
})
@ForeignKey("people", ["corrected_by_id"], ["id"], {
  name: "fk_member_attendance_corrections_corrected_by_id",
})
export class MemberAttendanceCorrection extends BaseEntity {
  @Column({ name: "member_attendance_id", type: "uuid" })
  memberAttendanceId: string;

  @Column({
    name: "from_status",
    type: "enum",
    enum: MemberAttendanceStatus,
    enumName: "member_attendance_status_enum",
  })
  fromStatus: MemberAttendanceStatus;

  @Column({
    name: "to_status",
    type: "enum",
    enum: MemberAttendanceStatus,
    enumName: "member_attendance_status_enum",
  })
  toStatus: MemberAttendanceStatus;

  /** Why it was corrected; null when none was given. Never in an event (RNF-13). */
  @Column({ name: "reason", type: "varchar", length: 500, nullable: true, default: null })
  reason: string | null;

  @Column({ name: "corrected_by_id", type: "uuid" })
  correctedById: string;
}
