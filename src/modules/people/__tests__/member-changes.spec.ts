import "reflect-metadata";
import { plainToInstance } from "class-transformer";
import { Role } from "@shared/enums/role.enum";
import { UpdateMemberDto } from "../dto/update-member.dto";
import { UpdateMyProfileDto } from "../dto/update-my-profile.dto";
import { MemberProfile } from "../entities/member-profile.entity";
import { Person } from "../entities/person.entity";
import { MemberRegistrationStatus } from "../enums/member-registration-status.enum";
import { MemberStatus } from "../enums/member-status.enum";
import { applyMemberEdit, OwnMemberEdit, toOwnMemberEdit } from "../services/member-changes";

const PERSON_ID = "01999a3e-7c1b-7000-8000-000000000001";
const DEPARTMENT_ID = "01999a3e-1111-7000-8000-000000000001";
const OTHER_DEPARTMENT_ID = "01999a3e-1111-7000-8000-000000000002";

const OWN_EDIT_FIELDS: Array<keyof OwnMemberEdit> = [
  "email",
  "phone",
  "address",
  "city",
  "state",
  "institutionalEmail",
  "course",
  "semester",
  "className",
];

function buildPerson(): Person {
  return Object.assign(new Person(), {
    id: PERSON_ID,
    name: "Ana Torres",
    email: "ana.torres@example.com",
    ra: "a2210001",
    role: Role.MEMBER,
    accessEnabled: true,
    birthDate: "1999-07-22",
    phone: "11981813030",
  });
}

function buildProfile(): MemberProfile {
  return Object.assign(new MemberProfile(), {
    personId: PERSON_ID,
    registrationStatus: MemberRegistrationStatus.APPROVED,
    cpf: "52998224725",
    address: "Rua das Acácias, 120, apto 42",
    city: "São Paulo",
    state: "SP",
    institutionalEmail: "ana.torres@example.edu",
    course: "Sistemas de Informação",
    semester: 7,
    className: "SI-2024-N",
    departmentId: DEPARTMENT_ID,
    mainFunction: "Monitora de informática",
    joinedAt: "2026-03-01",
    volunteerTermUrl: "https://drive.google.com/file/d/exemplo/view",
    status: MemberStatus.ACTIVE,
  });
}

/** The DTO as the ValidationPipe builds it: an instance, with undefined own properties. */
function dtoOf(body: Record<string, unknown>): UpdateMemberDto {
  return plainToInstance(UpdateMemberDto, body);
}

/**
 * The body of PATCH /members/me as plainToInstance builds it: no whitelist here, so a key outside
 * the DTO stays on the instance, as it would if the global ValidationPipe were not there.
 */
function myProfileDtoOf(body: Record<string, unknown>): UpdateMyProfileDto {
  return plainToInstance(UpdateMyProfileDto, body);
}

