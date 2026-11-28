import { ApiProperty } from "@nestjs/swagger";
import { PersonRefDto } from "@modules/people/dto/person-ref.response.dto";
import { LessonPlanUsageStatus } from "../enums/lesson-plan-usage-status.enum";
import { LessonPlanClassItemResponseDto } from "./lesson-plan-class-item.response.dto";
import { LessonPlanUsedInItemResponseDto } from "./lesson-plan-used-in-item.response.dto";
import { LessonPlanResponseDto } from "./lesson-plan.response.dto";

/**
 * Detail page of a lesson plan (RF-017): everything LessonPlanResponseDto has, plus who created
 * it, in which courses it is used and, since GUS-175, in which classes it already was (a class has
 * a lesson generated from the plan). Only GET /lesson-plans/:id answers it; the writes keep
 * answering LessonPlanResponseDto.
 */
export class LessonPlanDetailDto extends LessonPlanResponseDto {
  @ApiProperty({
    enum: LessonPlanUsageStatus,
    enumName: "LessonPlanUsageStatus",
    example: LessonPlanUsageStatus.IN_USE,
    description:
      "Derived from the courses only: in_use when usedIn is not empty, unused otherwise. It does not look at usedInClasses (a plan taken out of every course, with lessons already generated, is unused) and is independent of archivedAt: an archived plan can be in_use.",
  })
  status!: LessonPlanUsageStatus;

  @ApiProperty({
    type: () => PersonRefDto,
    nullable: true,
    description: "Who created the lesson plan. Null when that person was deleted.",
  })
  createdBy!: PersonRefDto | null;

  @ApiProperty({
    type: [LessonPlanUsedInItemResponseDto],
    description:
      "Courses that have this lesson plan in their sequence, ordered by course name, archived courses included. Empty when the plan is unused.",
  })
  usedIn!: LessonPlanUsedInItemResponseDto[];

  @ApiProperty({
    type: [LessonPlanClassItemResponseDto],
    description:
      "Classes that already used this lesson plan: those with at least one lesson generated from it that is not cancelled. Ordered by edition, newest first, then by class code. Archived classes are included and deleted ones are not. Empty when no class used the plan.",
  })
  usedInClasses!: LessonPlanClassItemResponseDto[];
}
