import { MemberRefDto } from "@modules/people/dto/member-ref.response.dto";
import { timeOfDayInAppTimeZone, todayInAppTimeZone } from "@shared/dates/calendar-date";
import { HoursPeriodQueryDto } from "../dto/hours-period-query.dto";
import { HourEntry } from "../entities/hour-entry.entity";
import { HourEntryCategory } from "../enums/hour-entry-category.enum";
import { HourEntryOrigin } from "../enums/hour-entry-origin.enum";
import { HourEntryStatus } from "../enums/hour-entry-status.enum";

/** Entries read from the database per round trip of the export. */
export const HOURS_EXPORT_BATCH_SIZE = 500;

/** The Excel of pt-BR reads the accents of a UTF-8 file only with the byte order mark. */
export const CSV_BOM = "\uFEFF";
/** `;` opens straight in the Excel of pt-BR, where `,` is the decimal separator. */
export const CSV_SEPARATOR = ";";
export const CSV_LINE_END = "\r\n";

/**
 * The columns of the export, in the words of whoever reads the file in the Excel: labels for the
 * spreadsheet, not names of the API. The enum values go in full words (see the labels below) and the
 * minutes as hh:mm. No id goes in the file: the name already says who the person is, and the id of
 * the entry, a column only support could read, was taken out (QA of 28/11).
 */
export const HOURS_CSV_HEADER: readonly string[] = [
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
];

/** The first characters that make a spreadsheet read a cell as a formula (OWASP CSV Injection). */
const FORMULA_START = /^[=+\-@\t\r]/;

export type CsvValue = string | number | null;

/**
 * One cell: always between quotes, with every quote doubled, so a separator or a line break inside
 * the text stays in the cell. A text that starts like a formula gets an apostrophe in front, so the
 * spreadsheet shows it and never runs it. Null is an empty cell; a number goes as it is.
 */
export function csvCell(value: CsvValue): string {
  if (value === null) return '""';
  if (typeof value === "number") return `"${value}"`;
  const text = FORMULA_START.test(value) ? `'${value}` : value;
  return `"${text.replaceAll('"', '""')}"`;
}

/** One line of the file, with its line end. */
export function csvLine(values: readonly CsvValue[]): string {
  return values.map(csvCell).join(CSV_SEPARATOR) + CSV_LINE_END;
}

/**
 * The words of the file for the category of an entry. They are presentation constants of this file,
 * not i18n: "no i18n in the backend" (AGENTS.md) is about the error messages, which the front
 * translates by their stable code, and the CSV is data handed to people who never open the front.
 * So the identifiers are in English and the values in Portuguese, the role the values of the i18n
 * files have in the front, with no library. The texts of the category and of the status are the
 * ones of `tedi-front/src/modules/hours/locales/pt-BR.json`, and the back does not follow a change
 * of that file by itself; the front has no label for the origin. A `Record` over the enum breaks
 * the typecheck when a value is added to it without its label.
 */
export const HOUR_ENTRY_CATEGORY_CSV_LABELS: Readonly<Record<HourEntryCategory, string>> = {
  [HourEntryCategory.LESSON]: "Aula",
  [HourEntryCategory.PLANNING]: "Planejamento",
  [HourEntryCategory.EVENT]: "Evento",
  [HourEntryCategory.MANAGEMENT]: "Gestão",
  [HourEntryCategory.MEETING]: "Reunião",
  [HourEntryCategory.SUPPORT]: "Atendimento",
  [HourEntryCategory.OTHER]: "Outros",
};

/** The words of the file for the status of an entry; see HOUR_ENTRY_CATEGORY_CSV_LABELS. */
export const HOUR_ENTRY_STATUS_CSV_LABELS: Readonly<Record<HourEntryStatus, string>> = {
  [HourEntryStatus.PENDING]: "Pendente",
  [HourEntryStatus.APPROVED]: "Aprovado",
  [HourEntryStatus.ADJUSTED]: "Ajustado",
  [HourEntryStatus.REJECTED]: "Rejeitado",
};

