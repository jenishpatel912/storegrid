import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../platform/database/database.module.js';
import { AccessModule } from '../access/access.module.js';
import { AuditModule } from '../audit/audit.module.js';
import { AdminPermissionsController } from './api/admin-permissions.controller.js';
import { AdminRolesController } from './api/admin-roles.controller.js';
import { AdminRolesService } from './application/admin-roles.service.js';

/**
 * StoreGrid's own team: platform roles, staff and their invitations (Step 13, R16). The platform
 * twin of the team module. Owns no tables: it combines access (the platform tables) and audit.
 * Nothing imports this module.
 */
@Module({
  imports: [DatabaseModule, AccessModule, AuditModule],
  controllers: [AdminPermissionsController, AdminRolesController],
  providers: [AdminRolesService],
})
export class PlatformTeamModule {}
