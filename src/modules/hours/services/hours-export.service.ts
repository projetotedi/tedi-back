import { Injectable } from "@nestjs/common";
import { Readable } from "node:stream";
import { DataSource } from "typeorm";
import { MemberRefDto } from "@modules/people/dto/member-ref.response.dto";
import { MembersService } from "@modules/people/services/members.service";
import { AuthUser } from "@shared/decorators/auth-user.type";
import { Permission } from "@shared/permissions/permission.enum";
import { HoursExportQueryDto } from "../dto/hours-export-query.dto";
import { HoursPeriodQueryDto } from "../dto/hours-period-query.dto";
import { HourEntry } from "../entities/hour-entry.entity";
import { applyPopulation, HoursPopulation, isNobody } from "./hour-entry-queries";
import {
  CSV_BOM,
  csvLine,
  HOURS_CSV_HEADER,
  HOURS_EXPORT_BATCH_SIZE,
  hoursExportFileName,
  toHoursCsvValues,
} from "./hours-csv";
import { HoursScopeService } from "./hours-scope.service";
import { applyPeriod, assertValidPeriod } from "./hours.service";

/** The file of an export: its name and the stream of its bytes, read as it is sent. */
export interface HoursExportFile {
  fileName: string;
  stream: Readable;
}

/** The last entry read of a member: where her next batch starts. */
interface KeysetCursor {
  date: string;
  id: string;
}

/**
 * A person with entries in the export, in her place of the file: the member as the people module
 * names her, or null when it does not find her (the lines of the person still go out, with the
 * name and the department empty).
 */
export interface ExportMember {
  personId: string;
  member: MemberRefDto | null;
}

/**
 * The order of the members in the file (GUS-205): the one `findMemberRefs` answers, which is the
 * name ignoring case and accents and then the id, and, at the end, the people it does not find (a
 * person removed, or without an access role and a member profile), by id and with no member.
 *
 * Always a permutation of `personIds` without repetition: each person is written once and none is
 * lost, which is what keeps an export of many batches from repeating or skipping a line. A ref of
 * somebody who is not in `personIds` is left out, and a repeated ref counts once.
 */
export function membersInExportOrder(
  personIds: readonly string[],
  refs: readonly MemberRefDto[],
): ExportMember[] {
  const wanted = new Set(personIds);
  const ordered: ExportMember[] = [];
  const placed = new Set<string>();

  for (const ref of refs) {
    if (!wanted.has(ref.id) || placed.has(ref.id)) continue;
    placed.add(ref.id);
    ordered.push({ personId: ref.id, member: ref });
  }

  // The uuids come from Postgres in the canonical lowercase form, so the order of the text is the
  // order of the `uuid` type.
  const notFound = [...wanted].filter((personId) => !placed.has(personId)).sort();
  for (const personId of notFound) ordered.push({ personId, member: null });

  return ordered;
}

/**
 * The export of hours (GUS-164), with hours.export and its scope: a director exports her current
 * department, coordination and the superadmin everyone. A CSV in Portuguese (GUS-198) with one line
 * per entry not removed of the period (hours-csv.ts), grouped by member (GUS-205): the members in
 * the order of the name ignoring case and accents, then of the id, and each member by `date, id`.
 */
