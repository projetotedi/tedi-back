import { ApiProperty } from "@nestjs/swagger";

/** The class of a lesson, as the agenda of the member shows it. */
export class AssignmentClassRefDto {
  @ApiProperty({ type: String, format: "uuid", example: "01999a3e-7c1b-7000-8000-0000000000c1" })
  id!: string;

  @ApiProperty({ type: String, example: "INFO-A" })
  code!: string;

  @ApiProperty({
    type: String,
    example: "Informática Básica, turma A",
    description: "The name of the class or, when it has none, its code: never null.",
  })
  name!: string;
}
