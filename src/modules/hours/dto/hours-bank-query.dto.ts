import { ApiPropertyOptional } from "@nestjs/swagger";
import { IsEnum, IsOptional } from "class-validator";
import { HourEntryCategory } from "../enums/hour-entry-category.enum";
import { HoursPageQueryDto } from "./hours-page-query.dto";

/**
 * A period, a page and a category: the query of the readings of the bank of hours of the team
 * (GUS-177).
 */
export class HoursBankQueryDto extends HoursPageQueryDto {
  @ApiPropertyOptional({
    enum: HourEntryCategory,
    enumName: "HourEntryCategory",
    description:
      "Only the entries of this category, in the totals and in the lists of the answer. One value, lesson included. Omit for every category.",
  })
  @IsOptional()
  @IsEnum(HourEntryCategory)
  category?: HourEntryCategory;
}