@Injectable()
export class HoursExportService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly scope: HoursScopeService,
    private readonly members: MembersService,
  ) {}

  /**
   * `GET /hours/export`. The period and the scope are resolved BEFORE the stream exists, so their
   * errors (400 INVALID_PERIOD) still go out as JSON; after that the file is read in batches while
   * it is sent, never loaded whole.
   */
  async exportCsv(actor: AuthUser, query: HoursExportQueryDto): Promise<HoursExportFile> {
    assertValidPeriod(query);
    const population = await this.scope.populationOf(actor, Permission.HOURS_EXPORT);

    return {
      fileName: hoursExportFileName(query),
      stream: Readable.from(this.csvLines(population, query), { objectMode: false }),
    };
  }

  /**
   * The lines of the file: the byte order mark and the header first, before any query (so the
   * headers of the response go out with them), then the entries member by member (GUS-205). Nobody
   * in the scope, or nobody with entries in the period, writes only the header.
   *
   * Two phases, so that `hours` never reads the tables of `people` (section 16). First the list of
   * the members: the ids of the people with entries in the period and the scope, ordered by ONE
   * call to findMemberRefs (membersInExportOrder keeps its order of the name and puts at the end
   * whoever it does not find). Then each member is read in batches of HOURS_EXPORT_BATCH_SIZE by
   * keyset `(date, id)` restricted to her, without OFFSET, until a short batch: the next member
   * starts after a short batch of the previous one (an empty one, when the last batch was full).
   *
   * Why nothing repeats or is lost: the list is fixed once, at the start, so a rename in the
   * middle of the download changes nothing; it is a permutation of the people with entries
   * (membersInExportOrder), so each person is read once; inside a member `date, id` is a total
   * order (the id is the primary key) and the cursor only grows, so no row is read twice; and the
   * date, the id and the person of an entry never change, so a row that exists during the whole
   * download never crosses the cursor.
   *
   * Sequential on purpose: the stream asks for the next lines only when the client takes them. No
   * transaction: a download is slow I/O. Each batch is read at its own instant, so a review in the
   * middle of a download may show in part, and the list of the people is the one of the start:
   * whoever gets her FIRST entry of the period during the download is not in the file. Each entry
   * still goes out at most once (V13, G5).
   */
  private async *csvLines(
    population: HoursPopulation,
    period: HoursPeriodQueryDto,
  ): AsyncGenerator<string> {
    yield CSV_BOM + csvLine(HOURS_CSV_HEADER);
    if (isNobody(population)) return;

    const personIds = await this.readPersonIds(population, period);
    if (personIds.length === 0) return;

    const refs = await this.members.findMemberRefs({ ids: personIds });
    for (const exportMember of membersInExportOrder(personIds, refs)) {
      yield* this.memberLines(exportMember, period);
    }
  }

  /** The lines of one member: her entries of the period in batches, by keyset `(date, id)`. */
  private async *memberLines(
    { personId, member }: ExportMember,
    period: HoursPeriodQueryDto,
  ): AsyncGenerator<string> {
    let after: KeysetCursor | null = null;

    for (;;) {
      const batch = await this.readBatch(personId, period, after);
      if (batch.length > 0) {
        yield batch.map((entry) => csvLine(toHoursCsvValues(entry, member))).join("");
      }

      if (batch.length < HOURS_EXPORT_BATCH_SIZE) return;
      const last = batch[batch.length - 1];
      after = { date: last.date, id: last.id };
    }
  }

  /**
   * The people with an entry not removed in the period and the population, each once and in no
   * order (the people module orders them). Only `hour_entries`, with the same select and group by
   * as the members of the overview.
   */
  private async readPersonIds(
    population: HoursPopulation,
    period: HoursPeriodQueryDto,
  ): Promise<string[]> {
    const builder = this.dataSource
      .getRepository(HourEntry)
      .createQueryBuilder("entry")
      .select("entry.person_id", "personId");
    applyPeriod(builder, period);
    applyPopulation(builder, population);

    const rows = await builder.groupBy("entry.person_id").getRawMany<{ personId: string }>();
    return rows.map((row) => row.personId);
  }

  /**
   * A batch of the entries of ONE person in the period, after the cursor. The population is not
   * applied again: the person came from readPersonIds, which applied it.
   */
  private readBatch(
    personId: string,
    period: HoursPeriodQueryDto,
    after: KeysetCursor | null,
  ): Promise<HourEntry[]> {
    const builder = this.dataSource
      .getRepository(HourEntry)
      .createQueryBuilder("entry")
      .andWhere("entry.person_id = :personId", { personId });
    applyPeriod(builder, period);
    if (after !== null) {
      builder.andWhere(
        "(entry.date > :afterDate OR (entry.date = :afterDate AND entry.id > :afterId))",
        { afterDate: after.date, afterId: after.id },
      );
    }
    return builder
      .orderBy("entry.date", "ASC")
      .addOrderBy("entry.id", "ASC")
      .limit(HOURS_EXPORT_BATCH_SIZE)
      .getMany();
  }
}
