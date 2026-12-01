import { HttpException, Injectable } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { isUUID } from "class-validator";
import { DataSource, EntityManager, QueryFailedError } from "typeorm";
import {
  CoursesService,
  CourseStatus,
  CourseSummary,
} from "@modules/catalog/services/courses.service";
import { Clock } from "@shared/dates/clock";
import { ArchiveDto } from "@shared/dto/archive.dto";
import { isArchived, markArchived, markUnarchived } from "@shared/entities/archivable.columns";
import {
  AUDITABLE_ACTION_EVENT,
  AuditableAction,
  AuditableActionEvent,
} from "@shared/events/auditable-action.event";
import { ClassResponseDto } from "../dto/class.response.dto";
import { CreateClassDto } from "../dto/create-class.dto";
import { UpdateClassDto } from "../dto/update-class.dto";
import { SchoolClass } from "../entities/class.entity";
import { Edition } from "../entities/edition.entity";
import { ClassStatus } from "../enums/class-status.enum";
import {
  courseArchived,
  courseChangeNotAllowed,
  courseNotFoundInBody,
} from "./class-course.errors";
import { ClassLessonsRegistry } from "./class-lessons.registry";
import { invalidPeriod, isValidPeriod } from "./class-period";
import { toClassResponse } from "./class-response.mapper";
import { EditionsService } from "./editions.service";
import { EnrollmentCountsService } from "./enrollment-counts.service";

/** The fields of the class an edit copies from the body when they differ (the edition is apart). */
const CLASS_FIELDS = [
  "code",
  "name",
  "startDate",
  "endDate",
  "location",
  "capacity",
  "status",
] as const;

const CLASS_TARGET_TYPE = "class";

/** The unique index on (edition_id, LOWER("code")), created by the migration (see SchoolClass). */
const CLASS_CODE_INDEX = "uq_classes_edition_id_code";
const CLASS_COURSE_FOREIGN_KEY = "fk_classes_course_id";
const CLASS_PERIOD_CHECK = "ck_classes_period";

export function classNotFound(): HttpException {
  return new HttpException({ error: "CLASS_NOT_FOUND", message: "Class not found." }, 404);
}

/** 409: an archived class is read-only (RN-27). Shared with the enrollments (GUS-108). */
export function classArchived(): HttpException {
  return new HttpException(
    { error: "CLASS_ARCHIVED", message: "Archived classes are read-only." },
    409,
  );
}

/** The one place that builds "code taken": the pre-check and the unique violation. */
function classCodeTaken(): HttpException {
  return new HttpException(
    {
      error: "CLASS_CODE_TAKEN",
      message: "A class with this code already exists in this edition.",
    },
    409,
  );
}

function classHasActiveEnrollments(): HttpException {
  return new HttpException(
    {
      error: "CLASS_HAS_ACTIVE_ENROLLMENTS",
      message: "A class with active enrollments cannot be archived.",
    },
    409,
  );
}

function capacityBelowEnrolled(): HttpException {
  return new HttpException(
    {
      error: "CAPACITY_BELOW_ENROLLED",
      message: "The capacity cannot be lower than the number of active enrollments.",
    },
    409,
  );
}

/**
 * 409: shortening the period of a class would leave non-cancelled lessons outside it (GUS-195).
 * Carries the lesson count in `details` (`lessonsOutsidePeriod`) so the front can pluralize it.
 */
export function classHasLessonsOutsidePeriod(count: number): HttpException {
  return new HttpException(
    {
      error: "CLASS_HAS_LESSONS_OUTSIDE_PERIOD",
      message:
        count === 1
          ? "There is 1 lesson outside the new period."
          : `There are ${count} lessons outside the new period.`,
      details: [{ field: "lessonsOutsidePeriod", message: String(count) }],
    },
    409,
  );
}

/**
 * What another module needs to know about a class (the lessons check the `classId` of their body,
 * the period their dates must fall in and whether the class is archived, RN-20, RN-21, RN-27).
 * The shape is the contract of `getClassSummary`: the entity itself never leaves this module.
 */
