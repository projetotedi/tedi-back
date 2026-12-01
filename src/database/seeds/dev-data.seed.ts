import "reflect-metadata";
import { createHash, randomBytes } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { config } from "dotenv";
import { hash } from "argon2";
import { DataSource, EntityManager, EntityTarget, ObjectLiteral } from "typeorm";
import { AppDataSource } from "../data-source";
import { ARGON2_OPTIONS } from "./argon2-options";
import { LessonAssignment } from "../../modules/assignments/entities/lesson-assignment.entity";
import { AssignmentRole } from "../../modules/assignments/enums/assignment-role.enum";
import { AssignmentSource } from "../../modules/assignments/enums/assignment-source.enum";
import { AssignmentStatusReason } from "../../modules/assignments/enums/assignment-status-reason.enum";
import { AssignmentStatus } from "../../modules/assignments/enums/assignment-status.enum";
import { AttendanceCorrection } from "../../modules/attendance/entities/attendance-correction.entity";
import { MemberAttendanceCorrection } from "../../modules/attendance/entities/member-attendance-correction.entity";
import { MemberAttendance } from "../../modules/attendance/entities/member-attendance.entity";
import { StudentAttendance } from "../../modules/attendance/entities/student-attendance.entity";
import { AbsenceJustificationReason } from "../../modules/attendance/enums/absence-justification-reason.enum";
import { MemberAttendanceStatus } from "../../modules/attendance/enums/member-attendance-status.enum";
import { StudentAttendanceStatus } from "../../modules/attendance/enums/student-attendance-status.enum";
import { Invite, InviteType } from "../../modules/auth/entities/invite.entity";
import { CourseLessonPlan } from "../../modules/catalog/entities/course-lesson-plan.entity";
import { CoursePrerequisite } from "../../modules/catalog/entities/course-prerequisite.entity";
import { Course } from "../../modules/catalog/entities/course.entity";
import { LessonPlanContent } from "../../modules/catalog/entities/lesson-plan-content.entity";
import { LessonPlan } from "../../modules/catalog/entities/lesson-plan.entity";
import { CourseCategory } from "../../modules/catalog/enums/course-category.enum";
import { SchoolClass } from "../../modules/classes/entities/class.entity";
import { Edition } from "../../modules/classes/entities/edition.entity";
import { Enrollment } from "../../modules/classes/entities/enrollment.entity";
import { ClassStatus } from "../../modules/classes/enums/class-status.enum";
import { EnrollmentStatus } from "../../modules/classes/enums/enrollment-status.enum";
import { HourCategoryNote } from "../../modules/hours/entities/hour-category-note.entity";
import { HourEntryEvent } from "../../modules/hours/entities/hour-entry-event.entity";
import { HourEntry } from "../../modules/hours/entities/hour-entry.entity";
import { HourEntryCategory } from "../../modules/hours/enums/hour-entry-category.enum";
import { HourEntryEventType } from "../../modules/hours/enums/hour-entry-event-type.enum";
import { HourEntryOrigin } from "../../modules/hours/enums/hour-entry-origin.enum";
import { HourEntryStatus } from "../../modules/hours/enums/hour-entry-status.enum";
import { Lesson } from "../../modules/lessons/entities/lesson.entity";
import { LessonStatus } from "../../modules/lessons/enums/lesson-status.enum";
import { Department } from "../../modules/people/entities/department.entity";
import { MemberProfile } from "../../modules/people/entities/member-profile.entity";
import { Person } from "../../modules/people/entities/person.entity";
import { StudentProfile } from "../../modules/people/entities/student-profile.entity";
import { AccessibilityNeed } from "../../modules/people/enums/accessibility-need.enum";
import { MemberRegistrationStatus } from "../../modules/people/enums/member-registration-status.enum";
import { MemberStatus } from "../../modules/people/enums/member-status.enum";
import { addCalendarDays, todayInAppTimeZone } from "../../shared/dates/calendar-date";
import { Role } from "../../shared/enums/role.enum";

config();

export const DEV_SEED_MARKER_RA = "seed-superadmin";
export const DEV_SEED_EMAIL_DOMAIN = "seed.tedi.dev";
export const DEV_SEED_DEFAULT_PASSWORD = "Senha@123";

export interface DevSeedOptions {
  password?: string;
  now?: Date;
}

export interface DevSeedAccount {
  role: string;
  ra: string;
  email: string;
}

export interface DevSeedResult {
  skipped: boolean;
  counts: Record<string, number>;
  accounts: DevSeedAccount[];
}

const LESSON_START = "14:00";
const LESSON_END = "16:00";
const LESSON_MINUTES = 120;

const STUDENT_NAMES = [
  "Maria Aparecida Souza",
  "José Carlos Pereira",
  "Antônia Ferreira Lima",
  "João Batista Oliveira",
  "Francisca das Chagas Silva",
  "Sebastião Rodrigues Costa",
  "Terezinha de Jesus Alves",
  "Raimundo Nonato Gomes",
  "Luzia Martins Ribeiro",
  "Benedito Araújo Santos",
  "Conceição Barbosa Rocha",
  "Geraldo Magela Carvalho",
  "Irene Cardoso Mendes",
  "Waldemar Teixeira Nunes",
  "Aparecida Moreira Dias",
  "Osvaldo Pinto Correia",
  "Neusa Campos Freitas",
  "Valdir Monteiro Lopes",
  "Zilda Ramos Vieira",
  "Edson Cavalcanti Melo",
  "Dirce Fonseca Machado",
  "Armando Duarte Batista",
  "Lourdes Siqueira Prado",
  "Nelson Tavares Farias",
];

const EDUCATION_LEVELS = [
  "Ensino fundamental incompleto",
  "Ensino fundamental completo",
  "Ensino médio completo",
  "Ensino superior completo",
];

