import "reflect-metadata";
import { HourEntry } from "../entities/hour-entry.entity";
import { HourEntryCategory } from "../enums/hour-entry-category.enum";
import { HourEntryOrigin } from "../enums/hour-entry-origin.enum";
import { HourEntryStatus } from "../enums/hour-entry-status.enum";
import {
  CSV_BOM,
  csvCell,
  csvLine,
  formatCsvDate,
  formatCsvInstant,
  formatCsvMinutes,
  HOUR_ENTRY_CATEGORY_CSV_LABELS,
  HOUR_ENTRY_ORIGIN_CSV_LABELS,
  HOUR_ENTRY_STATUS_CSV_LABELS,
  HOURS_CSV_HEADER,
  hoursExportFileName,
  toHoursCsvValues,
} from "../services/hours-csv";

const ENTRY_ID = "01999a3e-7c1b-7000-8000-000000000a01";
const PERSON_ID = "01999a3e-0000-7000-8000-0000000000a1";
const REVIEWED_AT = new Date("2026-03-12T13:00:00.000Z");

const ENTRY = Object.assign(new HourEntry(), {
  id: ENTRY_ID,
  personId: PERSON_ID,
  createdById: PERSON_ID,
  origin: HourEntryOrigin.MANUAL,
  activity: "Reunião de planejamento",
  category: HourEntryCategory.MEETING,
  date: "2026-03-11",
  declaredMinutes: 240,
  validatedMinutes: 120,
  notes: "Nota pessoal que não sai.",
  status: HourEntryStatus.ADJUSTED,
  classId: null,
  lessonId: null,
  reviewNote: "Duas horas.",
  reviewedById: PERSON_ID,
  reviewedAt: REVIEWED_AT,
  createdAt: REVIEWED_AT,
  updatedAt: REVIEWED_AT,
  deletedAt: null,
});

