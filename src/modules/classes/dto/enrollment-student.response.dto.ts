import { ApiProperty } from "@nestjs/swagger";
import {
  ACCESSIBILITY_NEED_ENUM_SCHEMA,
  AccessibilityNeed,
} from "@modules/people/services/students.service";

/**
 * The student of an enrollment in the list of the class. `phone` and `accessibilityNeeds` are
 * personal data (RNF-13): they come only to whoever can see students (students.view), and null to
 * everybody else, whatever the student has.
 */
export class EnrollmentStudentResponseDto {
  @ApiProperty({
    type: String,
    format: "uuid",
    example: "01999a3e-7c1b-7000-8000-000000000001",
    description: "Person id of the student.",
  })
  id!: string;

  @ApiProperty({ type: String, example: "Maria Silva Santos" })
  name!: string;

  @ApiProperty({
    type: "integer",
    example: 68,
    description: "Whole years today in America/Sao_Paulo.",
  })
  age!: number;

  @ApiProperty({
    type: String,
    nullable: true,
    example: "43999990000",
    description:
      "Digits only. Null when the student has none or when the caller cannot see students (students.view).",
  })
  phone!: string | null;

  @ApiProperty({
    enum: AccessibilityNeed,
    enumName: "AccessibilityNeed",
    enumSchema: ACCESSIBILITY_NEED_ENUM_SCHEMA,
    isArray: true,
    nullable: true,
    example: [AccessibilityNeed.HEARING],
    description:
      "Categories, in the order of the enum; empty means no need. null when the caller cannot see students (students.view).",
  })
  accessibilityNeeds!: AccessibilityNeed[] | null;
}
