import { Injectable } from "@nestjs/common";
import { DataSource, In } from "typeorm";
import { MemberScheduleConflictsService } from "@modules/assignments/services/member-schedule-conflicts.service";
import { LessonsService, LessonStatus } from "@modules/lessons/services/lessons.service";
import { MembersService } from "@modules/people/services/members.service";
import { PeopleService } from "@modules/people/services/people.service";
import { AuthUser } from "@shared/decorators/auth-user.type";
import { Permission } from "@shared/permissions/permission.enum";
import { PermissionPolicy } from "@shared/permissions/permission.policy";
import { MemberAttendanceHistoryResponseDto } from "../dto/member-attendance-history.response.dto";
import { MemberAttendanceCorrection } from "../entities/member-attendance-correction.entity";
import { MemberAttendance } from "../entities/member-attendance.entity";
import { MemberAttendanceStatus } from "../enums/member-attendance-status.enum";
import { memberNotFound } from "./attendance-errors";
import {
  correctionsByAttendanceOf,
  reasonVisibilityOf,
  toMemberAttendanceHistoryItem,
} from "./member-attendance-response.mapper";

/**
 * The attendance history of a member for her record (F6.4, GUS-168): the lessons she was at, and
 * missed, as teacher or monitor, each with the corrections of its attendance (GUS-180), and the
 * totals, with the justified absences and the schedule conflicts of her confirmed assignments
 * (GUS-200). The member comes from MembersService, the lessons from LessonsService, the names of who
 * corrected and justified from PeopleService and the conflicts from MemberScheduleConflictsService
 * (the rule lives with the owner of the assignments): this module touches no table of another one.
 */
@Injectable()
export class MemberAttendanceHistoryService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly members: MembersService,
    private readonly lessons: LessonsService,
    private readonly people: PeopleService,
    private readonly policy: PermissionPolicy,
    private readonly conflicts: MemberScheduleConflictsService,
  ) {}

  /**
   * `GET /members/:id/attendance`: the presences and absences of a member with the totals, the
   * latest lesson first (day, then start time, both descending, then the id of the row). A row whose
   * lesson is cancelled (or no longer answered by the lessons) is left out of the items AND of the
   * totals: a cancelled lesson did not happen (RN-07), so an absence in it is not an absence. That
   * filter runs after loading, because the status lives in `lessons`; the list is not paginated, so
   * nothing is lost (risk 5 of docs/ARCHITECTURE.md section 18).
   *
   * `justifiedAbsences` counts the kept absences that are justified, which `absent` counts too
   * (GUS-200). `scheduleConflicts` is not limited to the items: it is the number of overlapping pairs
   * of the confirmed assignments of the member from today on, in ONE call to
   * `MemberScheduleConflictsService.countScheduleConflicts`, made after the 404 and the scope, also
   * for a member without attendance.
   *
   * Each item carries the id of its attendance (the one the justification of an absence takes,
   * GUS-200), whether the absence is justified, and the corrections of its attendance, the oldest
   * first, read for the rows that were kept in ONE query, with the names of who corrected and of who
   * justified in ONE call to `PeopleService.findRefsByIds` (none without an id to name); the reason
   * of a correction and the justification are shown only to whoever can correct attendance, by the
   * same rule as the list of a lesson. A member without attendance reads neither.
   *
   * 404 MEMBER_NOT_FOUND for an id that is not a member (the predicate of the member record), BEFORE
   * the scope. Scope (`members.view`): coordination and the superadmin read every member; a director
   * only a member of the own department (403 FORBIDDEN_SCOPE otherwise, and for a director without
   * one). The lessons come from ONE call to `LessonsService.findLessonSummaries`, and a member
   * without attendance reads none. A plain read: no transaction, no lock and no event.
   */
  async getByMember(
    personId: string,
    actor: AuthUser,
  ): Promise<MemberAttendanceHistoryResponseDto> {
    const member = await this.members.getMemberSummary(personId);
    if (member === null) throw memberNotFound();

    this.policy.assertCan(actor, Permission.MEMBERS_VIEW, {
      personId: member.id,
      departmentIds: member.departmentIds,
    });
    const visibility = reasonVisibilityOf(this.policy, actor);

    const rows = await this.dataSource
      .getRepository(MemberAttendance)
      .find({ where: { personId: member.id } });
    if (rows.length === 0) {
      return {
        totals: {
          present: 0,
          absent: 0,
          justifiedAbsences: 0,
          scheduleConflicts: await this.conflicts.countScheduleConflicts(member.id),
        },
        items: [],
      };
    }

    const summaries = await this.lessons.findLessonSummaries(rows.map((row) => row.lessonId));
    const lessonsById = new Map(summaries.map((lesson) => [lesson.id, lesson]));

    const kept = rows
      .flatMap((row) => {
        const lesson = lessonsById.get(row.lessonId);
        return lesson === undefined || lesson.status === LessonStatus.CANCELLED
          ? []
          : [{ row, lesson }];
      })
      .sort(
        (a, b) =>
          b.lesson.date.localeCompare(a.lesson.date) ||
          b.lesson.startTime.localeCompare(a.lesson.startTime) ||
          a.row.id.localeCompare(b.row.id),
      );

    const corrections = await this.findCorrections(kept.map(({ row }) => row.id));
    const correctionsByRow = correctionsByAttendanceOf(corrections);
    const nameIds = [
      ...corrections.map((correction) => correction.correctedById),
      ...kept.flatMap(({ row }) => (row.justifiedById === null ? [] : [row.justifiedById])),
    ];
    const named = nameIds.length === 0 ? [] : await this.people.findRefsByIds(nameIds);
    const peopleById = new Map(named.map((person) => [person.id, person]));

    const scheduleConflicts = await this.conflicts.countScheduleConflicts(member.id);

    return {
      totals: {
        present: kept.filter(({ row }) => row.status === MemberAttendanceStatus.PRESENT).length,
        absent: kept.filter(({ row }) => row.status === MemberAttendanceStatus.ABSENT).length,
        justifiedAbsences: kept.filter(
          ({ row }) =>
            row.status === MemberAttendanceStatus.ABSENT && row.justificationReason !== null,
        ).length,
        scheduleConflicts,
      },
      items: kept.map(({ row, lesson }) =>
        toMemberAttendanceHistoryItem(
          row,
          lesson,
          correctionsByRow.get(row.id) ?? [],
          peopleById,
          visibility,
        ),
      ),
    };
  }

  /** The corrections of the attendance rows, the oldest first, in ONE query; no row, no query. */
  private async findCorrections(rowIds: readonly string[]): Promise<MemberAttendanceCorrection[]> {
    if (rowIds.length === 0) return [];

    return this.dataSource.getRepository(MemberAttendanceCorrection).find({
      where: { memberAttendanceId: In([...rowIds]) },
      order: { createdAt: "ASC", id: "ASC" },
    });
  }
}