const HOW_FOUND_US = ["Indicação de amigos", "Igreja do bairro", "Rádio comunitária", "UBS"];

function cpfFrom(base: number): string {
  const digits = String(100_000_000 + base * 7_919)
    .slice(0, 9)
    .split("")
    .map(Number);
  const check = (length: number): number => {
    const sum = digits
      .slice(0, length)
      .reduce((total, digit, index) => total + digit * (length + 1 - index), 0);
    const rest = (sum * 10) % 11;
    return rest === 10 ? 0 : rest;
  };
  digits.push(check(9));
  digits.push(check(10));
  return digits.join("");
}

function randomTokenHash(): string {
  return createHash("sha256").update(randomBytes(32)).digest("hex");
}

class SeedWriter {
  readonly counts: Record<string, number> = {};

  constructor(private readonly manager: EntityManager) {}

  async insert<T extends ObjectLiteral>(
    target: EntityTarget<T>,
    label: string,
    values: Partial<T>,
  ): Promise<T> {
    const entity = this.manager.create(target, values as T);
    const saved = await this.manager.save(target, entity);
    this.counts[label] = (this.counts[label] ?? 0) + 1;
    return saved;
  }

  async findOrCreate<T extends ObjectLiteral & { id: string }>(
    target: EntityTarget<T>,
    label: string,
    table: string,
    name: string,
  ): Promise<T> {
    const rows: Array<{ id: string }> = await this.manager.query(
      `SELECT id FROM "${table}" WHERE LOWER("name") = LOWER($1) AND "deleted_at" IS NULL LIMIT 1`,
      [name],
    );
    if (rows.length > 0) {
      return this.manager.findOneByOrFail(target, { id: rows[0].id } as never);
    }
    return this.insert(target, label, { name } as unknown as Partial<T>);
  }
}

interface SeedContext {
  writer: SeedWriter;
  today: string;
  now: Date;
  day: (offset: number) => string;
  at: (date: string, time: string) => Date;
}

interface Staff {
  superadmin: Person;
  coordinator: Person;
  directors: Person[];
  members: Person[];
  pending: Person;
}

async function seedStaff(ctx: SeedContext, passwordHash: string): Promise<Staff> {
  const { writer, day, at } = ctx;

  const departments: Department[] = [];
  for (const name of ["Ensino", "Comunicação", "Gestão"]) {
    departments.push(await writer.findOrCreate(Department, "departments", "departments", name));
  }

  const account = (
    ra: string,
    name: string,
    role: Role | null,
    phone: string,
  ): Partial<Person> => ({
    name,
    ra,
    email: `${ra}@${DEV_SEED_EMAIL_DOMAIN}`,
    passwordHash,
    role,
    accessEnabled: role !== null,
    mustChangePassword: false,
    phone,
    birthDate: "1998-05-14",
  });

  const superadmin = await writer.insert(
    Person,
    "people",
    account(DEV_SEED_MARKER_RA, "Helena Superadmin", Role.SUPERADMIN, "(11) 90000-0001"),
  );
  const coordinator = await writer.insert(
    Person,
    "people",
    account("seed-coordenacao", "Carla Coordenação", Role.COORDINATOR, "(11) 90000-0002"),
  );

  const approvedProfile = (
    person: Person,
    role: Role,
    departmentIndex: number,
    index: number,
    mainFunction: string,
  ): Partial<MemberProfile> => ({
    personId: person.id,
    registrationStatus: MemberRegistrationStatus.APPROVED,
    requestedRole: role,
    cpf: cpfFrom(index),
    address: `Rua das Palmeiras, ${100 + index}`,
    city: "São Paulo",
    state: "SP",
    institutionalEmail: `${person.ra}@aluno.${DEV_SEED_EMAIL_DOMAIN}`,
    course: "Sistemas de Informação",
    semester: 3 + (index % 5),
    className: "SI-2024-N",
    departmentId: departments[departmentIndex].id,
    volunteerTermUrl: "https://drive.google.com/file/d/seed-termo/view",
    mainFunction,
    joinedAt: day(-300 + index * 10),
    submittedAt: at(day(-305 + index * 10), "09:00"),
    reviewedAt: at(day(-300 + index * 10), "10:00"),
    reviewedById: superadmin.id,
    status: MemberStatus.ACTIVE,
  });

  const directorSpecs = [
    { ra: "seed-diretor-1", name: "Diego Diretor de Ensino", department: 0 },
    { ra: "seed-diretor-2", name: "Daniela Diretora de Comunicação", department: 1 },
  ];
  const directors: Person[] = [];
  for (const [index, spec] of directorSpecs.entries()) {
    const person = await writer.insert(
      Person,
      "people",
      account(spec.ra, spec.name, Role.DIRECTOR, `(11) 90000-01${index}0`),
    );
    await writer.insert(
      MemberProfile,
      "member_profiles",
      approvedProfile(person, Role.DIRECTOR, spec.department, index + 1, "Diretoria"),
    );
    directors.push(person);
  }

  const memberSpecs = [
    { ra: "seed-membro-1", name: "Marcos Monitor", department: 0, fn: "Professor" },
    { ra: "seed-membro-2", name: "Mariana Monitora", department: 0, fn: "Monitora" },
    { ra: "seed-membro-3", name: "Mateus Voluntário", department: 1, fn: "Monitor" },
  ];
  const members: Person[] = [];
  for (const [index, spec] of memberSpecs.entries()) {
    const person = await writer.insert(
      Person,
      "people",
      account(spec.ra, spec.name, Role.MEMBER, `(11) 90000-02${index}0`),
    );
    await writer.insert(
      MemberProfile,
      "member_profiles",
      approvedProfile(person, Role.MEMBER, spec.department, index + 3, spec.fn),
    );
    members.push(person);
  }

  const inactive = await writer.insert(Person, "people", {
    ...account("seed-membro-inativo", "Igor Ex-Membro", Role.MEMBER, "(11) 90000-0300"),
    accessEnabled: false,
  });
  await writer.insert(MemberProfile, "member_profiles", {
    ...approvedProfile(inactive, Role.MEMBER, 2, 6, "Monitor"),
    status: MemberStatus.INACTIVE,
    exitDate: day(-30),
    exitReason: "Concluiu a graduação",
    exitNote: "Saiu em bons termos; pode voltar como convidado.",
    deactivatedAt: at(day(-30), "18:00"),
    deactivatedById: coordinator.id,
  });

  const pending = await writer.insert(Person, "people", {
    ...account("seed-membro-pendente", "Paula Pendente", null, "(11) 90000-0400"),
    accessEnabled: false,
  });
  await writer.insert(MemberProfile, "member_profiles", {
    personId: pending.id,
    registrationStatus: MemberRegistrationStatus.PENDING,
    requestedRole: Role.MEMBER,
    cpf: cpfFrom(7),
    address: "Avenida Brasil, 500",
    city: "Santo André",
    state: "SP",
    institutionalEmail: `seed-membro-pendente@aluno.${DEV_SEED_EMAIL_DOMAIN}`,
    course: "Ciência da Computação",
    semester: 2,
    className: "CC-2025-M",
    departmentId: departments[0].id,
    volunteerTermUrl: "https://drive.google.com/file/d/seed-termo-pendente/view",
    submittedAt: at(day(-2), "20:15"),
  });

  const rejected = await writer.insert(Person, "people", {
    ...account("seed-membro-recusado", "Rafael Recusado", null, "(11) 90000-0500"),
    accessEnabled: false,
  });
  await writer.insert(MemberProfile, "member_profiles", {
    personId: rejected.id,
    registrationStatus: MemberRegistrationStatus.REJECTED,
    requestedRole: Role.MEMBER,
    cpf: cpfFrom(8),
    city: "São Paulo",
    state: "SP",
    course: "Engenharia",
    semester: 1,
    departmentId: departments[1].id,
    submittedAt: at(day(-20), "11:00"),
    reviewedAt: at(day(-18), "09:30"),
    reviewedById: coordinator.id,
    reviewNote: "Termo de voluntariado não enviado.",
  });

  await writer.insert(Invite, "invites", {
    type: InviteType.ACCESS,
    role: Role.MEMBER,
    tokenHash: randomTokenHash(),
    expiresAt: at(day(5), "23:59"),
    createdById: coordinator.id,
  });
  await writer.insert(Invite, "invites", {
    type: InviteType.ACCESS,
    role: Role.MEMBER,
    personId: pending.id,
    tokenHash: randomTokenHash(),
    expiresAt: at(day(3), "23:59"),
    usedAt: at(day(-2), "20:15"),
    createdById: coordinator.id,
  });
  await writer.insert(Invite, "invites", {
    type: InviteType.ACCESS,
    role: Role.DIRECTOR,
    tokenHash: randomTokenHash(),
    expiresAt: at(day(2), "23:59"),
    revokedAt: at(day(-1), "08:00"),
    createdById: superadmin.id,
  });

  return { superadmin, coordinator, directors, members, pending };
}

