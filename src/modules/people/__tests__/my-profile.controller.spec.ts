import "reflect-metadata";
import { RequestMethod } from "@nestjs/common";
import {
  METHOD_METADATA,
  MODULE_METADATA,
  PATH_METADATA,
  ROUTE_ARGS_METADATA,
} from "@nestjs/common/constants";
import { RouteParamtypes } from "@nestjs/common/enums/route-paramtypes.enum";
import { AuthUser } from "@shared/decorators/auth-user.type";
import { ROLES_KEY } from "@shared/decorators/roles.decorator";
import { Role } from "@shared/enums/role.enum";
import { Permission } from "@shared/permissions/permission.enum";
import { PERMISSION_KEY } from "@shared/permissions/require-permission.decorator";
import { MyProfileController } from "../controllers/my-profile.controller";
import { MyProfileResponseDto } from "../dto/my-profile.response.dto";
import { UpdateMyProfileDto } from "../dto/update-my-profile.dto";
import { PeopleModule } from "../people.module";
import { MyProfileService } from "../services/my-profile.service";

const USER: AuthUser = {
  id: "01999a3e-7c1b-7000-8000-000000000001",
  role: Role.MEMBER,
  accessEnabled: true,
};

describe("MyProfileController", () => {
  const handler = MyProfileController.prototype.getMyProfile;
  const updateHandler = MyProfileController.prototype.updateMyProfile;

  it("serves GET /members/me", () => {
    expect(Reflect.getMetadata(PATH_METADATA, MyProfileController)).toBe("members");
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe("me");
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.GET);
  });

  it("protects getMyProfile with account.manageOwn and no @Roles", () => {
    expect(Reflect.getMetadata(PERMISSION_KEY, handler)).toBe(Permission.ACCOUNT_MANAGE_OWN);
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toBeUndefined();
  });

  it("takes nothing from the client: the only argument of the handler is the session user", () => {
    const args = Reflect.getMetadata(ROUTE_ARGS_METADATA, MyProfileController, "getMyProfile") as
      | Record<string, unknown>
      | undefined;

    // No @Param, @Query or @Body (their keys are "<type>:<index>"): only @CurrentUser, a
    // custom decorator. So no route here can name another person.
    expect(Object.keys(args ?? {})).toHaveLength(1);
    expect(Object.keys(args ?? {})[0]).toContain("__customRouteArgs__");
  });

  it("delegates getMyProfile to MyProfileService with the id of the session user", async () => {
    const profile = { name: "Ana Torres" } as MyProfileResponseDto;
    const getMyProfile = jest.fn().mockResolvedValue(profile);
    const controller = new MyProfileController({ getMyProfile } as unknown as MyProfileService);

    await expect(controller.getMyProfile(USER)).resolves.toBe(profile);

    expect(getMyProfile).toHaveBeenCalledTimes(1);
    expect(getMyProfile).toHaveBeenCalledWith(USER.id);
  });

  it("serves PATCH /members/me", () => {
    expect(Reflect.getMetadata(PATH_METADATA, MyProfileController)).toBe("members");
    expect(Reflect.getMetadata(PATH_METADATA, updateHandler)).toBe("me");
    expect(Reflect.getMetadata(METHOD_METADATA, updateHandler)).toBe(RequestMethod.PATCH);
  });

  it("protects updateMyProfile with account.manageOwn and no @Roles", () => {
    expect(Reflect.getMetadata(PERMISSION_KEY, updateHandler)).toBe(Permission.ACCOUNT_MANAGE_OWN);
    expect(Reflect.getMetadata(ROLES_KEY, updateHandler)).toBeUndefined();
  });

  it("takes only the session user and the body: no path param nor query, and the body is the UpdateMyProfileDto the global pipe whitelists", () => {
    const args = Reflect.getMetadata(
      ROUTE_ARGS_METADATA,
      MyProfileController,
      "updateMyProfile",
    ) as Record<string, unknown> | undefined;
    const keys = Object.keys(args ?? {});

    // @CurrentUser (a custom decorator, argument 0) and @Body (argument 1): no @Param, no @Query.
    expect(keys).toHaveLength(2);
    expect(keys.filter((key) => key.includes("__customRouteArgs__"))).toEqual([
      expect.stringMatching(/:0$/),
    ]);
    expect(keys).toContain(`${RouteParamtypes.BODY}:1`);

    // The ValidationPipe reads the class of the argument: without it there is no whitelist.
    const paramTypes = Reflect.getMetadata(
      "design:paramtypes",
      MyProfileController.prototype,
      "updateMyProfile",
    ) as unknown[];
    expect(paramTypes[1]).toBe(UpdateMyProfileDto);
  });

  it("delegates updateMyProfile to MyProfileService with the id of the session user and the body", async () => {
    const profile = { name: "Ana Torres", phone: "41999990000" } as MyProfileResponseDto;
    const updateMyProfile = jest.fn().mockResolvedValue(profile);
    const controller = new MyProfileController({ updateMyProfile } as unknown as MyProfileService);
    const dto = Object.assign(new UpdateMyProfileDto(), { phone: "41999990000" });

    await expect(controller.updateMyProfile(USER, dto)).resolves.toBe(profile);

    expect(updateMyProfile).toHaveBeenCalledTimes(1);
    expect(updateMyProfile).toHaveBeenCalledWith(USER.id, dto);
    expect(updateMyProfile.mock.calls[0][1]).toBe(dto);
  });

  it("is the first controller of PeopleModule, so GET and PATCH /members/me win over any members/:id route", () => {
    const controllers = Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, PeopleModule) as unknown[];

    expect(controllers[0]).toBe(MyProfileController);
  });

  it("keeps MyProfileService private to PeopleModule", () => {
    const providers = Reflect.getMetadata(MODULE_METADATA.PROVIDERS, PeopleModule) as unknown[];
    const exported = Reflect.getMetadata(MODULE_METADATA.EXPORTS, PeopleModule) as unknown[];

    expect(providers).toContain(MyProfileService);
    expect(exported).not.toContain(MyProfileService);
  });
});
