import "reflect-metadata";
import { Test } from "@nestjs/testing";
import { DataSource, EntityManager } from "typeorm";
import { ClassLessonsRegistry } from "@modules/classes/services/class-lessons.registry";
import { Lesson } from "../entities/lesson.entity";
import { LessonStatus } from "../enums/lesson-status.enum";
import { ClassLessonsReaderService } from "../services/class-lessons-reader.service";

const CLASS_ID = "01999a3e-7c1b-7000-8000-0000000000c1";

describe("ClassLessonsReaderService", () => {
  let reader: ClassLessonsReaderService;

  const builder = {
    where: jest.fn(),
    andWhere: jest.fn(),
    getCount: jest.fn(),
  };
  const repository = { createQueryBuilder: jest.fn() };
  const ownManager = { getRepository: jest.fn() };
  const dataSource = { manager: ownManager };
  const registry = { register: jest.fn() };

  beforeEach(async () => {
    jest.resetAllMocks();
    builder.where.mockReturnValue(builder);
    builder.andWhere.mockReturnValue(builder);
    builder.getCount.mockResolvedValue(2);
    repository.createQueryBuilder.mockReturnValue(builder);
    ownManager.getRepository.mockReturnValue(repository);

    const moduleRef = await Test.createTestingModule({
      providers: [
        ClassLessonsReaderService,
        { provide: DataSource, useValue: dataSource },
        { provide: ClassLessonsRegistry, useValue: registry },
      ],
    }).compile();

    reader = moduleRef.get(ClassLessonsReaderService);
  });

  it("registers itself in the ClassLessonsRegistry when the module starts", () => {
    reader.onModuleInit();

    expect(registry.register).toHaveBeenCalledWith(reader);
  });

  it("answers 0 without querying for a malformed classId", async () => {
    await expect(
      reader.countNonCancelledOutsidePeriod("not-a-uuid", "2026-03-10", "2026-06-20"),
    ).resolves.toBe(0);

    expect(ownManager.getRepository).not.toHaveBeenCalled();
  });

  it("counts non-cancelled lessons outside the period using the caller manager when given", async () => {
    const callerBuilder = {
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getCount: jest.fn().mockResolvedValue(3),
    };
    const callerRepo = { createQueryBuilder: jest.fn().mockReturnValue(callerBuilder) };
    const callerManager = { getRepository: jest.fn().mockReturnValue(callerRepo) };

    await expect(
      reader.countNonCancelledOutsidePeriod(
        CLASS_ID,
        "2026-03-10",
        "2026-06-20",
        callerManager as unknown as EntityManager,
      ),
    ).resolves.toBe(3);

    expect(callerManager.getRepository).toHaveBeenCalledWith(Lesson);
    expect(callerRepo.createQueryBuilder).toHaveBeenCalledWith("lesson");
    expect(callerBuilder.where).toHaveBeenCalledWith("lesson.classId = :classId", {
      classId: CLASS_ID,
    });
    expect(callerBuilder.andWhere).toHaveBeenCalledWith("lesson.status <> :cancelled", {
      cancelled: LessonStatus.CANCELLED,
    });
    expect(callerBuilder.andWhere).toHaveBeenCalledWith(
      "(lesson.date < :startDate OR lesson.date > :endDate)",
      { startDate: "2026-03-10", endDate: "2026-06-20" },
    );
    expect(ownManager.getRepository).not.toHaveBeenCalled();
  });

  it("falls back to dataSource.manager when no manager is passed", async () => {
    await expect(
      reader.countNonCancelledOutsidePeriod(CLASS_ID, "2026-03-10", "2026-06-20"),
    ).resolves.toBe(2);

    expect(ownManager.getRepository).toHaveBeenCalledWith(Lesson);
    expect(repository.createQueryBuilder).toHaveBeenCalledWith("lesson");
  });
});
