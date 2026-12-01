import { ApiProperty } from "@nestjs/swagger";
import { LessonPlanClassStatus } from "../enums/lesson-plan-class-status.enum";

/**
 * A class (turma) that already used the lesson plan, on the detail of the plan (GUS-175, F12.5):
 * who the class is, its course and edition, how far it is and whether it is archived.
 *
 * `courseId` and `courseName` are the course OF THE CLASS, which is not always one that still has
 * the plan in its sequence: a lesson keeps the plan it came from even after the plan leaves the
 * sequence of the course (RN-18), so `usedIn` and the list of these classes can differ on purpose.
 */
export class LessonPlanClassItemResponseDto {
  @ApiProperty({ type: String, format: "uuid", example: "01999a3e-7c1b-7000-8000-0000000000c1" })
  classId!: string;

  @ApiProperty({
    type: String,
    example: "INFO-A",
    description: "Code of the class, unique inside its edition.",
  })
  classCode!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    example: null,
    description: "Optional label of the class. Null when it has none.",
  })
  className!: string | null;

  @ApiProperty({
    type: String,
    format: "uuid",
    example: "01999a3e-7c1b-7000-8000-000000000002",
    description:
      "Course of the class. It may no longer have this lesson plan in its sequence (RN-18).",
  })
  courseId!: string;

  @ApiProperty({ type: String, example: "Informática Básica" })
  courseName!: string;

  @ApiProperty({ type: String, format: "uuid", example: "01999a3e-7c1b-7000-8000-0000000000e1" })
  editionId!: string;

  @ApiProperty({ type: String, example: "2026.1", description: "Name of the edition, YYYY.N." })
  editionName!: string;

  @ApiProperty({
    enum: LessonPlanClassStatus,
    enumName: "LessonPlanClassStatus",
    example: LessonPlanClassStatus.IN_PROGRESS,
    description:
      "Progress of the class (RF-034). Independent of classArchivedAt: an archived class keeps the status it had.",
  })
  classStatus!: LessonPlanClassStatus;

  @ApiProperty({
    type: String,
    format: "date-time",
    nullable: true,
    example: null,
    description:
      "Null while the class is not archived (RN-27). An archived class is still listed: this is the history of the plan.",
  })
  classArchivedAt!: Date | null;
}
