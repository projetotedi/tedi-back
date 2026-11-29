import { ApiSchema, PartialType, PickType } from "@nestjs/swagger";
import { MemberRegistrationFormDto } from "./member-registration-form.dto";

/**
 * Body of PATCH /members/me (GUS-176): the nine fields that the member edits in "Meu perfil", with
 * the validators of the sign-up (MemberRegistrationFormDto), none redeclared. Omitted keeps.
 * `skipNullProperties: false` turns the inherited required fields into "omit to keep, never null"
 * (null and blank answer 400); personalEmail, phone, address, city and state keep their own
 * @IsOptional, so null clears them (the e-mail and the phone are optional at sign-up since the QA
 * of 28/11). The same pattern as UpdateMemberDto.
 *
 * The personal e-mail is `personalEmail` here, the name of the sign-up and of GET /members/me;
 * PATCH /members/:id calls it `email`. Name, RA, CPF, birth date, department, main function, join
 * date, volunteer term, role, accessEnabled and the participation are not here: the whitelist drops
 * them (identity and the decisions of the validation are coordination's, in PATCH /members/:id and
 * in /access).
 */
@ApiSchema({
  description:
    "Every field is optional: omit to keep. Null clears personalEmail, phone, address, city and state; every other field is never null. Name, RA, CPF, birth date, department, main function, join date, volunteer term, access profile and participation are not edited here: the whitelist drops them.",
})
export class UpdateMyProfileDto extends PartialType(
  PickType(MemberRegistrationFormDto, [
    "personalEmail",
    "phone",
    "address",
    "city",
    "state",
    "institutionalEmail",
    "course",
    "semester",
    "className",
  ] as const),
  { skipNullProperties: false },
) {}
