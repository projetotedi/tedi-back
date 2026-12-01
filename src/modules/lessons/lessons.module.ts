import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { CatalogModule } from "@modules/catalog/catalog.module";
import { ClassesModule } from "@modules/classes/classes.module";
import { Clock } from "@shared/dates/clock";
import { ClassLessonsController } from "./controllers/class-lessons.controller";
import { LessonsController } from "./controllers/lessons.controller";
import { Lesson } from "./entities/lesson.entity";
import { ClassLessonsReaderService } from "./services/class-lessons-reader.service";
import { LessonCancellationRegistry } from "./services/lesson-cancellation.registry";
import { LessonCoverageRegistry } from "./services/lesson-coverage.registry";
import { LessonCreationService } from "./services/lesson-creation.service";
import { LessonGenerationService } from "./services/lesson-generation.service";
import { LessonListingService } from "./services/lesson-listing.service";
import { LessonPlanClassesReaderService } from "./services/lesson-plan-classes-reader.service";
import { LessonRollCallRegistry } from "./services/lesson-roll-call.registry";
import { LessonsService } from "./services/lessons.service";

@Module({
  // As docs/ARCHITECTURE.md section 3 draws it (classes <- lessons, catalog <- lessons):
  // - ClassesModule: the class, its period and whether it is archived (ClassesService.getClassSummary),
  //   and the classes of the list and the calendar, with their course and color slot
  //   (ClassesService.listClassRefs, GUS-153: the lessons read no table of `classes`). Since GUS-175
  //   the reader of the classes that used a lesson plan uses both: the edition and the status of
  //   each class (getClassSummary) and the live classes of a page of plans (listClassRefs);
  // - CatalogModule: the name of the course (CoursesService.getCourseSummary), the lesson plan a
  //   lesson is created from (LessonPlansService.getLessonPlanSummary), the position of that
  //   plan in the sequence of the course (CourseLessonPlansService.findPosition) and, for the
  //   generation of the lessons of a class (GUS-154), the whole sequence with the title and the
  //   objective of each plan (CourseLessonPlansService.getSequenceSummaries). Since GUS-175 also the
  //   port LessonPlanClassesRegistry, where this module plugs in the reader of the classes that
  //   already used a lesson plan.
  // Neither AuthModule nor PeopleModule: the guard is global and the routes only need the
  // permission, which has the scope all or none.
  imports: [TypeOrmModule.forFeature([Lesson]), ClassesModule, CatalogModule],
  // ClassLessonsController is the generation of the lessons of a class (GUS-154), which lives at
  // /classes/:id/lessons: the class is the resource there, so it is not in LessonsController.
  controllers: [LessonsController, ClassLessonsController],
  providers: [
    LessonsService,
    LessonListingService,
    LessonGenerationService,
    LessonCreationService,
    LessonCoverageRegistry,
    LessonRollCallRegistry,
    LessonCancellationRegistry,
    ClassLessonsReaderService,
    LessonPlanClassesReaderService,
    Clock,
  ],
  // What the other modules read from the lessons:
  // - assignments (GUS-158): the lesson an assignment is made for (LessonsService.getLessonSummary
  //   and findLessonSummaries, with the status of the lesson re-exported) and the port through which
  //   it plugs in the counter of the confirmed staff (LessonCoverageRegistry), the coverage that
  //   every answer of this module shows, the list and the calendar included. The arrow stays
  //   assignments -> lessons: this module never imports the other one;
  // - assignments (GUS-160): the agenda with the class of each lesson ("Minhas aulas", the lessons
  //   with an open place and the pending applications), through LessonListingService
  //   (findAgendaBetween and findAgendaByIds), since assignments cannot import ClassesModule;
  // - assignments (GUS-178): whether the class of a lesson is active, for the same reason: the
  //   lesson and its class FOR SHARE in a write (LessonsService.getLessonWithClassActivity) and
  //   `classActive` on every ref of the agenda;
  // - attendance (GUS-168): the lesson whose attendance is signed (getLessonSummary FOR SHARE) and
  //   the lessons of the history of a member (findLessonSummaries);
  // - attendance (GUS-166): the port of the roll call of the students (LessonRollCallRegistry), where
  //   it plugs in the counter behind `attendance` of every answer and `attendancePending` of the list
  //   and the calendar; from LessonsService, the lesson of the roll call (getLessonSummary FOR
  //   SHARE) and the cancelled lessons left out of the attendance rate (findLessonSummaries). The
  //   arrow stays attendance -> lessons;
  // - assignments (GUS-179): the port of the cancellation of a lesson (LessonCancellationRegistry),
  //   where it plugs in what ends the assignments of a cancelled lesson, in the same transaction.
  // LessonCreationService stays inside on purpose: LessonsService and LessonGenerationService
  // (GUS-154) both build lessons through it, so a lesson of the series is born with the same rules
  // as one of POST /lessons.
  exports: [
    LessonsService,
    LessonCoverageRegistry,
    LessonListingService,
    LessonRollCallRegistry,
    LessonCancellationRegistry,
  ],
})
export class LessonsModule {}
