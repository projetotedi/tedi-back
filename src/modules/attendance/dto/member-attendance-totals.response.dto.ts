import { ApiProperty } from "@nestjs/swagger";

/**
 * How many presences and absences a member has, cancelled lessons left out, how many of the absences
 * are justified, and how many of her confirmed assignments overlap in time (GUS-200). All always
 * come, 0 included.
 */
export class MemberAttendanceTotalsResponseDto {
  @ApiProperty({ type: "integer", example: 12 })
  present!: number;

  @ApiProperty({ type: "integer", example: 1 })
  absent!: number;

  @ApiProperty({
    type: "integer",
    example: 1,
    description:
      "How many of the absences are justified (GUS-200). They are counted in absent too, and generate no hours.",
  })
  justifiedAbsences!: number;

  @ApiProperty({
    type: "integer",
    example: 0,
    description:
      "How many pairs of the confirmed assignments of the member overlap in time, in lessons from today on (America/Sao_Paulo) that are not cancelled: the same day and the half-open intervals [start, end). An alert only (RF-052): nothing is blocked and no assignment is refused. Not limited to the items of this history.",
  })
  scheduleConflicts!: number;
}
