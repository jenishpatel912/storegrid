import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import {
  RequirePlatformPermission,
  RequirePlatformStaff,
} from '../../access/api/platform-access.decorators.js';
import { AdminRolesService } from '../application/admin-roles.service.js';
import {
  type CreatePlatformRoleInput,
  createPlatformRoleSchema,
  platformRoleIdSchema,
  type UpdatePlatformRoleInput,
  updatePlatformRoleSchema,
} from './platform-role.schemas.js';

/** StoreGrid's own roles (R16). The platform guard has checked the caller's platform role. */
@Controller('admin/roles')
export class AdminRolesController {
  constructor(private readonly roles: AdminRolesService) {}

  /** Any platform staff: an inviter must see the roles to pick one. */
  @Get()
  @RequirePlatformStaff()
  async list() {
    return { roles: await this.roles.list() };
  }

  @Post()
  @RequirePlatformPermission('platform_roles:manage')
  create(@Body({ schema: createPlatformRoleSchema }) body: CreatePlatformRoleInput) {
    return this.roles.create(body);
  }

  @Patch(':roleId')
  @RequirePlatformPermission('platform_roles:manage')
  update(
    @Param('roleId', { schema: platformRoleIdSchema }) roleId: string,
    @Body({ schema: updatePlatformRoleSchema }) body: UpdatePlatformRoleInput,
  ) {
    return this.roles.update(roleId, body);
  }

  @Delete(':roleId')
  @HttpCode(204)
  @RequirePlatformPermission('platform_roles:manage')
  async delete(@Param('roleId', { schema: platformRoleIdSchema }) roleId: string) {
    await this.roles.delete(roleId);
  }
}
