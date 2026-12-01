import "reflect-metadata";
import { HttpException } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { Readable } from "node:stream";
import { DataSource } from "typeorm";
import { MemberRefDto } from "@modules/people/dto/member-ref.response.dto";
import { MembersService } from "@modules/people/services/members.service";
import { AuthUser } from "@shared/decorators/auth-user.type";
import { Role } from "@shared/enums/role.enum";
import { Permission } from "@shared/permissions/permission.enum";
import { HourEntry } from "../entities/hour-entry.entity";
import { HourEntryCategory } from "../enums/hour-entry-category.enum";
import { HourEntryOrigin } from "../enums/hour-entry-origin.enum";
import { HourEntryStatus } from "../enums/hour-entry-status.enum";
import { EVERYONE, peoplePopulation } from "../services/hour-entry-queries";
import { CSV_BOM, csvLine, HOURS_CSV_HEADER, HOURS_EXPORT_BATCH_SIZE } from "../services/hours-csv";
import { HoursExportService, membersInExportOrder } from "../services/hours-export.service";
import { HoursScopeService } from "../services/hours-scope.service";

const ANA = "01999a3e-0000-7000-8000-0000000000a1";
const BRUNO = "01999a3e-0000-7000-8000-0000000000a2";
const CARLA = "01999a3e-0000-7000-8000-0000000000a3";
const TECH = "01999a3e-1111-7000-8000-000000000001";
const AT = new Date("2026-03-10T21:00:00.000Z");

const COORDINATOR: AuthUser = {
  id: "01999a3e-0000-7000-8000-0000000000ee",
  role: Role.COORDINATOR,
  accessEnabled: true,
  departmentIds: [],
};

const HEADER = CSV_BOM + csvLine(HOURS_CSV_HEADER);

const PERSON_CONDITION = "entry.person_id = :personId";
const KEYSET_CONDITION =
  "(entry.date > :afterDate OR (entry.date = :afterDate AND entry.id > :afterId))";

/** A pending entry with an id made from `index`, so ids grow with it. */
function entryOf(index: number, personId: string, date = "2026-03-10"): HourEntry {
  return Object.assign(new HourEntry(), {
    id: `01999a3e-7c1b-7000-8000-${index.toString(16).padStart(12, "0")}`,
    personId,
    createdById: personId,
    origin: HourEntryOrigin.MANUAL,
    activity: `Planejamento ${index}`,
    category: HourEntryCategory.PLANNING,
    date,
    declaredMinutes: 60,
    validatedMinutes: null,
    notes: null,
    status: HourEntryStatus.PENDING,
    classId: null,
    lessonId: null,
    reviewNote: null,
    reviewedById: null,
    reviewedAt: null,
    createdAt: AT,
    updatedAt: AT,
    deletedAt: null,
  });
}

function batchOf(size: number, personIdOf: (index: number) => string, from = 0): HourEntry[] {
  return Array.from({ length: size }, (_, index) =>
    entryOf(from + index, personIdOf(from + index)),
  );
}

function refOf(id: string, name: string, department: MemberRefDto["department"]): MemberRefDto {
  return { id, name, department };
}

async function textOf(stream: Readable): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** The lines of the entries of a file: without the BOM, the header and the last line end. */
function linesOf(text: string): string[] {
  const lines = text.slice(CSV_BOM.length).split("\r\n");
  expect(lines.pop()).toBe("");
  return lines.slice(1);
}

