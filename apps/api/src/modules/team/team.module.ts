import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../platform/database/database.module.js';
import { AccessModule } from '../access/access.module.js';
import { AuditModule } from '../audit/audit.module.js';
import { PermissionsController } from './api/permissions.controller.js';
import { RolesController } from './api/roles.controller.js';
import { RolesService } from './application/roles.service.js';

/**
 * A store's team: roles now, members and invitations next (Step 9). Owns no tables: it combines
 * access (roles, memberships), later identity (users) and audit. Nothing imports this module.
 */
@Module({
  imports: [DatabaseModule, AccessModule, AuditModule],
  controllers: [PermissionsController, RolesController],
  providers: [RolesService],
})
export class TeamModule {}