interface Catalog {
  basic: Course;
  internet: Course;
  spreadsheets: Course;
  plans: Map<string, LessonPlan[]>;
}

async function seedCatalog(ctx: SeedContext, staff: Staff): Promise<Catalog> {
  const { writer, now } = ctx;
  const author = staff.coordinator.id;

  const planSpecs: Record<
    string,
    Array<{ title: string; objective: string; contents: string[] }>
  > = {
    basic: [
      {
        title: "Conhecendo o computador",
        objective: "Identificar as partes do computador e ligar e desligar com segurança.",
        contents: ["Partes do computador", "Ligar e desligar", "Uso do mouse"],
      },
      {
        title: "Teclado e digitação",
        objective: "Digitar textos curtos usando letras, acentos e números.",
        contents: ["Teclas principais", "Acentuação", "Exercício de digitação"],
      },
      {
        title: "Pastas e arquivos",
        objective: "Criar, renomear e encontrar arquivos e pastas.",
        contents: ["O que é um arquivo", "Criar pastas", "Buscar arquivos"],
      },
      {
        title: "Primeiros passos na internet",
        objective: "Abrir o navegador e acessar um site pelo endereço.",
        contents: ["Navegador", "Endereço de site", "Voltar e avançar"],
      },
    ],
    internet: [
      {
        title: "Buscando informações",
        objective: "Fazer buscas e avaliar se um site é confiável.",
        contents: ["Mecanismos de busca", "Palavras-chave", "Sites confiáveis"],
      },
      {
        title: "E-mail no dia a dia",
        objective: "Enviar, responder e anexar arquivos em e-mails.",
        contents: ["Criar conta", "Enviar e responder", "Anexos"],
      },
      {
        title: "Golpes e senhas seguras",
        objective: "Reconhecer golpes comuns e criar senhas fortes.",
        contents: ["Golpes por mensagem", "Senhas fortes", "Verificação em duas etapas"],
      },
      {
        title: "Serviços públicos online",
        objective: "Acessar serviços do gov.br com autonomia.",
        contents: ["Conta gov.br", "Carteira digital", "Agendamentos"],
      },
    ],
    spreadsheets: [
      {
        title: "Introdução às planilhas",
        objective: "Entender linhas, colunas e células.",
        contents: ["Células", "Formatação", "Salvar planilha"],
      },
      {
        title: "Orçamento doméstico",
        objective: "Montar um orçamento mensal com somas.",
        contents: ["Fórmula SOMA", "Categorias de gastos", "Gráfico simples"],
      },
    ],
  };

  const plans = new Map<string, LessonPlan[]>();
  for (const [key, specs] of Object.entries(planSpecs)) {
    const saved: LessonPlan[] = [];
    for (const spec of specs) {
      const plan = await writer.insert(LessonPlan, "lesson_plans", {
        title: spec.title,
        objective: spec.objective,
        expectedDurationMinutes: LESSON_MINUTES,
        materialUrl: "https://drive.google.com/drive/folders/seed-material",
        createdById: author,
      });
      for (const [index, text] of spec.contents.entries()) {
        await writer.insert(LessonPlanContent, "lesson_plan_contents", {
          lessonPlanId: plan.id,
          position: index + 1,
          text,
        });
      }
      saved.push(plan);
    }
    plans.set(key, saved);
  }

  await writer.insert(LessonPlan, "lesson_plans", {
    title: "Uso do CD-ROM",
    objective: "Conteúdo antigo, substituído por armazenamento em nuvem.",
    expectedDurationMinutes: 60,
    createdById: author,
    archive: { archivedAt: now, archivedById: author, archiveReason: "Conteúdo desatualizado" },
  });

  const courseOf = async (
    name: string,
    category: CourseCategory,
    description: string,
    objective: string,
    planKey: string | null,
    archiveReason: string | null = null,
  ): Promise<Course> => {
    const course = await writer.insert(Course, "courses", {
      name,
      category,
      description,
      objective,
      createdById: author,
      archive: {
        archivedAt: archiveReason ? now : null,
        archivedById: archiveReason ? author : null,
        archiveReason,
      },
    });
    for (const [index, plan] of (planKey ? (plans.get(planKey) ?? []) : []).entries()) {
      await writer.insert(CourseLessonPlan, "course_lesson_plans", {
        courseId: course.id,
        lessonPlanId: plan.id,
        position: index + 1,
      });
    }
    return course;
  };

  const basic = await courseOf(
    "Informática Básica",
    CourseCategory.BASIC,
    "Primeiro contato com o computador para quem nunca usou.",
    "Usar o computador com autonomia nas tarefas do dia a dia.",
    "basic",
  );
  const internet = await courseOf(
    "Internet e Segurança Digital",
    CourseCategory.INTERMEDIATE,
    "Navegar, se comunicar e se proteger na internet.",
    "Usar serviços online com segurança.",
    "internet",
  );
  const spreadsheets = await courseOf(
    "Planilhas para o Dia a Dia",
    CourseCategory.ADVANCED,
    "Planilhas eletrônicas aplicadas ao orçamento doméstico.",
    "Organizar gastos e contas em uma planilha.",
    "spreadsheets",
  );
  await courseOf(
    "Redes Sociais (2023)",
    CourseCategory.BASIC,
    "Turma piloto de redes sociais.",
    "Criar e usar um perfil em rede social.",
    null,
    "Substituído por Internet e Segurança Digital",
  );

  await writer.insert(CoursePrerequisite, "course_prerequisites", {
    courseId: internet.id,
    prerequisiteId: basic.id,
  });
  await writer.insert(CoursePrerequisite, "course_prerequisites", {
    courseId: spreadsheets.id,
    prerequisiteId: basic.id,
  });

  return { basic, internet, spreadsheets, plans };
}