describe("applyMemberEdit()", () => {
  it("applies every sent field, not only the first one that changes", () => {
    const person = buildPerson();
    const profile = buildProfile();

    const edit = applyMemberEdit(
      person,
      profile,
      dtoOf({
        name: "Ana T.",
        phone: "11999990000",
        course: "Engenharia de Software",
        joinedAt: "2026-02-01",
      }),
    );

    expect(edit.personChanged).toBe(true);
    expect(edit.profileChanged).toBe(true);
    expect(person).toMatchObject({ name: "Ana T.", phone: "11999990000" });
    expect(profile).toMatchObject({ course: "Engenharia de Software", joinedAt: "2026-02-01" });
    expect(edit.changes.fields).toEqual(["name", "phone", "course", "joinedAt"]);
  });

  it("skips undefined and values equal to the stored ones", () => {
    const person = buildPerson();
    const profile = buildProfile();

    const edit = applyMemberEdit(
      person,
      profile,
      dtoOf({ name: "Ana Torres", city: undefined, departmentId: DEPARTMENT_ID }),
    );

    expect(edit).toStrictEqual({
      changes: { before: {}, after: {}, fields: [] },
      personChanged: false,
      profileChanged: false,
    });
    expect(person).toStrictEqual(buildPerson());
    expect(profile).toStrictEqual(buildProfile());
  });

  it("records before, after and the field name of each change, null included", () => {
    const person = buildPerson();
    const profile = buildProfile();

    const edit = applyMemberEdit(
      person,
      profile,
      dtoOf({ address: null, email: "ana@example.org", semester: 8 }),
    );

    expect(edit.personChanged).toBe(true);
    expect(edit.profileChanged).toBe(true);
    expect(edit.changes).toStrictEqual({
      before: {
        email: "ana.torres@example.com",
        address: "Rua das Acácias, 120, apto 42",
        semester: 7,
      },
      after: { email: "ana@example.org", address: null, semester: 8 },
      fields: ["email", "address", "semester"],
    });
    expect(profile.address).toBeNull();
  });

  it("flags only the entity whose field changed", () => {
    const onlyPerson = applyMemberEdit(buildPerson(), buildProfile(), dtoOf({ ra: "a2219999" }));
    expect(onlyPerson).toMatchObject({ personChanged: true, profileChanged: false });

    const onlyProfile = applyMemberEdit(buildPerson(), buildProfile(), dtoOf({ state: "PR" }));
    expect(onlyProfile).toMatchObject({ personChanged: false, profileChanged: true });
  });
});

