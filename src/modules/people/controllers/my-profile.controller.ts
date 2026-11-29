import { Body, Controller, Get, Patch } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiOkResponse,
  ApiTags,
} from "@nestjs/swagger";
import { AuthUser } from "@shared/decorators/auth-user.type";
import { CurrentUser } from "@shared/decorators/current-user.decorator";
import { ApiErrorDto } from "@shared/dto/api-error.dto";
import { Permission } from "@shared/permissions/permission.enum";
import { RequirePermission } from "@shared/permissions/require-permission.decorator";
import { ApiStandardErrors } from "@shared/swagger/api-standard-errors.decorator";
import { MyProfileResponseDto } from "../dto/my-profile.response.dto";
import { UpdateMyProfileDto } from "../dto/update-my-profile.dto";
import { MyProfileService } from "../services/my-profile.service";

/**
 * MyProfileController — "Meu perfil" (GUS-122): the registration of the logged-in person, and the
 * edit of her own contact and academic data (GUS-176).
 *
 *  GET   /members/me — getMyProfile    (account.manageOwn: member, director, coordinator, superadmin)
 *  PATCH /members/me — updateMyProfile (account.manageOwn, the same permission)
 *
 * There is no path param nor query: the person is always the one of the session (`@CurrentUser()`),
 * so no route here returns or edits somebody else's profile. The only body is the one of the PATCH,
 * and it carries just the own contact and academic fields. The profile of another member is a
 * different route with its own scope check (GUS-144 to read it, GUS-146 to edit it).
 *
 * Route order matters: `me` must be registered before any `members/:id` route, or the id pipe of
 * that route would take "me" for an id, and `PATCH /members/me` would reach `updateMember` (404).
 * PeopleModule lists this controller first for that.
 */
@ApiTags("people")
@Controller("members")
@ApiStandardErrors()
export class MyProfileController {
  constructor(private readonly myProfileService: MyProfileService) {}

  /**
   * The logged-in person's own registration: person data, member profile (null fields without
   * one, e.g. the seeded admin), department, masked CPF and last access.
   * `lastLoginAt` is the login BEFORE the current one; null until the second login.
   * Personal data (RNF-13/14): never logged. The CPF only comes masked.
   */
  @Get("me")
  @RequirePermission(Permission.ACCOUNT_MANAGE_OWN)
  @ApiOkResponse({ type: MyProfileResponseDto })
  getMyProfile(@CurrentUser() user: AuthUser): Promise<MyProfileResponseDto> {
    return this.myProfileService.getMyProfile(user.id);
  }

  /**
   * Edits the own contact and academic data (the "Editar meus dados" modal) and answers the
   * profile as GET /members/me reads it after the write. Nine fields: personalEmail, phone,
   * address, city, state, institutionalEmail, course, semester and className. Omitted keeps; null
   * clears personalEmail, phone, address, city and state and is a 400 in the others. Name, RA,
   * CPF, birth date, department, main function, join date, volunteer term, access profile and
   * participation are not edited here: the whitelist drops them (200, nothing of them is
   * written), and they stay with coordination (PATCH /members/:id and /access). A body with
   * nothing to change answers 200 without writing. 409 EMAIL_ALREADY_IN_USE carries `details` on
   * `personalEmail`. Personal data (RNF-13/14): never logged. The CPF only comes masked.
   */
  @Patch("me")
  @RequirePermission(Permission.ACCOUNT_MANAGE_OWN)
  @ApiOkResponse({ type: MyProfileResponseDto })
  @ApiBadRequestResponse({ type: ApiErrorDto, description: "VALIDATION_FAILED" })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description:
      "NO_MEMBER_PROFILE | REGISTRATION_NOT_APPROVED | MEMBER_INACTIVE | EMAIL_ALREADY_IN_USE",
  })
  updateMyProfile(
    @CurrentUser() user: AuthUser,
    @Body() dto: UpdateMyProfileDto,
  ): Promise<MyProfileResponseDto> {
    return this.myProfileService.updateMyProfile(user.id, dto);
  }
}