async function seedStudents(ctx: SeedContext, staff: Staff): Promise<Person[]> {
  const { writer, now } = ctx;
  const students: Person[] = [];
  const needs: AccessibilityNeed[][] = [
    [AccessibilityNeed.VISUAL],
    [AccessibilityNeed.HEARING],
    [AccessibilityNeed.MOTOR, AccessibilityNeed.VISUAL],
  ];

  for (const [index, name] of STUDENT_NAMES.entries()) {
    const person = await writer.insert(Person, "people", {
      name,
      role: null,
      accessEnabled: false,
      birthDate: `${1945 + (index % 20)}-${String((index % 12) + 1).padStart(2, "0")}-${String((index % 27) + 1).padStart(2, "0")}`,
      phone: `(11) 98${100 + index}-${2000 + index * 37}`,
    });
    const need = index % 6 === 0 ? needs[(index / 6) % needs.length] : [];
    await writer.insert(StudentProfile, "student_profiles", {
      personId: person.id,
      education: EDUCATION_LEVELS[index % EDUCATION_LEVELS.length],
      hasSmartphone: index % 4 !== 0,
      hasComputer: index % 3 === 0,
      howFoundUs: HOW_FOUND_US[index % HOW_FOUND_US.length],
      emergencyContactName: `Familiar de ${name.split(" ")[0]}`,
      emergencyContactPhone: `(11) 97000-${String(1000 + index).slice(-4)}`,
      accessibilityNeeds: need,
      supportResource: need.length > 0 ? "Material com fonte ampliada" : null,
      classNeeds: need.length > 0 ? "Sentar nas primeiras fileiras" : null,
      createdById: staff.coordinator.id,
      archive:
        index === STUDENT_NAMES.length - 1
          ? {
              archivedAt: now,
              archivedById: staff.coordinator.id,
              archiveReason: "Mudou de cidade",
            }
          : { archivedAt: null, archivedById: null, archiveReason: null },
    });
    students.push(person);
  }

  return students;
}

interface LessonSpec {
  offset: number;
  planIndex: number | null;
  title?: string;
  status: LessonStatus;
  rescheduledFrom?: number;
}

interface ClassSeed {
  schoolClass: SchoolClass;
  lessons: Lesson[];
  enrollments: Array<{ enrollment: Enrollment; activeUntil: string | null }>;
  teacher: Person;
  monitor: Person;
}

