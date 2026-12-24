import { Controller, Get } from '@nestjs/common';
import { SignedIn } from '../../../common/signed-in.decorator.js';
import { RolesService } from '../application/roles.service.js';

/** The fixed permission list with descriptions, for the role editor's checkboxes (R14). */
@Controller('permissions')
export class PermissionsController {
  constructor(private readonly roles: RolesService) {}

  @Get()
  @SignedIn()
  async list() {
    return { permissions: await this.roles.permissionCatalog() };
  }
}
