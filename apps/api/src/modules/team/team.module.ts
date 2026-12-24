import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../platform/database/database.module.js';
import { AccessModule } from '../access/access.module.js';
import { AuditModule } from '../audit/audit.module.js';
import { IdentityModule } from '../identity/identity.module.js';
import { InvitationsController } from './api/invitations.controller.js';
import { MembersController } from './api/members.controller.js';
import { PermissionsController } from './api/permissions.controller.js';
import { RolesController } from './api/roles.controller.js';
import { InvitationsService } from './application/invitations.service.js';
import { MembersService } from './application/members.service.js';
import { RolesService } from './application/roles.service.js';

/**
 * A store's team: roles, members and invitations; accepting next (Step 9). Owns no tables: it combines
 * access (roles, memberships), identity (users) and audit. Nothing imports this module.
 */
@Module({
  imports: [DatabaseModule, AccessModule, AuditModule, IdentityModule],
  controllers: [PermissionsController, RolesController, MembersController, InvitationsController],
  providers: [RolesService, MembersService, InvitationsService],
})
export class TeamModule {}