/** The words of the file for the origin of an entry; new text, since the front has none. */
export const HOUR_ENTRY_ORIGIN_CSV_LABELS: Readonly<Record<HourEntryOrigin, string>> = {
  [HourEntryOrigin.MANUAL]: "Lançado pelo membro",
  [HourEntryOrigin.ON_BEHALF]: "Lançado em nome do membro",
  [HourEntryOrigin.ATTENDANCE]: "Presença em aula",
};

/**
 * The label of a code. A code with no label, a value the database got before this code did, goes
 * as it is: the stream is already open, and an error here would cut the download in the middle.
 */
function labelOf<T extends string>(labels: Readonly<Record<T, string>>, code: T): string {
  return labels[code] ?? code;
}

/**
 * Minutes as `hh:mm`, hours and minutes with two digits: 0 is "00:00", 90 is "01:30" and 1440 is
 * "24:00". A negative duration keeps its sign in front of the absolute value ("-01:30"). The CHECKs
 * of the table make it impossible (declared 1 to 1440, validated 0 to 1440 or null), so this only
 * keeps an unexpected value from breaking the stream; csvCell then puts an apostrophe in front of
 * it, because `-` opens a formula.
 */
export function formatCsvMinutes(minutes: number): string {
  const sign = minutes < 0 ? "-" : "";
  const absolute = Math.abs(minutes);
  const hours = Math.trunc(absolute / 60);
  const rest = absolute % 60;
  return `${sign}${String(hours).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * A "YYYY-MM-DD" day as "DD/MM/YYYY", by string only: no Date, so no time zone gets in. A value out
 * of that shape goes as it came, so the stream does not break.
 */
export function formatCsvDate(date: string): string {
  const match = ISO_DATE.exec(date);
  return match === null ? date : `${match[3]}/${match[2]}/${match[1]}`;
}

/**
 * An instant as "DD/MM/YYYY HH:mm" in the time of Brasília (APP_TIME_ZONE), from the two helpers of
 * the calendar, so the day moves with the hour: 2026-03-12T02:30:00Z is "11/03/2026 23:30".
 */
export function formatCsvInstant(instant: Date): string {
  return `${formatCsvDate(todayInAppTimeZone(instant))} ${timeOfDayInAppTimeZone(instant)}`;
}

/**
 * The values of an entry in the order of HOURS_CSV_HEADER, ready to read: category, status and
 * origin in Portuguese, the date as DD/MM/YYYY, the hours as hh:mm (the validated ones empty while
 * the entry is pending) and the instant of the review as DD/MM/YYYY HH:mm in the time of Brasília.
 * The notes of the person are not exported (RNF-10), and neither is her id nor the id of the entry.
 * A member that is not found leaves her name and department empty.
 */
export function toHoursCsvValues(entry: HourEntry, member: MemberRefDto | null): CsvValue[] {
  return [
    member === null ? null : member.name,
    member === null || member.department === null ? null : member.department.name,
    labelOf(HOUR_ENTRY_CATEGORY_CSV_LABELS, entry.category),
    entry.activity,
    formatCsvDate(entry.date),
    formatCsvMinutes(entry.declaredMinutes),
    entry.validatedMinutes === null ? null : formatCsvMinutes(entry.validatedMinutes),
    labelOf(HOUR_ENTRY_STATUS_CSV_LABELS, entry.status),
    labelOf(HOUR_ENTRY_ORIGIN_CSV_LABELS, entry.origin),
    entry.reviewNote,
    entry.reviewedAt === null ? null : formatCsvInstant(entry.reviewedAt),
  ];
}

/** The prefix of the name of the file: what it is, in the words of whoever saves it (QA of 28/11). */
export const HOURS_EXPORT_FILE_PREFIX = "planilha_de_horas_membros";

/**
 * `planilha_de_horas_membros_<from>_<to>.csv`, with `start` and `end` for open ends. The dates
 * already passed IsCalendarDate, so nothing reaches the Content-Disposition header but letters,
 * digits, underscores and dashes.
 */
export function hoursExportFileName(period: HoursPeriodQueryDto): string {
  return `${HOURS_EXPORT_FILE_PREFIX}_${period.from ?? "start"}_${period.to ?? "end"}.csv`;
}
