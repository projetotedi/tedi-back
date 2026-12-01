import "reflect-metadata";
import { SelectQueryBuilder } from "typeorm";
import { HourEntry } from "../entities/hour-entry.entity";
import { HourEntryCategory } from "../enums/hour-entry-category.enum";
import {
  applyCategory,
  applyPopulation,
  EVERYONE,
  isNobody,
  peoplePopulation,
} from "../services/hour-entry-queries";

const ANA = "01999a3e-0000-7000-8000-0000000000a1";

describe("hour entry queries", () => {
  const builder = { andWhere: jest.fn() };
  const query = builder as unknown as SelectQueryBuilder<HourEntry>;

  beforeEach(() => {
    jest.resetAllMocks();
  });

  it("tells nobody apart from everyone and from a list of people", () => {
    expect(isNobody(peoplePopulation([]))).toBe(true);
    expect(isNobody(peoplePopulation([ANA]))).toBe(false);
    expect(isNobody(EVERYONE)).toBe(false);
  });

  it("restricts to the people of the population, and adds nothing for everyone", () => {
    applyPopulation(query, EVERYONE);
    expect(builder.andWhere).not.toHaveBeenCalled();

    applyPopulation(query, peoplePopulation([ANA]));
    expect(builder.andWhere).toHaveBeenCalledWith("entry.person_id IN (:...personIds)", {
      personIds: [ANA],
    });
  });

  it("restricts to the category, and adds nothing without one", () => {
    applyCategory(query, undefined);
    expect(builder.andWhere).not.toHaveBeenCalled();

    applyCategory(query, HourEntryCategory.LESSON);
    expect(builder.andWhere.mock.calls).toEqual([
      ["entry.category = :category", { category: "lesson" }],
    ]);
  });

  it("throws for nobody instead of writing IN (), which is not SQL", () => {
    expect(() => applyPopulation(query, peoplePopulation([]))).toThrow(
      "An hours query cannot be restricted to nobody: answer empty before querying.",
    );
    expect(builder.andWhere).not.toHaveBeenCalled();
  });
});
