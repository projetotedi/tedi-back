import "reflect-metadata";
import { Test } from "@nestjs/testing";
import { DataSource, EntityManager } from "typeorm";
import { ClassLessonsRegistry } from "@modules/classes/services/class-lessons.registry";
import { Lesson } from "../entities/lesson.entity";
import { LessonStatus } from "../enums/lesson-status.enum";
import { ClassLessonsReaderService } from "../services/class-lessons-reader.service";

const CLASS_ID = "01999a3e-7c1b-7000-8000-0000000000c1";
const OTHER_CLASS_ID = "01999a3e-7c1b-7000-8000-0000000000c2";

describe("ClassLessonsReaderService", () => {
  let reader: ClassLessonsReaderService;

  const builder = {
    select: jest.fn(),
    where: jest.fn(),
    andWhere: jest.fn(),
    getCount: jest.fn(),
    getMany: jest.fn(),
  };
  const repository = { createQueryBuilder: jest.fn() };
  const ownManager = { getRepository: jest.fn() };
  const dataSource = { manager: ownManager };
  const registry = { register: jest.fn() };

  beforeEach(async () => {
    jest.resetAllMocks();
    builder.select.mockReturnValue(builder);
    builder.where.mockReturnValue(builder);
    builder.andWhere.mockReturnValue(builder);
    builder.getCount.mockResolvedValue(2);
    builder.getMany.mockResolvedValue([]);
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

  describe("findNonCancelledLessonSlots()", () => {
    it("answers [] without querying when no class id is a uuid", async () => {
      await expect(
        reader.findNonCancelledLessonSlots(["not-a-uuid", ""], "2026-04-15"),
      ).resolves.toEqual([]);
      await expect(reader.findNonCancelledLessonSlots([], "2026-04-15")).resolves.toEqual([]);

      expect(ownManager.getRepository).not.toHaveBeenCalled();
    });

    it("reads the non-cancelled lessons of the classes from fromDate with the caller manager, ids deduplicated, and answers the slots", async () => {
      const lessons = [
        Object.assign(new Lesson(), {
          id: "01999a3e-7c1b-7000-8000-0000000001a1",
          classId: CLASS_ID,
          date: "2026-04-22",
          startTime: "15:00",
          endTime: "16:00",
        }),
        Object.assign(new Lesson(), {
          id: "01999a3e-7c1b-7000-8000-0000000001a2",
          classId: OTHER_CLASS_ID,
          date: "2026-04-15",
          startTime: "14:00",
          endTime: "15:30",
        }),
      ];
      const callerBuilder = {
        select: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue(lessons),
      };
      const callerRepo = { createQueryBuilder: jest.fn().mockReturnValue(callerBuilder) };
      const callerManager = { getRepository: jest.fn().mockReturnValue(callerRepo) };

      await expect(
        reader.findNonCancelledLessonSlots(
          [CLASS_ID, OTHER_CLASS_ID, CLASS_ID, "not-a-uuid"],
          "2026-04-15",
          callerManager as unknown as EntityManager,
        ),
      ).resolves.toEqual([
        { classId: CLASS_ID, date: "2026-04-22", startTime: "15:00", endTime: "16:00" },
        { classId: OTHER_CLASS_ID, date: "2026-04-15", startTime: "14:00", endTime: "15:30" },
      ]);

      expect(callerManager.getRepository).toHaveBeenCalledWith(Lesson);
      expect(callerRepo.createQueryBuilder).toHaveBeenCalledWith("lesson");
      // The primary key is in the select: getMany tells the rows apart by it.
      expect(callerBuilder.select).toHaveBeenCalledWith([
        "lesson.id",
        "lesson.classId",
        "lesson.date",
        "lesson.startTime",
        "lesson.endTime",
      ]);
      expect(callerBuilder.where).toHaveBeenCalledWith("lesson.classId IN (:...ids)", {
        ids: [CLASS_ID, OTHER_CLASS_ID],
      });
      expect(callerBuilder.andWhere).toHaveBeenCalledWith("lesson.status <> :cancelled", {
        cancelled: LessonStatus.CANCELLED,
      });
      expect(callerBuilder.andWhere).toHaveBeenCalledWith("lesson.date >= :fromDate", {
        fromDate: "2026-04-15",
      });
      expect(ownManager.getRepository).not.toHaveBeenCalled();
    });

    it("falls back to dataSource.manager for the lesson slots", async () => {
      await expect(reader.findNonCancelledLessonSlots([CLASS_ID], "2026-04-15")).resolves.toEqual(
        [],
      );

      expect(ownManager.getRepository).toHaveBeenCalledWith(Lesson);
      expect(repository.createQueryBuilder).toHaveBeenCalledWith("lesson");
      expect(builder.where).toHaveBeenCalledWith("lesson.classId IN (:...ids)", {
        ids: [CLASS_ID],
      });
    });
  });
});