async function seedClass(
  ctx: SeedContext,
  staff: Staff,
  input: {
    edition: Edition;
    course: Course;
    plans: LessonPlan[];
    code: string;
    name: string;
    status: ClassStatus;
    startOffset: number;
    endOffset: number;
    capacity: number;
    location: string;
    lessons: LessonSpec[];
    students: Array<{ person: Person; status: EnrollmentStatus; changedOffset?: number }>;
    teacher: Person;
    monitor: Person;
  },
): Promise<ClassSeed> {
  const { writer, day, at } = ctx;
  const author = staff.coordinator.id;

  const schoolClass = await writer.insert(SchoolClass, "classes", {
    code: input.code,
    name: input.name,
    courseId: input.course.id,
    editionId: input.edition.id,
    startDate: day(input.startOffset),
    endDate: day(input.endOffset),
    location: input.location,
    capacity: input.capacity,
    status: input.status,
    createdById: author,
  });

  const enrolledDate = day(input.startOffset - 10);
  const enrollments: ClassSeed["enrollments"] = [];
  for (const spec of input.students) {
    const changed =
      spec.changedOffset !== undefined
        ? day(spec.changedOffset)
        : spec.status === EnrollmentStatus.COMPLETED
          ? day(input.endOffset)
          : enrolledDate;
    const enrollment = await writer.insert(Enrollment, "enrollments", {
      classId: schoolClass.id,
      studentId: spec.person.id,
      status: spec.status,
      enrolledAt: at(enrolledDate, "10:00"),
      statusChangedAt: changed,
      statusReason:
        spec.status === EnrollmentStatus.DROPPED ? "Problemas de saúde na família" : null,
      createdById: author,
    });
    enrollments.push({
      enrollment,
      activeUntil: spec.status === EnrollmentStatus.DROPPED ? changed : null,
    });
  }

  const lessons: Lesson[] = [];
  for (const [index, spec] of input.lessons.entries()) {
    const plan = spec.planIndex !== null ? input.plans[spec.planIndex] : null;
    const cancelled = spec.status === LessonStatus.CANCELLED;
    const lesson = await writer.insert(Lesson, "lessons", {
      classId: schoolClass.id,
      lessonPlanId: plan?.id ?? null,
      sequenceOrder: plan ? spec.planIndex! + 1 : null,
      title: plan?.title ?? spec.title ?? `Aula ${index + 1}`,
      objective: plan?.objective ?? null,
      date: day(spec.offset),
      startTime: LESSON_START,
      endTime: LESSON_END,
      location: input.location,
      expectedStudents: input.capacity,
      expectedMonitors: 1,
      subject: plan?.title ?? spec.title ?? null,
      postNotes:
        spec.status === LessonStatus.DONE
          ? "Turma participativa; revisar o conteúdo na próxima aula."
          : null,
      status: spec.status,
      cancelReason: cancelled ? "Laboratório sem energia elétrica" : null,
      cancelledAt: cancelled ? at(day(spec.offset - 1), "17:00") : null,
      cancelledById: cancelled ? author : null,
      originalDate: spec.rescheduledFrom !== undefined ? day(spec.rescheduledFrom) : null,
      rescheduleReason: spec.rescheduledFrom !== undefined ? "Feriado municipal" : null,
      rescheduleNote: spec.rescheduledFrom !== undefined ? "Avisar os alunos pelo grupo." : null,
      createdById: author,
    });
    lessons.push(lesson);
  }

  return { schoolClass, lessons, enrollments, teacher: input.teacher, monitor: input.monitor };
}

async function seedHourReview(ctx: SeedContext, entry: HourEntry): Promise<void> {
  const { writer } = ctx;
  await writer.insert(HourEntryEvent, "hour_entry_events", {
    hourEntryId: entry.id,
    type: HourEntryEventType.CREATED,
    actorId: entry.createdById,
    fromStatus: null,
    toStatus: HourEntryStatus.PENDING,
    fromMinutes: null,
    toMinutes: entry.declaredMinutes,
    note: null,
  });
  if (entry.status === HourEntryStatus.PENDING) return;

  const typeOf: Record<Exclude<HourEntryStatus, HourEntryStatus.PENDING>, HourEntryEventType> = {
    [HourEntryStatus.APPROVED]: HourEntryEventType.APPROVED,
    [HourEntryStatus.ADJUSTED]: HourEntryEventType.ADJUSTED,
    [HourEntryStatus.REJECTED]: HourEntryEventType.REJECTED,
  };
  await writer.insert(HourEntryEvent, "hour_entry_events", {
    hourEntryId: entry.id,
    type: typeOf[entry.status],
    actorId: entry.reviewedById!,
    fromStatus: HourEntryStatus.PENDING,
    toStatus: entry.status,
    fromMinutes: entry.declaredMinutes,
    toMinutes: entry.validatedMinutes,
    note: entry.reviewNote,
  });
}

function reviewOf(
  ctx: SeedContext,
  status: HourEntryStatus,
  declaredMinutes: number,
  reviewer: Person,
  reviewDate: string,
): Pick<HourEntry, "status" | "validatedMinutes" | "reviewNote" | "reviewedById" | "reviewedAt"> {
  switch (status) {
    case HourEntryStatus.PENDING:
      return {
        status,
        validatedMinutes: null,
        reviewNote: null,
        reviewedById: null,
        reviewedAt: null,
      };
    case HourEntryStatus.APPROVED:
      return {
        status,
        validatedMinutes: declaredMinutes,
        reviewNote: null,
        reviewedById: reviewer.id,
        reviewedAt: ctx.at(reviewDate, "10:00"),
      };
    case HourEntryStatus.ADJUSTED:
      return {
        status,
        validatedMinutes: declaredMinutes - 60,
        reviewNote: "Ajustado para a duração registrada na ata.",
        reviewedById: reviewer.id,
        reviewedAt: ctx.at(reviewDate, "10:00"),
      };
    case HourEntryStatus.REJECTED:
      return {
        status,
        validatedMinutes: 0,
        reviewNote: "Atividade fora do escopo do projeto.",
        reviewedById: reviewer.id,
        reviewedAt: ctx.at(reviewDate, "10:00"),
      };
  }
}