export interface ClassSummary {
  id: string;
  code: string;
  name: string | null;
  courseId: string;
  edition: { id: string; name: string };
  /** First day of the class, "YYYY-MM-DD". */
  startDate: string;
  /** Last day of the class, "YYYY-MM-DD". */
  endDate: string;
  status: ClassStatus;
  /** Null while the class is active; the instant of the archive otherwise (RN-27). */
  archivedAt: Date | null;
}

const ACTIVE_CLASS_STATUSES: ReadonlySet<ClassStatus> = new Set([
  ClassStatus.PLANNED,
  ClassStatus.IN_PROGRESS,
]);

/**
 * Whether a class is active: not archived, and `planned` or `in_progress` (`completed` and
 * `cancelled` are over). Only an active class takes new assignments and applications (GUS-178);
 * the lessons answer it to the assignments as `classActive`, so this is the one place that says it.
 */
export function isActiveClass(schoolClass: Pick<ClassSummary, "status" | "archivedAt">): boolean {
  return schoolClass.archivedAt === null && ACTIVE_CLASS_STATUSES.has(schoolClass.status);
}

/**
 * What another module needs to show a class on a row of its own list (the lessons, GUS-153): who
 * the class is, the course it belongs to, its status, whether it is archived and the color slot it
 * gets in the calendar. The shape is the contract of `listClassRefs`: the entity never leaves this
 * module.
 */
export interface ClassRef {
  id: string;
  code: string;
  name: string | null;
  courseId: string;
  status: ClassStatus;
  /** Null while the class is active; the instant of the archive otherwise (RN-27). */
  archivedAt: Date | null;
  /**
   * Position of the class among ALL the classes by creation (`created_at`, then `id`), from 1.
   * Archived and soft-deleted classes count too, so it never moves: not when another class is
   * archived, not with the filter the list was asked for, and a new class only takes the next one.
   * It is what a color can be derived from, to stay the same for a class over time.
   */
  creationRank: number;
}

/** What `listClassRefs` filters by. Every field is optional and they combine with AND. */
export interface ClassRefFilter {
  /** Only this class. An id that is not a UUID matches no class. */
  classId?: string;
  /** Only the classes of this course. An id that is not a UUID matches no class. */
  courseId?: string;
  /** Archived classes are left out unless this is true (RN-27). Defaults to false. */
  includeArchived?: boolean;
}

interface FieldChanges {
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  fields: string[];
}

/**
 * Classes (turmas) of the courses: create, edit, archive and unarchive (RF-024, RF-034, RN-10,
 * RN-13, RN-14, RN-21, RN-22, RN-27, RF-020). The edition of a class is created on demand, by its
 * name.
 *
 * Every write runs in a transaction and the audit event goes out after the commit, only when
 * something changed. Every answer carries the course of the class, read in the same transaction
 * from the catalog (`CoursesService.getCourseSummary`): the class stores no category and shows the
 * current one of its course. The listing is another card (GUS-103); the sheet of a class is
 * `ClassDetailService` (GUS-104) and the classes of a course are `CourseClassesService`.
 * `getClassSummary` and `listClassRefs` are the reads that other modules make of a class (the
 * lessons, GUS-151 and GUS-153): they are not that listing.
 */
