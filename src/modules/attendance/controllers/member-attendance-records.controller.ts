import { Body, Controller, Param, ParseUUIDPipe, Patch } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";
import { AuthUser } from "@shared/decorators/auth-user.type";
import { CurrentUser } from "@shared/decorators/current-user.decorator";
import { ApiErrorDto } from "@shared/dto/api-error.dto";
import { Permission } from "@shared/permissions/permission.enum";
import { RequirePermission } from "@shared/permissions/require-permission.decorator";
import { ApiStandardErrors } from "@shared/swagger/api-standard-errors.decorator";
import { JustifyAbsenceDto } from "../dto/justify-absence.dto";
import { MemberAttendanceResponseDto } from "../dto/member-attendance.response.dto";
import { memberAttendanceNotFound } from "../services/attendance-errors";
import { MemberAbsenceJustificationService } from "../services/member-absence-justification.service";

/** A malformed id is an attendance that does not exist, so it answers the same 404 as an unknown one. */
const MEMBER_ATTENDANCE_ID = new ParseUUIDPipe({
  exceptionFactory: () => memberAttendanceNotFound(),
});

const MEMBER_ATTENDANCE_ID_PARAM = {
  name: "id",
  format: "uuid",
  description:
    "Id of the attendance of the member: attendanceId of the list of the lesson or of the history of the member.",
};

/**
 * One signed attendance of a member (GUS-200): justify the absence. The list of a lesson is
 * `/lessons/:id/attendance/members` and the history of a member `/members/:id/attendance`, other
 * controllers of this module, because the resource of the URL is another one.
 *
 * Justifying needs attendance.correct, which only directors, coordination and the superadmin have,
 * with the scope all: the guard decides (a member gets 403 FORBIDDEN). The justification may carry
 * health data, and who reads it in the lists is who can correct attendance, so who writes it is the
 * same. Nobody justifies her own absence: the service answers 403 SELF_ATTENDANCE_NOT_ALLOWED.
 */
@ApiTags("attendance")
@Controller("member-attendance")
@ApiStandardErrors()
export class MemberAttendanceRecordsController {
  constructor(private readonly justificationService: MemberAbsenceJustificationService) {}

  @Patch(":id/justify")
  @RequirePermission(Permission.ATTENDANCE_CORRECT)
  @ApiParam(MEMBER_ATTENDANCE_ID_PARAM)
  @ApiOkResponse({
    type: MemberAttendanceResponseDto,
    isArray: true,
    description:
      "The attendance of the lesson of the absence after the commit, the same list as GET /lessons/:id/attendance/members, with the justification. The same reason and note again change nothing. The absence stays an absence and generates no hours.",
  })
  @ApiBadRequestResponse({ type: ApiErrorDto, description: "VALIDATION_FAILED" })
  @ApiForbiddenResponse({
    type: ApiErrorDto,
    description: "FORBIDDEN | SELF_ATTENDANCE_NOT_ALLOWED",
  })
  @ApiNotFoundResponse({ type: ApiErrorDto, description: "MEMBER_ATTENDANCE_NOT_FOUND" })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description: "LESSON_CANCELLED | MEMBER_ATTENDANCE_NOT_ABSENT",
  })
  justifyMemberAbsence(
    @Param("id", MEMBER_ATTENDANCE_ID) id: string,
    @Body() dto: JustifyAbsenceDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<MemberAttendanceResponseDto[]> {
    return this.justificationService.justify(id, dto, actor);
  }
}