describe("HoursExportService", () => {
  let service: HoursExportService;

  /** One chainable builder for every query of the service: what it was asked is in its mocks. */
  const builder = {
    select: jest.fn(),
    andWhere: jest.fn(),
    groupBy: jest.fn(),
    orderBy: jest.fn(),
    addOrderBy: jest.fn(),
    limit: jest.fn(),
    getRawMany: jest.fn(),
    getMany: jest.fn(),
  };
  const entryRepository = { createQueryBuilder: jest.fn() };
  const dataSource = { getRepository: jest.fn() };
  const scope = { populationOf: jest.fn() };
  const members = { findMemberRefs: jest.fn() };

  /** What the first query answers: the people with entries in the period and the scope. */
  function peopleWithEntries(...personIds: string[]): void {
    builder.getRawMany.mockResolvedValue(personIds.map((personId) => ({ personId })));
  }

  /** The people the batches were read for, in the order they were read. */
  function peopleRead(): string[] {
    return builder.andWhere.mock.calls
      .filter(([condition]) => condition === PERSON_CONDITION)
      .map(([, parameters]) => (parameters as { personId: string }).personId);
  }

  beforeEach(async () => {
    jest.resetAllMocks();
    for (const method of [
      builder.select,
      builder.andWhere,
      builder.groupBy,
      builder.orderBy,
      builder.addOrderBy,
      builder.limit,
    ]) {
      method.mockReturnValue(builder);
    }
    builder.getRawMany.mockResolvedValue([]);
    builder.getMany.mockResolvedValue([]);
    entryRepository.createQueryBuilder.mockReturnValue(builder);
    dataSource.getRepository.mockImplementation((target: unknown) =>
      target === HourEntry ? entryRepository : undefined,
    );
    scope.populationOf.mockResolvedValue(EVERYONE);
    members.findMemberRefs.mockImplementation(async ({ ids }: { ids: string[] }) =>
      ids
        .filter((id) => id !== CARLA)
        .map((id) => refOf(id, `Pessoa ${id.slice(-2)}`, { id: TECH, name: "Tecnologia" })),
    );

    const moduleRef = await Test.createTestingModule({
      providers: [
        HoursExportService,
        { provide: DataSource, useValue: dataSource },
        { provide: HoursScopeService, useValue: scope },
        { provide: MembersService, useValue: members },
      ],
    }).compile();
    service = moduleRef.get(HoursExportService);
  });

  it("throws INVALID_PERIOD before resolving the scope or creating the stream", async () => {
    const failure: unknown = await service
      .exportCsv(COORDINATOR, { from: "2026-03-31", to: "2026-03-01" })
      .catch((error: unknown) => error);

    if (!(failure instanceof HttpException)) throw new Error("Expected an HttpException");
    expect(failure.getStatus()).toBe(400);
    expect(failure.getResponse()).toMatchObject({ error: "INVALID_PERIOD" });
    expect(scope.populationOf).not.toHaveBeenCalled();
  });

  it("resolves the scope of hours.export before the stream, and reads nothing until the stream is read", async () => {
    await service.exportCsv(COORDINATOR, {});

    expect(scope.populationOf).toHaveBeenCalledWith(COORDINATOR, Permission.HOURS_EXPORT);
    expect(dataSource.getRepository).not.toHaveBeenCalled();
  });

  it("starts the file with the BOM and the header line, then one line per entry", async () => {
    peopleWithEntries(ANA, CARLA);
    builder.getMany
      .mockResolvedValueOnce([entryOf(1, ANA)])
      .mockResolvedValueOnce([entryOf(2, CARLA)]);

    const file = await service.exportCsv(COORDINATOR, {});
    const text = await textOf(file.stream);

    expect(text.startsWith(HEADER)).toBe(true);
    const lines = text.slice(CSV_BOM.length).split("\r\n");
    expect(lines).toHaveLength(4);
    expect(lines[1].startsWith('"Pessoa a1";"Tecnologia"')).toBe(true);
    // Carla is not found by the people module: she goes to the end, with name and department empty.
    expect(
      lines[2].startsWith(
        '"";"";"Planejamento";"Planejamento 2";"10/03/2026";"01:00";"";"Pendente"',
      ),
    ).toBe(true);
    expect(lines[3]).toBe("");
  });

  it("writes the members in the order findMemberRefs answers, each with all her lines", async () => {
    peopleWithEntries(ANA, BRUNO, CARLA);
    members.findMemberRefs.mockResolvedValue([
      refOf(CARLA, "Ângela Prado", null),
      refOf(BRUNO, "Bruno Lima", { id: TECH, name: "Tecnologia" }),
      refOf(ANA, "Zélia Costa", { id: TECH, name: "Tecnologia" }),
    ]);
    builder.getMany
      .mockResolvedValueOnce([entryOf(1, CARLA, "2026-03-05"), entryOf(2, CARLA, "2026-03-20")])
      .mockResolvedValueOnce([entryOf(3, BRUNO)])
      .mockResolvedValueOnce([entryOf(4, ANA, "2026-03-01"), entryOf(5, ANA, "2026-03-02")]);

    const text = await textOf((await service.exportCsv(COORDINATOR, {})).stream);

    expect(linesOf(text).map((line) => line.split(";")[0])).toEqual([
      '"Ângela Prado"',
      '"Ângela Prado"',
      '"Bruno Lima"',
      '"Zélia Costa"',
      '"Zélia Costa"',
    ]);
    expect(peopleRead()).toEqual([CARLA, BRUNO, ANA]);
  });

  it("reads each member in batches of HOURS_EXPORT_BATCH_SIZE ordered by date and id, continuing after the last row, until a short batch", async () => {
    peopleWithEntries(ANA);
    const full = batchOf(HOURS_EXPORT_BATCH_SIZE, () => ANA);
    builder.getMany
      .mockResolvedValueOnce(full)
      .mockResolvedValueOnce([entryOf(9999, ANA, "2026-03-11")]);

    const text = await textOf((await service.exportCsv(COORDINATOR, {})).stream);

    expect(HOURS_EXPORT_BATCH_SIZE).toBe(500);
    expect(builder.getMany).toHaveBeenCalledTimes(2);
    expect(builder.limit.mock.calls).toEqual([[500], [500]]);
    expect(builder.orderBy).toHaveBeenCalledWith("entry.date", "ASC");
    expect(builder.addOrderBy).toHaveBeenCalledWith("entry.id", "ASC");
    const last = full[full.length - 1];
    expect(builder.andWhere.mock.calls).toEqual([
      [PERSON_CONDITION, { personId: ANA }],
      [PERSON_CONDITION, { personId: ANA }],
      [KEYSET_CONDITION, { afterDate: last.date, afterId: last.id }],
    ]);
    expect(linesOf(text)).toHaveLength(501);
  });

  it("starts the cursor over for the next member", async () => {
    peopleWithEntries(ANA, BRUNO);
    const anaFirst = batchOf(HOURS_EXPORT_BATCH_SIZE, () => ANA);
    builder.getMany
      .mockResolvedValueOnce(anaFirst)
      .mockResolvedValueOnce([entryOf(5000, ANA, "2026-03-12")])
      // Bruno starts on a day BEFORE the cursor Ana ended on: it would be lost if the cursor stayed.
      .mockResolvedValueOnce([entryOf(6000, BRUNO, "2026-03-09")]);

    const text = await textOf((await service.exportCsv(COORDINATOR, {})).stream);

    expect(builder.getMany).toHaveBeenCalledTimes(3);
    expect(builder.andWhere.mock.calls).toEqual([
      [PERSON_CONDITION, { personId: ANA }],
      [PERSON_CONDITION, { personId: ANA }],
      [KEYSET_CONDITION, { afterDate: "2026-03-10", afterId: anaFirst[anaFirst.length - 1].id }],
      [PERSON_CONDITION, { personId: BRUNO }],
    ]);
    const lines = linesOf(text);
    expect(lines).toHaveLength(502);
    expect(lines[501]).toContain('"Planejamento 6000"');
  });

  it("stops after an empty batch when the last one was full", async () => {
    peopleWithEntries(ANA);
    builder.getMany.mockResolvedValueOnce(batchOf(HOURS_EXPORT_BATCH_SIZE, () => ANA));

    const text = await textOf((await service.exportCsv(COORDINATOR, {})).stream);

    expect(builder.getMany).toHaveBeenCalledTimes(2);
    expect(linesOf(text)).toHaveLength(500);
  });

  it("names the members in one call to findMemberRefs with the people that have entries", async () => {
    peopleWithEntries(ANA, BRUNO, CARLA);
    builder.getMany
      .mockResolvedValueOnce(batchOf(HOURS_EXPORT_BATCH_SIZE, () => ANA))
      .mockResolvedValueOnce([entryOf(600, ANA)])
      .mockResolvedValueOnce([entryOf(601, BRUNO)])
      .mockResolvedValueOnce([entryOf(602, CARLA)]);

    await textOf((await service.exportCsv(COORDINATOR, {})).stream);

    expect(builder.getMany).toHaveBeenCalledTimes(4);
    expect(members.findMemberRefs.mock.calls).toEqual([[{ ids: [ANA, BRUNO, CARLA] }]]);
  });

  it("writes only the header for a population of nobody, without querying", async () => {
    scope.populationOf.mockResolvedValue(peoplePopulation([]));

    const text = await textOf((await service.exportCsv(COORDINATOR, {})).stream);

    expect(text).toBe(HEADER);
    expect(dataSource.getRepository).not.toHaveBeenCalled();
    expect(members.findMemberRefs).not.toHaveBeenCalled();
  });

  it("writes only the header when nobody has entries in the period, without asking the people module", async () => {
    peopleWithEntries();

    const text = await textOf((await service.exportCsv(COORDINATOR, {})).stream);

    expect(text).toBe(HEADER);
    expect(builder.getRawMany).toHaveBeenCalledTimes(1);
    expect(builder.getMany).not.toHaveBeenCalled();
    expect(members.findMemberRefs).not.toHaveBeenCalled();
  });

  it("restricts the people to the population and the period, and each batch to the member and the period", async () => {
    scope.populationOf.mockResolvedValue(peoplePopulation([ANA, BRUNO]));
    peopleWithEntries(ANA);
    builder.getMany.mockResolvedValueOnce([entryOf(1, ANA)]);

    await textOf(
      (await service.exportCsv(COORDINATOR, { from: "2026-03-01", to: "2026-03-31" })).stream,
    );

    expect(builder.select).toHaveBeenCalledWith("entry.person_id", "personId");
    expect(builder.groupBy).toHaveBeenCalledWith("entry.person_id");
    expect(builder.andWhere.mock.calls).toEqual([
      // The people with entries: the period and the population.
      ["entry.date >= :from", { from: "2026-03-01" }],
      ["entry.date <= :to", { to: "2026-03-31" }],
      ["entry.person_id IN (:...personIds)", { personIds: [ANA, BRUNO] }],
      // The batch of the member: the member and the period, not the population again.
      [PERSON_CONDITION, { personId: ANA }],
      ["entry.date >= :from", { from: "2026-03-01" }],
      ["entry.date <= :to", { to: "2026-03-31" }],
    ]);
  });

  it("names the file after the period", async () => {
    const file = await service.exportCsv(COORDINATOR, { from: "2026-03-01", to: "2026-03-31" });

    expect(file.fileName).toBe("planilha_de_horas_membros_2026-03-01_2026-03-31.csv");
  });

  it("fails the stream when a batch fails, after the header", async () => {
    const failure = new Error("connection lost");
    peopleWithEntries(ANA);
    builder.getMany.mockRejectedValueOnce(failure);

    const file = await service.exportCsv(COORDINATOR, {});

    await expect(textOf(file.stream)).rejects.toBe(failure);
  });

  it("fails the stream when the read of the people with entries fails, without naming anyone", async () => {
    const failure = new Error("connection lost");
    builder.getRawMany.mockRejectedValueOnce(failure);

    const file = await service.exportCsv(COORDINATOR, {});

    await expect(textOf(file.stream)).rejects.toBe(failure);
    expect(members.findMemberRefs).not.toHaveBeenCalled();
  });

  it("fails the stream when naming the members fails, without reading any batch", async () => {
    const failure = new Error("people module down");
    peopleWithEntries(ANA);
    members.findMemberRefs.mockRejectedValueOnce(failure);

    const file = await service.exportCsv(COORDINATOR, {});

    await expect(textOf(file.stream)).rejects.toBe(failure);
    expect(builder.getMany).not.toHaveBeenCalled();
  });
});