async function seedLessonActivity(ctx: SeedContext, staff: Staff, seed: ClassSeed): Promise<void> {
  const { writer, day, at, today } = ctx;
  const coordinator = staff.coordinator;
  let studentCorrectionDone = false;
  let studentJustificationDone = false;

  for (const [lessonIndex, lesson] of seed.lessons.entries()) {
    const reviewedAt = at(addCalendarDays(lesson.date, -7), "12:00");

    if (lesson.status === LessonStatus.CANCELLED) {
      await writer.insert(LessonAssignment, "lesson_assignments", {
        lessonId: lesson.id,
        personId: seed.teacher.id,
        role: AssignmentRole.TEACHER,
        status: AssignmentStatus.CANCELLED,
        source: AssignmentSource.DIRECT,
        statusReason: AssignmentStatusReason.LESSON_CANCELLED,
        createdById: coordinator.id,
        reviewedById: coordinator.id,
        reviewedAt,
        cancelledById: coordinator.id,
        cancelledAt: lesson.cancelledAt,
      });
      continue;
    }

    const isPast = lesson.date < today;
    const teacherPending =
      !isPast && lesson.status === LessonStatus.PLANNED && lessonIndex === seed.lessons.length - 1;

    const teacherAssignment = await writer.insert(LessonAssignment, "lesson_assignments", {
      lessonId: lesson.id,
      personId: seed.teacher.id,
      role: AssignmentRole.TEACHER,
      status: teacherPending ? AssignmentStatus.PENDING : AssignmentStatus.CONFIRMED,
      source: AssignmentSource.DIRECT,
      createdById: coordinator.id,
      reviewedById: teacherPending ? null : coordinator.id,
      reviewedAt: teacherPending ? null : reviewedAt,
    });

    if (!isPast) {
      const monitorStatus =
        lessonIndex % 2 === 0 ? AssignmentStatus.PENDING : AssignmentStatus.DECLINED;
      await writer.insert(LessonAssignment, "lesson_assignments", {
        lessonId: lesson.id,
        personId: seed.monitor.id,
        role: AssignmentRole.MONITOR,
        status: monitorStatus,
        source: AssignmentSource.APPLICATION,
        note: "Tenho disponibilidade nesse horário.",
        createdById: seed.monitor.id,
        reviewedById: monitorStatus === AssignmentStatus.DECLINED ? coordinator.id : null,
        reviewedAt: monitorStatus === AssignmentStatus.DECLINED ? at(day(-1), "09:00") : null,
      });
      continue;
    }

    const monitorAssignment = await writer.insert(LessonAssignment, "lesson_assignments", {
      lessonId: lesson.id,
      personId: seed.monitor.id,
      role: AssignmentRole.MONITOR,
      status: AssignmentStatus.CONFIRMED,
      source: AssignmentSource.APPLICATION,
      createdById: seed.monitor.id,
      reviewedById: coordinator.id,
      reviewedAt,
    });

    if (lessonIndex === 0) {
      const expiredApplicant = staff.members.find(
        (member) => member.id !== seed.teacher.id && member.id !== seed.monitor.id,
      );
      if (expiredApplicant) {
        await writer.insert(LessonAssignment, "lesson_assignments", {
          lessonId: lesson.id,
          personId: expiredApplicant.id,
          role: AssignmentRole.MONITOR,
          status: AssignmentStatus.EXPIRED,
          source: AssignmentSource.APPLICATION,
          createdById: expiredApplicant.id,
        });
      }
    }

    const signedAt = at(lesson.date, LESSON_END);
    const classCompleted = seed.schoolClass.status === ClassStatus.COMPLETED;

    for (const [role, assignment] of [
      ["teacher", teacherAssignment],
      ["monitor", monitorAssignment],
    ] as const) {
      const absent = role === "monitor" && lessonIndex === 2;
      let hourEntryId: string | null = null;
      if (!absent) {
        const review = reviewOf(
          ctx,
          classCompleted ? HourEntryStatus.APPROVED : HourEntryStatus.PENDING,
          LESSON_MINUTES,
          coordinator,
          addCalendarDays(lesson.date, 3),
        );
        const entry = await writer.insert(HourEntry, "hour_entries", {
          personId: assignment.personId,
          activity: lesson.title,
          category: HourEntryCategory.LESSON,
          date: lesson.date,
          declaredMinutes: LESSON_MINUTES,
          origin: HourEntryOrigin.ATTENDANCE,
          createdById: coordinator.id,
          classId: seed.schoolClass.id,
          lessonId: lesson.id,
          ...review,
        });
        await seedHourReview(ctx, entry);
        hourEntryId = entry.id;
      }

      const attendance = await writer.insert(MemberAttendance, "member_attendance", {
        assignmentId: assignment.id,
        lessonId: lesson.id,
        personId: assignment.personId,
        status: absent ? MemberAttendanceStatus.ABSENT : MemberAttendanceStatus.PRESENT,
        confirmedById: coordinator.id,
        confirmedAt: signedAt,
        hourEntryId,
        justificationReason: absent ? AbsenceJustificationReason.HEALTH : null,
        justificationNote: absent ? "Atestado médico entregue." : null,
        justifiedById: absent ? coordinator.id : null,
        justifiedAt: absent ? at(addCalendarDays(lesson.date, 1), "09:00") : null,
      });

      if (role === "monitor" && lessonIndex === 1) {
        await writer.insert(MemberAttendanceCorrection, "member_attendance_corrections", {
          memberAttendanceId: attendance.id,
          fromStatus: MemberAttendanceStatus.ABSENT,
          toStatus: MemberAttendanceStatus.PRESENT,
          reason: "Chegou atrasado; presença confirmada pelo professor.",
          correctedById: coordinator.id,
        });
      }
    }

    for (const [studentIndex, { enrollment, activeUntil }] of seed.enrollments.entries()) {
      if (activeUntil !== null && lesson.date > activeUntil) continue;
      const absent = (studentIndex + lessonIndex) % 5 === 0;
      const justify = absent && !studentJustificationDone;
      const attendance = await writer.insert(StudentAttendance, "student_attendance", {
        lessonId: lesson.id,
        enrollmentId: enrollment.id,
        status: absent ? StudentAttendanceStatus.ABSENT : StudentAttendanceStatus.PRESENT,
        signedById: seed.teacher.id,
        signedAt,
        justificationReason: justify ? AbsenceJustificationReason.OTHER : null,
        justificationNote: justify ? "Consulta médica do neto." : null,
        justifiedById: justify ? coordinator.id : null,
        justifiedAt: justify ? at(addCalendarDays(lesson.date, 2), "10:00") : null,
      });
      if (justify) studentJustificationDone = true;

      if (!absent && !studentCorrectionDone) {
        await writer.insert(AttendanceCorrection, "attendance_corrections", {
          studentAttendanceId: attendance.id,
          fromStatus: StudentAttendanceStatus.ABSENT,
          toStatus: StudentAttendanceStatus.PRESENT,
          reason: "Aluno chegou depois da chamada.",
          correctedById: seed.teacher.id,
        });
        studentCorrectionDone = true;
      }
    }
  }
}

