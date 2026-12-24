import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { RequireMembership, RequirePermission } from '../../access/api/store-access.decorators.js';
import { RolesService } from '../application/roles.service.js';
import {
  type CreateRoleInput,
  createRoleSchema,
  roleIdSchema,
  type UpdateRoleInput,
  updateRoleSchema,
} from './role.schemas.js';

/**
 * A store's roles. The store guard has checked :storeId and the permission, and put the store in
 * the request context; the service reads it from there.
 */
@Controller('stores/:storeId/roles')
export class RolesController {
  constructor(private readonly roles: RolesService) {}

  /** Any member: role names and permissions are not secret inside the store. */
  @Get()
  @RequireMembership()
  async list() {
    return { roles: await this.roles.list() };
  }

  @Post()
  @RequirePermission('roles:manage')
  create(@Body({ schema: createRoleSchema }) body: CreateRoleInput) {
    return this.roles.create(body);
  }

  @Patch(':roleId')
  @RequirePermission('roles:manage')
  update(
    @Param('roleId', { schema: roleIdSchema }) roleId: string,
    @Body({ schema: updateRoleSchema }) body: UpdateRoleInput,
  ) {
    return this.roles.update(roleId, body);
  }

  @Delete(':roleId')
  @HttpCode(204)
  @RequirePermission('roles:manage')
  async delete(@Param('roleId', { schema: roleIdSchema }) roleId: string) {
    await this.roles.delete(roleId);
  }
}
