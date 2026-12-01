import { ApiProperty } from "@nestjs/swagger";
import { AssignmentLessonRefDto } from "./assignment-lesson-ref.response.dto";

/**
 * The lesson as "Minhas aulas", the lessons with an open place and the pending applications show it
 * (GUS-160): the reference of the list of a member, with its class, plus the position in the
 * sequence ("Aula 3") and the place.
 */
export class AssignmentLessonResponseDto extends AssignmentLessonRefDto {
  @ApiProperty({
    type: "integer",
    nullable: true,
    example: 3,
    description:
      'The position of the plan of the lesson in the sequence of the course (the 3 of "Aula 3"). Null for a lesson on its own.',
  })
  sequenceOrder!: number | null;

  @ApiProperty({ type: String, nullable: true, example: "Laboratório 2" })
  location!: string | null;
}
