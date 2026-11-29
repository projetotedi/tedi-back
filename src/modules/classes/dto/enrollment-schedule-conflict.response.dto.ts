import { ApiProperty } from "@nestjs/swagger";
import { EnrollmentClassRefResponseDto } from "./enrollment-class-ref.response.dto";

/**
 * Another active class of an enrolled student with a lesson on the same day and at an overlapping
 * time as a lesson of the class of the enrollment (RN-19). A warning, not a refusal: the student is
 * in `enrolled` all the same.
 */
export class EnrollmentScheduleConflictResponseDto {
  @ApiProperty({ type: String, format: "uuid", example: "01999a3e-7c1b-7000-8000-000000000001" })
  studentId!: string;

  @ApiProperty({ type: () => EnrollmentClassRefResponseDto })
  class!: EnrollmentClassRefResponseDto;

  @ApiProperty({
    type: String,
    format: "date",
    example: "2026-04-22",
    description:
      "The first day, from today on in America/Sao_Paulo, on which a lesson of that class overlaps a lesson of the class of the enrollment, YYYY-MM-DD.",
  })
  firstConflictDate!: string;
}
