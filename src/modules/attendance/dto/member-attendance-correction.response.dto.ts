import { ApiProperty } from "@nestjs/swagger";
import { PersonRefDto } from "@modules/people/dto/person-ref.response.dto";
import {
  MEMBER_ATTENDANCE_STATUS_DESCRIPTION,
  MemberAttendanceStatus,
} from "../enums/member-attendance-status.enum";

/**
 * One correction of the attendance of a member: from which status to which, why, who and when.
 * The corrections of the students are another DTO, because their status is another enum.
 */
export class MemberAttendanceCorrectionResponseDto {
  @ApiProperty({ type: String, format: "uuid", example: "01999a3e-7c1b-7000-8000-000000000c11" })
  id!: string;

  @ApiProperty({
    enum: MemberAttendanceStatus,
    enumName: "MemberAttendanceStatus",
    example: MemberAttendanceStatus.PRESENT,
    description: MEMBER_ATTENDANCE_STATUS_DESCRIPTION,
  })
  fromStatus!: MemberAttendanceStatus;

  @ApiProperty({
    enum: MemberAttendanceStatus,
    enumName: "MemberAttendanceStatus",
    example: MemberAttendanceStatus.ABSENT,
    description: MEMBER_ATTENDANCE_STATUS_DESCRIPTION,
  })
  toStatus!: MemberAttendanceStatus;

  @ApiProperty({
    type: String,
    nullable: true,
    example: "Marcado por engano: o monitor não veio.",
    description:
      "Why it was corrected. Null when no reason was given, or when the caller cannot correct attendance (it may carry health data).",
  })
  reason!: string | null;

  @ApiProperty({
    type: () => PersonRefDto,
    nullable: true,
    description: "Who corrected it. Null when the person was removed.",
  })
  correctedBy!: PersonRefDto | null;

  @ApiProperty({
    type: String,
    format: "date-time",
    example: "2026-03-10T19:05:00.000Z",
    description: "When it was corrected.",
  })
  correctedAt!: Date;
}
