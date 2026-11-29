import { applyDecorators } from "@nestjs/common";
import { ArrayMaxSize, ArrayUnique, IsArray, IsEnum, ValidateIf } from "class-validator";
import { AccessibilityNeed } from "../enums/accessibility-need.enum";

/**
 * The validators of `accessibilityNeeds`, the same on create and on update: a list of known
 * categories, each once (a repeated one answers 400 VALIDATION_FAILED), at most one of each. Never
 * null: the empty list already means "no need". Only undefined (omitted) skips the check, which
 * @IsOptional would not do (it lets null through too).
 */
export function IsAccessibilityNeeds(): PropertyDecorator {
  return applyDecorators(
    ValidateIf((_, value) => value !== undefined),
    IsArray(),
    ArrayMaxSize(Object.values(AccessibilityNeed).length),
    ArrayUnique(),
    IsEnum(AccessibilityNeed, { each: true }),
  );
}