@Injectable()
export class ClassesService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly eventEmitter: EventEmitter2,
    private readonly clock: Clock,
    private readonly courses: CoursesService,
    private readonly editions: EditionsService,
    private readonly enrollmentCounts: EnrollmentCountsService,
    private readonly classLessons: ClassLessonsRegistry,
  ) {}

  /**
   * Creates a class, and its edition when `editionName` does not exist yet, in one transaction.
   * A repeated name reuses the edition. The class starts `planned` unless the body says otherwise.
   *
   * The course comes first in the transaction: it is read `FOR SHARE` (see `loadActiveCourse`),
   * before the edition is found or created and before the code is checked.
   *
   * Errors, in the order they are answered: 400 VALIDATION_FAILED (the body, before the service),
   * 400 INVALID_PERIOD (end before start, answered before the transaction opens), 400
   * COURSE_NOT_FOUND (the `courseId` is not a course), 409 COURSE_ARCHIVED (it is an archived
   * course, RF-020) and 409 CLASS_CODE_TAKEN (the code exists in that edition, ignoring case and
   * archived classes included; a race on the unique index answers the same). The foreign key
   * violation of the course stays as the net under the first of the course errors. A failure rolls
   * the new edition back with the class.
   *
   * Emits CLASS_CREATED after the commit.
   */
  async create(dto: CreateClassDto, actorId: string): Promise<ClassResponseDto> {
    if (!isValidPeriod(dto.startDate, dto.endDate)) throw invalidPeriod();

    const created = await this.runInTransaction(async (manager) => {
      const course = await this.loadActiveCourse(manager, dto.courseId);
      const { edition, created: editionCreated } = await this.editions.findOrCreate(
        manager,
        dto.editionName,
      );
      await this.assertCodeAvailable(manager, edition.id, dto.code);

      const schoolClass = await manager.save(
        manager.create(SchoolClass, {
          code: dto.code,
          name: dto.name ?? null,
          courseId: course.id,
          editionId: edition.id,
          startDate: dto.startDate,
          endDate: dto.endDate,
          location: dto.location ?? null,
          capacity: dto.capacity,
          status: dto.status ?? ClassStatus.PLANNED,
          createdById: actorId,
        }),
      );

      return { schoolClass, edition, editionCreated, course };
    });

    const { schoolClass, edition, editionCreated, course } = created;
    this.emit(AuditableAction.CLASS_CREATED, actorId, schoolClass.id, null, {
      code: schoolClass.code,
      name: schoolClass.name,
      courseId: schoolClass.courseId,
      editionId: edition.id,
      editionName: edition.name,
      editionCreated,
      startDate: schoolClass.startDate,
      endDate: schoolClass.endDate,
      location: schoolClass.location,
      capacity: schoolClass.capacity,
      status: schoolClass.status,
    });

    return toClassResponse(schoolClass, edition, course);
  }

  /**
   * Edits a class. Every field is optional: omitted keeps, `name` and `location` sent as null
   * clear. `editionName` moves the class to that edition, created on demand. `courseId` moves the
   * class to another course (RN-13, GUS-102), but only while the class is planned and has no
   * enrollment that is not removed, in any status: a completed enrollment is a course the student
   * completed (RN-16), derived from the course of the class, so moving it would rewrite the history
   * (GUS-108). The status that counts is the one stored, not the one in the body: the
   * rule protects a class that has already started, and a body that sends `planned` together with
   * a new course does not get around it. The same course the class has is not a change, so a form
   * that sends every field back works for a class in progress too. The status takes any value: the
   * rules of the moves between statuses are the F2.6 card.
   *
   * Errors, in the order they are answered: 404 CLASS_NOT_FOUND, 409 CLASS_ARCHIVED (archived
   * classes are read-only, RN-27), 400 INVALID_PERIOD (the period that results, with the dates
   * sent and the ones already stored, must end on or after it starts), 409
   * CLASS_HAS_LESSONS_OUTSIDE_PERIOD (only when the period is shortened and non-cancelled lessons
   * fall outside the new period), 409 COURSE_CHANGE_NOT_ALLOWED (only when the course changes: the
   * class is not planned, or has enrollments that are not removed), 400 COURSE_NOT_FOUND and 409
   * COURSE_ARCHIVED (only for the new course, read `FOR SHARE`, see `loadActiveCourse`), 409
   * CLASS_CODE_TAKEN (only when the code or the edition changes; the class itself is left out of
   * the check, so changing only the case of its own code passes) and 409 CAPACITY_BELOW_ENROLLED
   * (only when the seats change, and below the number of active enrollments).
   *
   * A class of an archived course is still edited, as long as the course stays: archived courses
   * refuse new classes (RF-020), not the ones they already have (RN-27).
   *
   * The row of the class is locked FOR UPDATE until the end of the transaction, so two edits of
   * the same class are serialized, and so is an edit and an archive. The enrollments are counted
   * under that lock, and an enrollment takes the same lock (`EnrollmentsService`, section 19): an
   * enrollment and a change of course (or a cut of the seats) never pass their checks at once.
   *
   * Without a change (or with an empty body) nothing is written and no event is emitted. Emits
   * CLASS_UPDATED after the commit, with only the fields that changed (`courseId` included).
   *
   * `requestedId` is only the key of the lookup. The UUID pipe of the route accepts upper case and
   * Postgres finds the row all the same, but the ids of the database are lower case. So everything
   * after the lookup (comparisons, writes and the event) uses `schoolClass.id`, the id of the
   * database.
   */
  async update(
    requestedId: string,
    dto: UpdateClassDto,
    actorId: string,
  ): Promise<ClassResponseDto> {
    const changes: FieldChanges = { before: {}, after: {}, fields: [] };

    const updated = await this.runInTransaction(async (manager) => {
      const schoolClass = await this.loadClass(manager, requestedId);
      if (isArchived(schoolClass.archive)) throw classArchived();

      if (dto.startDate !== undefined || dto.endDate !== undefined) {
        const nextStartDate = dto.startDate ?? schoolClass.startDate;
        const nextEndDate = dto.endDate ?? schoolClass.endDate;
        if (!isValidPeriod(nextStartDate, nextEndDate)) throw invalidPeriod();

        if (nextStartDate > schoolClass.startDate || nextEndDate < schoolClass.endDate) {
          const outsideCount = await this.classLessons.countNonCancelledOutsidePeriod(
            schoolClass.id,
            nextStartDate,
            nextEndDate,
            manager,
          );
          if (outsideCount > 0) throw classHasLessonsOutsidePeriod(outsideCount);
        }
      }

      const nextCourseId = dto.courseId;
      const courseChanged = nextCourseId !== undefined && nextCourseId !== schoolClass.courseId;
      let course: CourseSummary;
      if (courseChanged) {
        if (schoolClass.status !== ClassStatus.PLANNED) throw courseChangeNotAllowed();
        const live = await this.enrollmentCounts.countLive(manager, schoolClass.id);
        if (live > 0) throw courseChangeNotAllowed();

        course = await this.loadActiveCourse(manager, nextCourseId);

        changes.before.courseId = schoolClass.courseId;
        changes.after.courseId = course.id;
        changes.fields.push("courseId");

        schoolClass.courseId = course.id;
      } else {
        course = await this.loadCourseSummary(manager, schoolClass.courseId);
      }

      let edition = await this.loadEdition(manager, schoolClass.editionId);
      let editionChanged = false;
      if (dto.editionName !== undefined && dto.editionName !== edition.name) {
        const next = (await this.editions.findOrCreate(manager, dto.editionName)).edition;

        changes.before.editionId = edition.id;
        changes.before.editionName = edition.name;
        changes.after.editionId = next.id;
        changes.after.editionName = next.name;
        changes.fields.push("editionId", "editionName");

        schoolClass.editionId = next.id;
        edition = next;
        editionChanged = true;
      }

      const codeChanged = dto.code !== undefined && dto.code !== schoolClass.code;
      if (codeChanged || editionChanged) {
        await this.assertCodeAvailable(
          manager,
          edition.id,
          dto.code ?? schoolClass.code,
          schoolClass.id,
        );
      }

      if (dto.capacity !== undefined && dto.capacity !== schoolClass.capacity) {
        const active = await this.enrollmentCounts.countActive(manager, schoolClass.id);
        if (dto.capacity < active) throw capacityBelowEnrolled();
      }

      const classChanged = this.applyChanges(schoolClass, dto as Record<string, unknown>, changes);

      if (classChanged || editionChanged || courseChanged) {
        schoolClass.updatedAt = this.clock.now();
        await manager.save(schoolClass);
      }

      return { schoolClass, edition, course };
    });

    if (changes.fields.length > 0) {
      this.emit(AuditableAction.CLASS_UPDATED, actorId, updated.schoolClass.id, changes.before, {
        ...changes.after,
        changedFields: changes.fields,
      });
    }

    return toClassResponse(updated.schoolClass, updated.edition, updated.course);
  }

  /**
   * Archives a class instead of deleting it (RN-27). It leaves the default listing, stays
   * readable by id and becomes read-only. Archiving an archived class is a no-op that answers 200
   * and keeps the first archive (no write, no event, and the enrollments are not even counted).
   *
   * A class with active enrollments cannot be archived: 409 CLASS_HAS_ACTIVE_ENROLLMENTS. The count
   * runs under the lock of the class, the same lock an enrollment takes (section 19).
   *
   * `archivedAt` and `updatedAt` are the same instant, read once from the clock. Emits
   * CLASS_ARCHIVED after the commit, only when the class was archived now.
   */
  async archive(
    requestedId: string,
    dto: ArchiveDto | undefined,
    actorId: string,
  ): Promise<ClassResponseDto> {
    const now = this.clock.now();

    const result = await this.runInTransaction(async (manager) => {
      const schoolClass = await this.loadClass(manager, requestedId);

      let changed = false;
      if (!isArchived(schoolClass.archive)) {
        const active = await this.enrollmentCounts.countActive(manager, schoolClass.id);
        if (active > 0) throw classHasActiveEnrollments();

        changed = markArchived(schoolClass.archive, actorId, dto?.reason ?? null, now);
        // The instant of the archive is the one of the update, as in the edit. Left alone, the
        // table would fill updated_at with its own CURRENT_TIMESTAMP, from another clock.
        schoolClass.updatedAt = now;
        await manager.save(schoolClass);
      }

      const edition = await this.loadEdition(manager, schoolClass.editionId);
      const course = await this.loadCourseSummary(manager, schoolClass.courseId);
      return { schoolClass, edition, course, changed };
    });

    if (result.changed) {
      this.emit(
        AuditableAction.CLASS_ARCHIVED,
        actorId,
        result.schoolClass.id,
        { archivedAt: null },
        {
          archivedAt: result.schoolClass.archive.archivedAt,
          archiveReason: result.schoolClass.archive.archiveReason,
        },
      );
    }

    return toClassResponse(result.schoolClass, result.edition, result.course);
  }

  /**
   * Reactivates an archived class: clears the three archive columns and takes `updatedAt` from the
   * clock, as the archive and the edit do. A class that is not archived is a no-op that answers 200
   * (no write, no event). Emits CLASS_UNARCHIVED after the commit, only when the class was
   * reactivated now.
   */
  async unarchive(requestedId: string, actorId: string): Promise<ClassResponseDto> {
    const now = this.clock.now();

    const result = await this.runInTransaction(async (manager) => {
      const schoolClass = await this.loadClass(manager, requestedId);

      const before = {
        archivedAt: schoolClass.archive.archivedAt,
        archivedById: schoolClass.archive.archivedById,
        archiveReason: schoolClass.archive.archiveReason,
      };
      const changed = markUnarchived(schoolClass.archive);
      if (changed) {
        schoolClass.updatedAt = now;
        await manager.save(schoolClass);
      }

      const edition = await this.loadEdition(manager, schoolClass.editionId);
      const course = await this.loadCourseSummary(manager, schoolClass.courseId);
      return { schoolClass, edition, course, before, changed };
    });

    if (result.changed) {
      this.emit(AuditableAction.CLASS_UNARCHIVED, actorId, result.schoolClass.id, result.before, {
        archivedAt: null,
      });
    }

    return toClassResponse(result.schoolClass, result.edition, result.course);
  }

  /**
   * Summary of a class for another module (the lessons, GUS-151). Null when the id is not a class
   * or is not even a UUID: whoever calls decides the error (the lessons answer for the `classId`
   * of their body). An archived class is returned too, with `archivedAt` set, so the caller can
   * answer 409 CLASS_ARCHIVED for a write and still read the class of a lesson that exists.
   *
   * Pass the `manager` of a transaction to read inside it. `forShare` locks the row of the class
   * FOR SHARE until the end of that transaction (it needs the `manager` of one: Postgres only
   * keeps a row lock inside a transaction). That lock conflicts with the FOR UPDATE that `update`
   * and `archive` take, so creating a lesson and archiving the class (or changing its period) at
   * the same time are serialized: either the lesson sees the class as it was archived or moved, or
   * the archive waits for the lesson. Shared locks do not conflict with each other, so lessons of
   * the same class do not wait for one another. Without `forShare` it is a plain read.
   *
   * It emits no event and writes nothing.
   */
  async getClassSummary(
    id: string,
    manager?: EntityManager,
    options: { forShare?: boolean } = {},
  ): Promise<ClassSummary | null> {
    // A malformed id would reach Postgres as invalid uuid text (22P02) and become a 500.
    if (!isUUID(id)) return null;

    const source = manager ?? this.dataSource.manager;
    const schoolClass = await source.findOne(SchoolClass, {
      where: { id },
      ...(options.forShare ? { lock: { mode: "pessimistic_read" as const } } : {}),
    });
    if (schoolClass === null) return null;

    const edition = await this.loadEdition(source, schoolClass.editionId);

    return {
      id: schoolClass.id,
      code: schoolClass.code,
      name: schoolClass.name ?? null,
      courseId: schoolClass.courseId,
      edition: { id: edition.id, name: edition.name },
      startDate: schoolClass.startDate,
      endDate: schoolClass.endDate,
      status: schoolClass.status,
      // The embedded columns are missing on an entity that was just inserted, not loaded.
      archivedAt: schoolClass.archive?.archivedAt ?? null,
    };
  }

  /**
   * The classes that match the filter, as references for another module to put on its own rows
   * (the lessons, GUS-153), in one query, ordered by `creationRank`. The classes that were
   * soft-deleted never show. Without `includeArchived` the archived ones are left out too (RN-27);
   * asking for a `classId` is how a caller reaches one that is archived.
   *
   * An empty list is a normal answer: the filter matched nothing. A `classId` or a `courseId` that
   * is not a UUID matches nothing and never reaches the database (it would arrive as invalid uuid
   * text, 22P02, and become a 500), the same way `getClassSummary` treats a malformed id. Whoever
   * calls decides what an empty list means: the lessons answer 200 with an empty page.
   *
   * `creationRank` is counted over every row of `classes` BEFORE the filters apply: the rows are
   * numbered in a subquery and only then filtered, so asking for one course or one class gives each
   * class the same rank it has in the full list. The cost is a scan of the table; there are dozens
   * of classes a semester (RNF-40/41), and Postgres cannot push a filter below a window function
   * without changing the numbers.
   *
   * It writes nothing, locks nothing and emits no event.
   */
  async listClassRefs(filter: ClassRefFilter = {}): Promise<ClassRef[]> {
    const { classId, courseId, includeArchived = false } = filter;
    if (classId !== undefined && !isUUID(classId)) return [];
    if (courseId !== undefined && !isUUID(courseId)) return [];

    return this.dataSource.query(
      `SELECT ranked.id,
              ranked.code,
              ranked.name,
              ranked.course_id AS "courseId",
              ranked.status,
              ranked.archived_at AS "archivedAt",
              ranked."creationRank"
         FROM (SELECT id, code, name, course_id, status, archived_at, deleted_at,
                      ROW_NUMBER() OVER (ORDER BY created_at, id)::int AS "creationRank"
                 FROM classes) ranked
        WHERE ranked.deleted_at IS NULL
          AND ($1::uuid IS NULL OR ranked.id = $1::uuid)
          AND ($2::uuid IS NULL OR ranked.course_id = $2::uuid)
          AND ($3::boolean OR ranked.archived_at IS NULL)
        ORDER BY ranked."creationRank"`,
      [classId ?? null, courseId ?? null, includeArchived],
    );
  }

  /**
   * Runs the work in a transaction and turns the constraint violations that mean a business error
   * into it: a repeated code (409), a course that does not exist (400, which the lookup of the
   * course normally answers first) and a period upside down (400, which the check before the write
   * normally answers first).
   */
  private async runInTransaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    try {
      return await this.dataSource.transaction(work);
    } catch (error) {
      throw this.mapConstraintError(error);
    }
  }

  /** The class, locked FOR UPDATE until the end of the transaction. */
  private async loadClass(manager: EntityManager, id: string): Promise<SchoolClass> {
    const schoolClass = await manager.findOne(SchoolClass, {
      where: { id },
      lock: { mode: "pessimistic_write" },
    });
    if (schoolClass === null) throw classNotFound();

    return schoolClass;
  }

  /** The edition a class points to: the foreign key guarantees it exists, even a soft-deleted one. */
  private loadEdition(manager: EntityManager, id: string): Promise<Edition> {
    return manager.findOneOrFail(Edition, { where: { id }, withDeleted: true });
  }

  /**
   * The course a class is about to be created in (or moved to), read `FOR SHARE` inside the
   * transaction of the class: 400 COURSE_NOT_FOUND when it is not a course and 409 COURSE_ARCHIVED
   * when it is archived (RF-020).
   *
   * The lock is what makes the second check hold. `FOR SHARE` conflicts with the `FOR UPDATE` of
   * whoever edits or archives the course, so the two cannot interleave: if the archive commits
   * first, this read waits and then sees the course archived (409); if this read locks first, the
   * archive waits for the class to commit, and a class created before the archive is kept. Without
   * the lock a class could be created in a course that is archived at that very instant.
   */
  private async loadActiveCourse(manager: EntityManager, courseId: string): Promise<CourseSummary> {
    const course = await this.courses.getCourseSummary(courseId, manager, { forShare: true });
    if (course === null) throw courseNotFoundInBody();
    if (course.status === CourseStatus.ARCHIVED) throw courseArchived();

    return course;
  }

  /**
   * The course of a class that already exists, for its answer. No lock, and an archived course is
   * fine: a class of an archived course is still read, edited and archived (RN-27). The foreign key
   * guarantees the course is there, so a null is a broken invariant and not a business error.
   */
  private async loadCourseSummary(
    manager: EntityManager,
    courseId: string,
  ): Promise<CourseSummary> {
    const course = await this.courses.getCourseSummary(courseId, manager);
    if (course === null) throw new Error(`The course ${courseId} of a class could not be read.`);

    return course;
  }

  /** Copies the fields that were sent and differ into the class, and records before and after. */
  private applyChanges(
    schoolClass: SchoolClass,
    values: Readonly<Record<string, unknown>>,
    changes: FieldChanges,
  ): boolean {
    const target = schoolClass as unknown as Record<string, unknown>;
    let changed = false;

    for (const field of CLASS_FIELDS) {
      const next = values[field];
      if (next === undefined || next === target[field]) continue;

      changes.before[field] = target[field];
      changes.after[field] = next;
      changes.fields.push(field);
      target[field] = next;
      changed = true;
    }

    return changed;
  }

  /**
   * 409 when another class of the edition already has the code, ignoring case and archived classes
   * included. `exceptId` is the edited class, so it does not clash with itself.
   */
  private async assertCodeAvailable(
    manager: EntityManager,
    editionId: string,
    code: string,
    exceptId?: string,
  ): Promise<void> {
    const query = manager
      .createQueryBuilder(SchoolClass, "schoolClass")
      .where("schoolClass.editionId = :editionId", { editionId })
      .andWhere("LOWER(schoolClass.code) = LOWER(:code)", { code });
    if (exceptId !== undefined) query.andWhere("schoolClass.id <> :exceptId", { exceptId });

    if (await query.getExists()) throw classCodeTaken();
  }

  /** Turns the violations of the constraints of `classes` into their business error. */
  private mapConstraintError(error: unknown): unknown {
    if (error instanceof QueryFailedError) {
      const driverError = error.driverError as { code?: string; constraint?: string } | undefined;

      if (driverError?.code === "23505" && driverError.constraint === CLASS_CODE_INDEX) {
        return classCodeTaken();
      }
      if (driverError?.code === "23503" && driverError.constraint === CLASS_COURSE_FOREIGN_KEY) {
        return courseNotFoundInBody();
      }
      if (driverError?.code === "23514" && driverError.constraint === CLASS_PERIOD_CHECK) {
        return invalidPeriod();
      }
    }
    return error;
  }

  private emit(
    action: AuditableAction,
    actorId: string,
    targetId: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown>,
  ): void {
    const event = new AuditableActionEvent();
    event.actorId = actorId;
    event.action = action;
    event.targetType = CLASS_TARGET_TYPE;
    event.targetId = targetId;
    event.before = before;
    event.after = after;
    event.occurredAt = this.clock.now();
    this.eventEmitter.emit(AUDITABLE_ACTION_EVENT, event);
  }
}

// Re-exported so modules importing ClassesModule do not reach into `classes/enums/*`.
export { ClassStatus } from "../enums/class-status.enum";