describe("hours csv", () => {
  it("quotes every cell and doubles the quotes inside it", () => {
    expect(csvCell("Planejamento")).toBe('"Planejamento"');
    expect(csvCell('Aula "extra" de teclado')).toBe('"Aula ""extra"" de teclado"');
    expect(csvCell("")).toBe('""');
  });

  it.each(["=", "+", "-", "@", "\t", "\r"])(
    "prefixes a cell that starts with %j with an apostrophe, against formula injection",
    (start) => {
      expect(csvCell(`${start}SUM(A1:A9)`)).toBe(`"'${start}SUM(A1:A9)"`);
    },
  );

  it("keeps a formula character that is not the first one as it is", () => {
    expect(csvCell("Reunião = 2h")).toBe('"Reunião = 2h"');
  });

  it("keeps semicolons and line breaks inside the quoted cell, and ends every line with CRLF", () => {
    expect(csvCell("Pauta; calendário\nturmas")).toBe('"Pauta; calendário\nturmas"');
    expect(csvLine(["a;b", "c"])).toBe('"a;b";"c"\r\n');
  });

  it("writes null as an empty cell and numbers as they are", () => {
    expect(csvCell(null)).toBe('""');
    expect(csvCell(150)).toBe('"150"');
    expect(csvCell(0)).toBe('"0"');
    expect(csvLine([null, 90, "x"])).toBe('"";"90";"x"\r\n');
  });

  it("writes the header in Portuguese, without any code of the API", () => {
    expect(HOURS_CSV_HEADER).toEqual([
      "Membro",
      "Departamento",
      "Categoria",
      "Atividade",
      "Data",
      "Horas lançadas",
      "Horas validadas",
      "Situação",
      "Origem",
      "Observação da revisão",
      "Revisado em",
    ]);

    const codes: string[] = [
      ...Object.values(HourEntryCategory),
      ...Object.values(HourEntryStatus),
      ...Object.values(HourEntryOrigin),
    ];
    expect(HOURS_CSV_HEADER.filter((label) => /_/.test(label) || codes.includes(label))).toEqual(
      [],
    );
  });

  it.each(
    Object.entries({
      lesson: "Aula",
      planning: "Planejamento",
      event: "Evento",
      management: "Gestão",
      meeting: "Reunião",
      support: "Atendimento",
      other: "Outros",
    }),
  )("labels the category %s as %s", (category, label) => {
    expect(HOUR_ENTRY_CATEGORY_CSV_LABELS[category as HourEntryCategory]).toBe(label);
  });

  it.each(
    Object.entries({
      pending: "Pendente",
      approved: "Aprovado",
      adjusted: "Ajustado",
      rejected: "Rejeitado",
    }),
  )("labels the status %s as %s", (status, label) => {
    expect(HOUR_ENTRY_STATUS_CSV_LABELS[status as HourEntryStatus]).toBe(label);
  });

  it.each(
    Object.entries({
      manual: "Lançado pelo membro",
      on_behalf: "Lançado em nome do membro",
      attendance: "Presença em aula",
    }),
  )("labels the origin %s as %s", (origin, label) => {
    expect(HOUR_ENTRY_ORIGIN_CSV_LABELS[origin as HourEntryOrigin]).toBe(label);
  });

  it("has a label for every category, status and origin", () => {
    const enums: Array<[readonly string[], Readonly<Record<string, string>>]> = [
      [Object.values(HourEntryCategory), HOUR_ENTRY_CATEGORY_CSV_LABELS],
      [Object.values(HourEntryStatus), HOUR_ENTRY_STATUS_CSV_LABELS],
      [Object.values(HourEntryOrigin), HOUR_ENTRY_ORIGIN_CSV_LABELS],
    ];

    for (const [codes, labels] of enums) {
      expect(Object.keys(labels).sort()).toEqual([...codes].sort());
      const written = codes.map((code) => labels[code]);
      expect(written.every((label) => typeof label === "string" && label.trim() !== "")).toBe(true);
      expect(new Set(written).size).toBe(codes.length);
    }
  });

  it.each([
    [0, "00:00"],
    [5, "00:05"],
    [59, "00:59"],
    [60, "01:00"],
    [90, "01:30"],
    [1440, "24:00"],
  ])("formats %d minutes as %s", (minutes, text) => {
    expect(formatCsvMinutes(minutes)).toBe(text);
  });

  it("puts the sign before a negative duration, which the cell then guards as a formula", () => {
    expect(formatCsvMinutes(-90)).toBe("-01:30");
    expect(csvCell(formatCsvMinutes(-90))).toBe(`"'-01:30"`);
  });

  it("formats the date as DD/MM/AAAA and leaves a value out of shape as it came", () => {
    expect(formatCsvDate("2026-03-11")).toBe("11/03/2026");
    expect(formatCsvDate("x")).toBe("x");
    expect(formatCsvDate("2026-03-11T10:00:00.000Z")).toBe("2026-03-11T10:00:00.000Z");
  });

  it("formats the instant of the review as DD/MM/AAAA HH:mm in America/Sao_Paulo, crossing midnight", () => {
    expect(formatCsvInstant(new Date("2026-03-12T13:00:00.000Z"))).toBe("12/03/2026 10:00");
    expect(formatCsvInstant(new Date("2026-03-12T02:30:00.000Z"))).toBe("11/03/2026 23:30");
  });

  it("maps an entry and its member to the columns of the header, in order, in Portuguese", () => {
    const values = toHoursCsvValues(ENTRY, {
      id: PERSON_ID,
      name: "Ana Souza",
      department: { id: "01999a3e-1111-7000-8000-000000000001", name: "Tecnologia" },
    });

    expect(values).toEqual([
      "Ana Souza",
      "Tecnologia",
      "Reunião",
      "Reunião de planejamento",
      "11/03/2026",
      "04:00",
      "02:00",
      "Ajustado",
      "Lançado pelo membro",
      "Duas horas.",
      "12/03/2026 10:00",
    ]);
    expect(values).toHaveLength(HOURS_CSV_HEADER.length);
    expect(values).not.toContain("Nota pessoal que não sai.");
    // No id in the file: neither the one of the person nor the one of the entry.
    expect(values).not.toContain(PERSON_ID);
    expect(values).not.toContain(ENTRY_ID);
  });

  it("leaves name and department empty when the member is not found or has no department, and nulls of a pending entry empty", () => {
    const pending = Object.assign(new HourEntry(), {
      ...ENTRY,
      status: HourEntryStatus.PENDING,
      validatedMinutes: null,
      reviewNote: null,
      reviewedAt: null,
    });

    expect(toHoursCsvValues(pending, null)).toEqual([
      null,
      null,
      "Reunião",
      "Reunião de planejamento",
      "11/03/2026",
      "04:00",
      null,
      "Pendente",
      "Lançado pelo membro",
      null,
      null,
    ]);
    expect(
      toHoursCsvValues(pending, { id: PERSON_ID, name: "Carla", department: null }).slice(0, 2),
    ).toEqual(["Carla", null]);
  });

  it("writes a code the labels do not know yet as it came, so the stream does not break", () => {
    const unknown = Object.assign(new HourEntry(), {
      ...ENTRY,
      category: "mentoring",
      status: "archived",
      origin: "import",
    });

    const values = toHoursCsvValues(unknown, null);

    expect([values[2], values[7], values[8]]).toEqual(["mentoring", "archived", "import"]);
  });

  it("names the file planilha_de_horas_membros_<from>_<to>.csv, with start and end for open ends", () => {
    expect(hoursExportFileName({ from: "2026-03-01", to: "2026-03-31" })).toBe(
      "planilha_de_horas_membros_2026-03-01_2026-03-31.csv",
    );
    expect(hoursExportFileName({ from: "2026-03-01" })).toBe(
      "planilha_de_horas_membros_2026-03-01_end.csv",
    );
    expect(hoursExportFileName({ to: "2026-03-31" })).toBe(
      "planilha_de_horas_membros_start_2026-03-31.csv",
    );
    expect(hoursExportFileName({})).toBe("planilha_de_horas_membros_start_end.csv");
  });

  it("starts the file with the byte order mark, the bytes EF BB BF in UTF-8", () => {
    expect([...Buffer.from(CSV_BOM, "utf8")]).toEqual([0xef, 0xbb, 0xbf]);
    expect(CSV_BOM).toBe("\uFEFF");
  });
});