async function seedManualHours(ctx: SeedContext, staff: Staff): Promise<void> {
  const { writer, day } = ctx;
  const people = [...staff.members, staff.directors[0]];
  const specs = [
    {
      status: HourEntryStatus.PENDING,
      category: HourEntryCategory.PLANNING,
      activity: "Preparação da aula de e-mail",
      minutes: 90,
      offset: -3,
    },
    {
      status: HourEntryStatus.APPROVED,
      category: HourEntryCategory.MEETING,
      activity: "Reunião geral do projeto",
      minutes: 60,
      offset: -20,
    },
    {
      status: HourEntryStatus.ADJUSTED,
      category: HourEntryCategory.EVENT,
      activity: "Feira de inclusão digital",
      minutes: 240,
      offset: -40,
    },
    {
      status: HourEntryStatus.REJECTED,
      category: HourEntryCategory.OTHER,
      activity: "Curso online pessoal",
      minutes: 120,
      offset: -50,
    },
  ];

  for (const [personIndex, person] of people.entries()) {
    for (const spec of specs) {
      const date = day(spec.offset - personIndex);
      const entry = await writer.insert(HourEntry, "hour_entries", {
        personId: person.id,
        activity: spec.activity,
        category: spec.category,
        date,
        declaredMinutes: spec.minutes,
        notes: spec.status === HourEntryStatus.PENDING ? "Slides e roteiro de exercícios." : null,
        origin: HourEntryOrigin.MANUAL,
        createdById: person.id,
        ...reviewOf(ctx, spec.status, spec.minutes, staff.coordinator, addCalendarDays(date, 2)),
      });
      await seedHourReview(ctx, entry);
    }
  }

  const onBehalf = await writer.insert(HourEntry, "hour_entries", {
    personId: staff.members[0].id,
    activity: "Suporte na matrícula presencial",
    category: HourEntryCategory.SUPPORT,
    date: day(-6),
    declaredMinutes: 180,
    notes: "Lançado pela coordenação a pedido do membro.",
    origin: HourEntryOrigin.ON_BEHALF,
    createdById: staff.coordinator.id,
    ...reviewOf(ctx, HourEntryStatus.APPROVED, 180, staff.coordinator, day(-5)),
  });
  await seedHourReview(ctx, onBehalf);

  await writer.insert(HourCategoryNote, "hour_category_notes", {
    personId: staff.members[0].id,
    category: HourEntryCategory.PLANNING,
    note: "Planejamento limitado a 2h por aula, combinado com a coordenação.",
    updatedById: staff.coordinator.id,
  });
}

function editionNameOf(today: string): string {
  const [year, month] = today.split("-").map(Number);
  return `${year}.${month <= 6 ? 1 : 2}`;
}