describe("toOwnMemberEdit()", () => {
  it("maps personalEmail to email, the name the editor uses, and keeps the other eight fields as they are, null included", () => {
    const edit = toOwnMemberEdit(
      myProfileDtoOf({
        personalEmail: "ana@example.org",
        phone: "11999990000",
        address: null,
        city: "Curitiba",
        state: "PR",
        institutionalEmail: "ana@utfpr.edu.br",
        course: "Engenharia de Software",
        semester: 8,
        className: "ES-2025",
      }),
    );

    expect(edit).toStrictEqual({
      email: "ana@example.org",
      phone: "11999990000",
      address: null,
      city: "Curitiba",
      state: "PR",
      institutionalEmail: "ana@utfpr.edu.br",
      course: "Engenharia de Software",
      semester: 8,
      className: "ES-2025",
    });
    expect(edit).not.toHaveProperty("personalEmail");
  });

  it("keeps an omitted field undefined, so applyMemberEdit keeps the stored value", () => {
    const edit = toOwnMemberEdit(myProfileDtoOf({ phone: "11999990000" }));

    expect(edit.phone).toBe("11999990000");
    for (const field of OWN_EDIT_FIELDS.filter((name) => name !== "phone")) {
      expect(edit[field]).toBeUndefined();
    }
    expect(Object.values(toOwnMemberEdit(myProfileDtoOf({}))).every((v) => v === undefined)).toBe(
      true,
    );
  });

  it("never carries a field outside the nine, even when the body brings them and nothing has whitelisted it", () => {
    const dto = myProfileDtoOf({
      phone: "11999990000",
      name: "Outra Pessoa",
      ra: "a2219999",
      cpf: "11144477735",
      birthDate: "1998-01-15",
      email: "outra@example.com",
      departmentId: OTHER_DEPARTMENT_ID,
      mainFunction: "Professora",
      joinedAt: "2026-02-01",
      volunteerTermUrl: "https://drive.google.com/file/d/novo/view",
      role: Role.COORDINATOR,
      accessEnabled: false,
      status: MemberStatus.INACTIVE,
      registrationStatus: MemberRegistrationStatus.PENDING,
      exitDate: "2026-01-01",
    });
    // The instance still has every key: this is what the second barrier has to hold back.
    expect(dto).toHaveProperty("departmentId", OTHER_DEPARTMENT_ID);
    expect(dto).toHaveProperty("role", Role.COORDINATOR);

    const edit = toOwnMemberEdit(dto);

    expect(Object.keys(edit).sort()).toEqual([...OWN_EDIT_FIELDS].sort());
    for (const key of [
      "name",
      "ra",
      "cpf",
      "birthDate",
      "departmentId",
      "mainFunction",
      "joinedAt",
      "volunteerTermUrl",
      "role",
      "accessEnabled",
      "status",
      "registrationStatus",
      "exitDate",
    ]) {
      expect(edit).not.toHaveProperty(key);
    }
    expect(edit.phone).toBe("11999990000");
    // `email` is the editor's name for the personal e-mail; the body of this route says
    // `personalEmail`, so an `email` in it takes nothing.
    expect(edit.email).toBeUndefined();
  });

  it("goes to applyMemberEdit as it is: phone and e-mail land on the Person, address on the profile, and no administrative field of either moves", () => {
    const person = buildPerson();
    const profile = buildProfile();

    const edit = applyMemberEdit(
      person,
      profile,
      toOwnMemberEdit(
        myProfileDtoOf({
          personalEmail: "ana@example.org",
          phone: "11999990000",
          address: "Rua das Araucárias, 10",
          name: "Outra Pessoa",
          cpf: "11144477735",
          departmentId: OTHER_DEPARTMENT_ID,
          mainFunction: "Professora",
          role: Role.COORDINATOR,
          accessEnabled: false,
          status: MemberStatus.INACTIVE,
        }),
      ),
    );

    expect(edit.personChanged).toBe(true);
    expect(edit.profileChanged).toBe(true);
    expect(edit.changes).toStrictEqual({
      before: {
        email: "ana.torres@example.com",
        phone: "11981813030",
        address: "Rua das Acácias, 120, apto 42",
      },
      after: {
        email: "ana@example.org",
        phone: "11999990000",
        address: "Rua das Araucárias, 10",
      },
      fields: ["email", "phone", "address"],
    });
    expect(person).toStrictEqual(
      Object.assign(buildPerson(), { email: "ana@example.org", phone: "11999990000" }),
    );
    expect(profile).toStrictEqual(
      Object.assign(buildProfile(), { address: "Rua das Araucárias, 10" }),
    );
  });

  it("clears address, city and state with null and flags only the profile", () => {
    const person = buildPerson();
    const profile = buildProfile();

    const edit = applyMemberEdit(
      person,
      profile,
      toOwnMemberEdit(myProfileDtoOf({ address: null, city: null, state: null })),
    );

    expect(edit).toMatchObject({ personChanged: false, profileChanged: true });
    expect(edit.changes.fields).toEqual(["address", "city", "state"]);
    expect(profile).toMatchObject({ address: null, city: null, state: null });
    expect(person).toStrictEqual(buildPerson());
  });

  it("clears the personal e-mail and the phone with null and flags only the person (optional since the QA of 28/11)", () => {
    const person = buildPerson();
    const profile = buildProfile();

    const edit = applyMemberEdit(
      person,
      profile,
      toOwnMemberEdit(myProfileDtoOf({ personalEmail: null, phone: null })),
    );

    expect(edit).toMatchObject({ personChanged: true, profileChanged: false });
    expect(edit.changes.fields).toEqual(["email", "phone"]);
    expect(person).toMatchObject({ email: null, phone: null });
    expect(profile).toStrictEqual(buildProfile());
  });

  it("changes nothing when the nine fields carry the stored values", () => {
    const person = buildPerson();
    const profile = buildProfile();

    const edit = applyMemberEdit(
      person,
      profile,
      toOwnMemberEdit(
        myProfileDtoOf({
          personalEmail: "ana.torres@example.com",
          phone: "11981813030",
          address: "Rua das Acácias, 120, apto 42",
          city: "São Paulo",
          state: "SP",
          institutionalEmail: "ana.torres@example.edu",
          course: "Sistemas de Informação",
          semester: 7,
          className: "SI-2024-N",
        }),
      ),
    );

    expect(edit).toStrictEqual({
      changes: { before: {}, after: {}, fields: [] },
      personChanged: false,
      profileChanged: false,
    });
  });
});
