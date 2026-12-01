import { ApiProperty } from "@nestjs/swagger";
import { EnrollmentScheduleConflictResponseDto } from "./enrollment-schedule-conflict.response.dto";
import { EnrollmentSkippedResponseDto } from "./enrollment-skipped.response.dto";
import { EnrollmentWarningResponseDto } from "./enrollment-warning.response.dto";
import { EnrollmentResponseDto } from "./enrollment.response.dto";

/** The answer of `POST /classes/:id/enrollments`. The four lists are always there, maybe empty. */
export class EnrollStudentsResponseDto {
  @ApiProperty({
    type: () => EnrollmentResponseDto,
    isArray: true,
    description: "The enrollments made now, in the order of the body.",
  })
  enrolled!: EnrollmentResponseDto[];

  @ApiProperty({
    type: () => EnrollmentSkippedResponseDto,
    isArray: true,
    description: "The students left out because they already have an enrollment in the class.",
  })
  skipped!: EnrollmentSkippedResponseDto[];

  @ApiProperty({
    type: () => EnrollmentWarningResponseDto,
    isArray: true,
    description:
      "One item per enrolled student and prerequisite she did not complete, in the order of the body and then of the name of the course.",
  })
  warnings!: EnrollmentWarningResponseDto[];

  @ApiProperty({
    type: () => EnrollmentScheduleConflictResponseDto,
    isArray: true,
    description:
      "A warning, not a refusal (RN-19): one item per enrolled student and other active class of hers (active enrollment; class not archived, planned or in_progress) with a non-cancelled lesson on the same day and at an overlapping time as a lesson of this class, from today on in America/Sao_Paulo. Lessons that only touch (one ends when the other starts) do not conflict. In the order of the body, then of the edition (most recent first), the code of the class ignoring case and its id.",
  })
  scheduleConflicts!: EnrollmentScheduleConflictResponseDto[];
}
