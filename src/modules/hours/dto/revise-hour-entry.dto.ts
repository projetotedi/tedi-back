import { ApiProperty } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import { IsInt, IsNotEmpty, IsString, Max, MaxLength, Min } from "class-validator";
import { trim } from "@shared/dto/transforms";
import { HOUR_ENTRY_MAX_MINUTES, HOUR_ENTRY_REVIEW_NOTE_MAX_LENGTH } from "./hour-entry-limits";

/**
 * The body of `PATCH /hour-entries/:id/revise` (GUS-208): the new validated minutes of an entry
 * coordination already reviewed, and why. It is not the `AdjustHourEntryDto`: the minutes are
 * compared with the validated ones, not with the declared ones, and the entry may go back to
 * approved. Nothing else of the entry is here, so nothing else changes: the whitelist of the
 * ValidationPipe drops any other property of the body.
 */
export class ReviseHourEntryDto {
  @ApiProperty({
    type: "integer",
    minimum: 1,
    maximum: HOUR_ENTRY_MAX_MINUTES,
    example: 120,
    description:
      "The new validated minutes, a whole number from 1 to 1440, different from the current validated minutes (else 400 VALIDATED_MINUTES_UNCHANGED). Equal to the declared minutes, the entry goes back to approved; any other value leaves it adjusted. More than declared is allowed; 0 is not (rejecting a reviewed entry is another flow).",
  })
  @Max(HOUR_ENTRY_MAX_MINUTES)
  @Min(1)
  @IsInt()
  validatedMinutes!: number;

  @ApiProperty({
    type: String,
    minLength: 1,
    maxLength: HOUR_ENTRY_REVIEW_NOTE_MAX_LENGTH,
    example: "A ata mostra que a reunião durou duas horas, não quatro.",
    description:
      "Why the validated minutes changed. Required, trimmed; blank is refused. It always goes to the history of the entry; it is also the reviewNote the member sees in her statement, unless the entry goes back to approved, which keeps no reviewNote.",
  })
  @Transform(trim)
  @MaxLength(HOUR_ENTRY_REVIEW_NOTE_MAX_LENGTH)
  @IsString()
  @IsNotEmpty()
  justification!: string;
}