describe("membersInExportOrder", () => {
  const DANIEL = "01999a3e-0000-7000-8000-0000000000a4";

  function techRefOf(id: string, name: string): MemberRefDto {
    return refOf(id, name, { id: TECH, name: "Tecnologia" });
  }

  it("keeps the order of the refs and leaves out refs of people without entries", () => {
    const refs = [techRefOf(BRUNO, "Ângela"), techRefOf(DANIEL, "Bruno"), techRefOf(ANA, "Zélia")];

    const members = membersInExportOrder([ANA, BRUNO], refs);

    expect(members).toEqual([
      { personId: BRUNO, member: refs[0] },
      { personId: ANA, member: refs[2] },
    ]);
  });

  it("puts the people the people module does not find at the end, by id, with member null", () => {
    const daniel = techRefOf(DANIEL, "Daniel");

    const members = membersInExportOrder([CARLA, ANA, DANIEL, BRUNO], [daniel]);

    expect(members).toEqual([
      { personId: DANIEL, member: daniel },
      { personId: ANA, member: null },
      { personId: BRUNO, member: null },
      { personId: CARLA, member: null },
    ]);
  });

  it("answers each person once, whatever the repetitions", () => {
    const refs = [techRefOf(BRUNO, "Bruno"), techRefOf(ANA, "Ana"), techRefOf(BRUNO, "Bruno")];
    const personIds = [ANA, CARLA, BRUNO, ANA, CARLA, BRUNO];

    const members = membersInExportOrder(personIds, refs);

    const written = members.map((member) => member.personId);
    expect(written).toEqual([BRUNO, ANA, CARLA]);
    expect([...written].sort()).toEqual([...new Set(personIds)].sort());
  });
});
