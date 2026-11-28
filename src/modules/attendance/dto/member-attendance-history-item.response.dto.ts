import { ApiProperty } from "@nestjs/swagger";
import {
  MEMBER_ATTENDANCE_STATUS_DESCRIPTION,
  MemberAttendanceStatus,
} from "../enums/member-attendance-status.enum";
import { AttendanceLessonRefResponseDto } from "./attendance-lesson-ref.response.dto";
import { MemberAttendanceCorrectionResponseDto } from "./member-attendance-correction.response.dto";

/**
 * One signed attendance of a member: the lesson, present or absent, when it was signed and the
 * corrections of it.
 */
export class MemberAttendanceHistoryItemResponseDto {
  @ApiProperty({ type: () => AttendanceLessonRefResponseDto })
  lesson!: AttendanceLessonRefResponseDto;

  @ApiProperty({
    enum: MemberAttendanceStatus,
    enumName: "MemberAttendanceStatus",
    example: MemberAttendanceStatus.ABSENT,
    description: MEMBER_ATTENDANCE_STATUS_DESCRIPTION,
  })
  status!: MemberAttendanceStatus;

  @ApiProperty({
    type: String,
    format: "date-time",
    example: "2026-03-10T18:30:00.000Z",
    description: "When it was signed the last time (the first signature or a correction).",
  })
  confirmedAt!: Date;

  @ApiProperty({
    type: () => MemberAttendanceCorrectionResponseDto,
    isArray: true,
    description:
      "The corrections of the attendance, the oldest first. Empty when it was never corrected (the corrections made before this history existed were not kept). The reason of each one is null unless the caller can correct attendance.",
  })
  corrections!: MemberAttendanceCorrectionResponseDto[];
}