export async function seedDevData(
  ds: DataSource,
  options: DevSeedOptions = {},
): Promise<DevSeedResult> {
  if (process.env.NODE_ENV === "production") {
    throw new Error("The development seed refuses to run with NODE_ENV=production.");
  }

  const now = options.now ?? new Date();
  const today = todayInAppTimeZone(now);
  const password = options.password ?? process.env.DEV_SEED_PASSWORD ?? DEV_SEED_DEFAULT_PASSWORD;

  return ds.transaction(async (manager) => {
    const marker = await manager.findOne(Person, {
      where: { ra: DEV_SEED_MARKER_RA },
      withDeleted: true,
    });
    if (marker !== null) {
      return { skipped: true, counts: {}, accounts: [] };
    }

    const writer = new SeedWriter(manager);
    const ctx: SeedContext = {
      writer,
      today,
      now,
      day: (offset) => addCalendarDays(today, offset),
      at: (date, time) => new Date(`${date}T${time}:00-03:00`),
    };

    const passwordHash = await hash(password, ARGON2_OPTIONS);
    const staff = await seedStaff(ctx, passwordHash);
    const catalog = await seedCatalog(ctx, staff);
    const students = await seedStudents(ctx, staff);
    const edition = await writer.findOrCreate(
      Edition,
      "editions",
      "editions",
      editionNameOf(today),
    );
    const [teacherA, teacherB, teacherC] = [staff.directors[0], staff.members[0], staff.members[1]];
    const [monitorA, monitorB] = [staff.members[1], staff.members[2]];

    const completed = await seedClass(ctx, staff, {
      edition,
      course: catalog.basic,
      plans: catalog.plans.get("basic")!,
      code: "SEED-INF-01",
      name: "Informática Básica — manhã",
      status: ClassStatus.COMPLETED,
      startOffset: -100,
      endOffset: -70,
      capacity: 10,
      location: "Laboratório 1",
      lessons: [-100, -93, -86, -79].map((offset, index) => ({
        offset,
        planIndex: index,
        status: LessonStatus.DONE,
      })),
      students: students.slice(0, 10).map((person, index) => ({
        person,
        status: index < 8 ? EnrollmentStatus.COMPLETED : EnrollmentStatus.DROPPED,
        changedOffset: index < 8 ? undefined : -90,
      })),
      teacher: teacherA,
      monitor: monitorA,
    });

    const inProgress = await seedClass(ctx, staff, {
      edition,
      course: catalog.internet,
      plans: catalog.plans.get("internet")!,
      code: "SEED-NET-01",
      name: "Internet e Segurança — tarde",
      status: ClassStatus.IN_PROGRESS,
      startOffset: -35,
      endOffset: 35,
      capacity: 12,
      location: "Laboratório 2",
      lessons: [
        { offset: -35, planIndex: 0, status: LessonStatus.DONE },
        { offset: -28, planIndex: 1, status: LessonStatus.DONE },
        { offset: -21, planIndex: 2, status: LessonStatus.DONE },
        { offset: -14, planIndex: 3, status: LessonStatus.CANCELLED },
        { offset: -7, planIndex: null, title: "Revisão e exercícios", status: LessonStatus.DONE },
        {
          offset: 7,
          planIndex: null,
          title: "Golpes por aplicativo de mensagem",
          status: LessonStatus.CONFIRMED,
        },
        {
          offset: 16,
          planIndex: null,
          title: "Serviços públicos online — prática",
          status: LessonStatus.PLANNED,
          rescheduledFrom: 14,
        },
        {
          offset: 28,
          planIndex: null,
          title: "Encerramento e certificados",
          status: LessonStatus.PLANNED,
        },
      ],
      students: students.slice(8, 20).map((person, index) => ({
        person,
        status: index === 11 ? EnrollmentStatus.DROPPED : EnrollmentStatus.ACTIVE,
        changedOffset: index === 11 ? -18 : undefined,
      })),
      teacher: teacherB,
      monitor: monitorB,
    });

    const planned = await seedClass(ctx, staff, {
      edition,
      course: catalog.spreadsheets,
      plans: catalog.plans.get("spreadsheets")!,
      code: "SEED-PLA-01",
      name: "Planilhas — noite",
      status: ClassStatus.PLANNED,
      startOffset: 42,
      endOffset: 80,
      capacity: 10,
      location: "Sala 3",
      lessons: [
        { offset: 42, planIndex: 0, status: LessonStatus.PLANNED },
        { offset: 49, planIndex: 1, status: LessonStatus.PLANNED },
      ],
      students: [...students.slice(0, 6), students[21], students[22]].map((person) => ({
        person,
        status: EnrollmentStatus.ACTIVE,
      })),
      teacher: teacherC,
      monitor: monitorB,
    });

    for (const seed of [completed, inProgress, planned]) {
      await seedLessonActivity(ctx, staff, seed);
    }
    await seedManualHours(ctx, staff);

    const accounts: DevSeedAccount[] = [
      staff.superadmin,
      staff.coordinator,
      ...staff.directors,
      ...staff.members,
    ].map((person) => ({ role: person.role!, ra: person.ra!, email: person.email! }));

    return { skipped: false, counts: writer.counts, accounts };
  });
}

export function describeTarget(env: NodeJS.ProcessEnv = process.env): string {
  if (env.DATABASE_URL) {
    try {
      const url = new URL(env.DATABASE_URL);
      return `${url.hostname}${url.pathname}`;
    } catch {
      return "DATABASE_URL";
    }
  }
  return `${env.DB_HOST ?? "localhost"}:${env.DB_PORT ?? 5432}/${env.DB_DATABASE ?? ""}`;
}

async function confirmManualRun(target: string): Promise<boolean> {
  if (process.argv.includes("--yes") || process.argv.includes("-y")) return true;

  if (!process.stdin.isTTY) {
    console.error(
      "[seed:dev] Run it from a terminal to confirm, or pass --yes (yarn seed:dev --yes).",
    );
    return false;
  }

  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await prompt.question(
      `[seed:dev] Add development data to ${target}? Nothing is deleted. (y/N) `,
    );
    return ["y", "yes", "s", "sim"].includes(answer.trim().toLowerCase());
  } finally {
    prompt.close();
  }
}

async function run(): Promise<void> {
  if (process.env.NODE_ENV === "production") {
    throw new Error("The development seed refuses to run with NODE_ENV=production.");
  }

  const target = describeTarget();
  if (!(await confirmManualRun(target))) {
    console.log("[seed:dev] Cancelled — nothing was written.");
    return;
  }

  const ds = AppDataSource;
  await ds.initialize();

  try {
    const result = await seedDevData(ds);
    if (result.skipped) {
      console.log(`[seed:dev] Person with RA "${DEV_SEED_MARKER_RA}" already exists — skipping.`);
      return;
    }
    console.log("[seed:dev] Rows created:");
    console.table(result.counts);
    console.log(
      `[seed:dev] Accounts (password: ${process.env.DEV_SEED_PASSWORD ? "DEV_SEED_PASSWORD" : DEV_SEED_DEFAULT_PASSWORD}):`,
    );
    console.table(result.accounts);
  } finally {
    await ds.destroy();
  }
}

if (require.main === module) {
  run().catch((err: unknown) => {
    console.error("[seed:dev] Fatal error:", err);
    process.exit(1);
  });
}
