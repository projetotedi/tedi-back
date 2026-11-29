import "reflect-metadata";
import { plainToInstance } from "class-transformer";
import { validate, ValidationError } from "class-validator";
import { flattenValidationErrors } from "@shared/filters/http-exception.filter";
import { UpdateMyProfileDto } from "../dto/update-my-profile.dto";

const NEVER_NULL_FIELDS = ["institutionalEmail", "course", "semester", "className"];

const NEVER_NULL_TEXT_FIELDS = ["institutionalEmail", "course", "className"];

const ADMINISTRATIVE_FIELDS = [
  "name",
  "ra",
  "cpf",
  "birthDate",
  "email",
  "departmentId",
  "mainFunction",
  "joinedAt",
  "volunteerTermUrl",
  "role",
  "accessEnabled",
  "status",
  "registrationStatus",
  "exitDate",
];

function fieldsOf(errors: ValidationError[]): string[] {
  return errors.map((error) => error.property).sort();
}

/** Same steps as the global ValidationPipe: plainToInstance, then validate with the whitelist. */
async function checkUpdate(body: Record<string, unknown>) {
  const dto = plainToInstance(UpdateMyProfileDto, body);
  const errors = await validate(dto, { whitelist: true });
  return { dto, errors, fields: fieldsOf(errors) };
}

/** An e-mail of 201 characters that is well formed otherwise, so only the length reports. */
function emailOf201Characters(): string {
  const domain = `${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(60)}.${"e".repeat(10)}.com`;
  const email = `ana@${domain}`;
  expect(email).toHaveLength(201);
  return email;
}

describe("UpdateMyProfileDto", () => {
  it("accepts an empty body: every field is optional", async () => {
    const { dto, errors } = await checkUpdate({});

    expect(errors).toHaveLength(0);
    for (const field of [...NEVER_NULL_FIELDS, "address", "city", "state"]) {
      expect((dto as unknown as Record<string, unknown>)[field]).toBeUndefined();
    }
  });

  it("accepts the nine fields and normalizes them like the sign-up: phone to digits, e-mails lower-cased, state upper-cased, texts trimmed", async () => {
    const { dto, errors } = await checkUpdate({
      personalEmail: " Ana@Example.ORG ",
      phone: "(41) 99999-0000",
      address: " Rua das Araucárias, 10 ",
      city: " Curitiba ",
      state: " pr ",
      institutionalEmail: " ANA@UTFPR.EDU.BR ",
      course: " Engenharia de Software ",
      semester: 8,
      className: " ES-2025 ",
    });

    expect(errors).toHaveLength(0);
    expect(dto).toStrictEqual(
      Object.assign(new UpdateMyProfileDto(), {
        personalEmail: "ana@example.org",
        phone: "41999990000",
        address: "Rua das Araucárias, 10",
        city: "Curitiba",
        state: "PR",
        institutionalEmail: "ana@utfpr.edu.br",
        course: "Engenharia de Software",
        semester: 8,
        className: "ES-2025",
      }),
    );
  });

  it("reports null on every never-null field: institutionalEmail, course, semester, className", async () => {
    for (const field of NEVER_NULL_FIELDS) {
      expect((await checkUpdate({ [field]: null })).fields).toEqual([field]);
    }
  });

  it("reports a blank never-null text field, which the trims turn into null or empty", async () => {
    for (const field of NEVER_NULL_TEXT_FIELDS) {
      expect((await checkUpdate({ [field]: "   " })).fields).toEqual([field]);
    }
  });

  it("accepts null and blank to clear personalEmail, phone, address, city and state", async () => {
    for (const cleared of [null, "", "   "]) {
      const { dto, errors } = await checkUpdate({
        personalEmail: cleared,
        phone: cleared,
        address: cleared,
        city: cleared,
        state: cleared,
      });

      expect(errors).toHaveLength(0);
      expect(dto).toMatchObject({
        personalEmail: null,
        phone: null,
        address: null,
        city: null,
        state: null,
      });
    }
  });

  it("drops the administrative fields (whitelist): name, ra, cpf, birthDate, email, departmentId, mainFunction, joinedAt, volunteerTermUrl, role, accessEnabled, status, registrationStatus and exitDate", async () => {
    const { dto, errors } = await checkUpdate({
      phone: "(41) 99999-0000",
      name: "Ana T.",
      ra: "a2219999",
      cpf: "111.444.777-35",
      birthDate: "1998-01-15",
      email: "outra@example.com",
      departmentId: "01999a3e-1111-7000-8000-000000000002",
      mainFunction: "Professora",
      joinedAt: "2026-02-01",
      volunteerTermUrl: "https://drive.google.com/file/d/novo/view",
      role: "coordinator",
      accessEnabled: false,
      status: "inactive",
      registrationStatus: "pending",
      exitDate: "2026-01-01",
    });

    expect(errors).toHaveLength(0);
    expect(dto.phone).toBe("41999990000");
    for (const key of ADMINISTRATIVE_FIELDS) {
      expect(dto).not.toHaveProperty(key);
    }
  });

  it("answers an empty dto, with no error, to a body made only of administrative fields", async () => {
    const body = Object.fromEntries(ADMINISTRATIVE_FIELDS.map((field) => [field, "x"]));

    const { dto, errors } = await checkUpdate(body);

    expect(errors).toHaveLength(0);
    expect(Object.keys(dto)).toEqual([]);
  });

  it("reuses the validators of the sign-up: phone with letters, unknown UF, semester out of range", async () => {
    const { errors } = await checkUpdate({
      phone: "(11) 9abc1-3030",
      state: "XX",
      semester: 21,
    });

    expect(
      flattenValidationErrors(errors)
        .map((error) => error.field)
        .sort(),
    ).toEqual(["phone", "semester", "state"]);

    for (const semester of [0, 21]) {
      expect((await checkUpdate({ semester })).fields).toEqual(["semester"]);
    }
    for (const semester of [1, 20]) {
      expect((await checkUpdate({ semester })).errors).toHaveLength(0);
    }
    expect((await checkUpdate({ semester: 7.5 })).fields).toEqual(["semester"]);
    expect((await checkUpdate({ phone: "1198181" })).fields).toEqual(["phone"]);
  });

  it("reports a malformed personal e-mail and a malformed institutional e-mail", async () => {
    const { errors, fields } = await checkUpdate({
      personalEmail: "ana",
      institutionalEmail: "ana@",
    });

    expect(fields).toEqual(["institutionalEmail", "personalEmail"]);
    const constraintsByField = Object.fromEntries(
      errors.map((error) => [error.property, Object.keys(error.constraints ?? {})]),
    );
    expect(constraintsByField).toStrictEqual({
      personalEmail: ["isEmail"],
      institutionalEmail: ["isEmail"],
    });
  });

  it("reports text fields longer than the column", async () => {
    const { errors, fields } = await checkUpdate({
      personalEmail: emailOf201Characters(),
      institutionalEmail: emailOf201Characters(),
      address: "a".repeat(201),
      city: "a".repeat(101),
      course: "a".repeat(101),
      className: "a".repeat(51),
    });

    expect(fields).toEqual(
      ["personalEmail", "institutionalEmail", "address", "city", "course", "className"].sort(),
    );
    for (const error of errors) {
      expect(Object.keys(error.constraints ?? {})).toEqual(["maxLength"]);
    }
  });

  it("accepts text fields at the limit of the column", async () => {
    const { errors } = await checkUpdate({
      address: "a".repeat(200),
      city: "a".repeat(100),
      course: "a".repeat(100),
      className: "a".repeat(50),
    });

    expect(errors).toHaveLength(0);
  });
});
