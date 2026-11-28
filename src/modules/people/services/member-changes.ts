import { UpdateMemberDto } from "../dto/update-member.dto";
import { UpdateMyProfileDto } from "../dto/update-my-profile.dto";
import { MemberProfile } from "../entities/member-profile.entity";
import { Person } from "../entities/person.entity";

/**
 * What an edit of a member changed. The raw values stay here: the audit event only gets the
 * allow-listed ones (member-audit.ts), and `fields` names every changed field.
 */
export interface MemberChanges {
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  fields: string[];
}

export interface AppliedMemberEdit {
  changes: MemberChanges;
  personChanged: boolean;
  profileChanged: boolean;
}

/**
 * What the member edits in her own data (GUS-176): the nine fields of "Meu perfil", named as the
 * editor of PATCH /members/:id names them (the personal e-mail is `email` there).
 */
export type OwnMemberEdit = Pick<
  UpdateMemberDto,
  | "email"
  | "phone"
  | "address"
  | "city"
  | "state"
  | "institutionalEmail"
  | "course"
  | "semester"
  | "className"
>;

/**
 * Applies PATCH /members/:id onto the Person and the MemberProfile of the member (and, through
 * toOwnMemberEdit, PATCH /members/me): each field that was sent (not undefined) and differs from
 * the stored value is copied, with its old and new values. The body, the entities and the member
 * record use the same names. Every field is applied: the list is evaluated whole, never
 * short-circuited, or a change after the first one would be lost. The caller saves only the entity
 * that changed.
 */
export function applyMemberEdit(
  person: Person,
  profile: MemberProfile,
  dto: UpdateMemberDto,
): AppliedMemberEdit {
  const changes: MemberChanges = { before: {}, after: {}, fields: [] };
  const personChanged = [
    applyChange(person, "name", dto.name, changes),
    applyChange(person, "ra", dto.ra, changes),
    applyChange(person, "email", dto.email, changes),
    applyChange(person, "birthDate", dto.birthDate, changes),
    applyChange(person, "phone", dto.phone, changes),
  ].includes(true);
  const profileChanged = [
    applyChange(profile, "cpf", dto.cpf, changes),
    applyChange(profile, "address", dto.address, changes),
    applyChange(profile, "city", dto.city, changes),
    applyChange(profile, "state", dto.state, changes),
    applyChange(profile, "institutionalEmail", dto.institutionalEmail, changes),
    applyChange(profile, "course", dto.course, changes),
    applyChange(profile, "semester", dto.semester, changes),
    applyChange(profile, "className", dto.className, changes),
    applyChange(profile, "departmentId", dto.departmentId, changes),
    applyChange(profile, "mainFunction", dto.mainFunction, changes),
    applyChange(profile, "joinedAt", dto.joinedAt, changes),
    applyChange(profile, "volunteerTermUrl", dto.volunteerTermUrl, changes),
  ].includes(true);
  return { changes, personChanged, profileChanged };
}

/**
 * Projects the body of PATCH /members/me onto the nine fields of the own edit, for applyMemberEdit.
 * `personalEmail` becomes `email`; an omitted field stays undefined, so the stored value is kept.
 *
 * The second barrier: the global ValidationPipe already drops every key outside UpdateMyProfileDto
 * (whitelist), and this literal names the nine fields one by one, so even a body that got through
 * without the whitelist never takes a department, a function, a join date, a CPF, the name, the RA
 * nor the access to the entity.
 */
export function toOwnMemberEdit(dto: UpdateMyProfileDto): OwnMemberEdit {
  return {
    email: dto.personalEmail,
    phone: dto.phone,
    address: dto.address,
    city: dto.city,
    state: dto.state,
    institutionalEmail: dto.institutionalEmail,
    course: dto.course,
    semester: dto.semester,
    className: dto.className,
  };
}

/** Copies `next` into `entity[field]` when it was sent and differs, recording the change. */
function applyChange<T extends object, K extends keyof T & string>(
  entity: T,
  field: K,
  next: T[K] | undefined,
  changes: MemberChanges,
): boolean {
  if (next === undefined || next === entity[field]) return false;
  changes.before[field] = entity[field];
  changes.after[field] = next;
  changes.fields.push(field);
  entity[field] = next;
  return true;
}
