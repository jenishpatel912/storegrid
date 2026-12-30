import { Controller, Get } from '@nestjs/common';
import { RequirePlatformStaff } from '../../access/api/platform-access.decorators.js';
import { AdminRolesService } from '../application/admin-roles.service.js';

/** The platform permissions with descriptions, for the platform role editor (R16). */
@Controller('admin/permissions')
export class AdminPermissionsController {
  constructor(private readonly roles: AdminRolesService) {}

  @Get()
  @RequirePlatformStaff()
  async list() {
    return { permissions: await this.roles.permissionCatalog() };
  }
}
