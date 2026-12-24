import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../platform/database/database.module.js';
import { AccessModule } from '../access/access.module.js';
import { AuditModule } from '../audit/audit.module.js';
import { IdentityModule } from '../identity/identity.module.js';
import { StoresModule } from '../stores/stores.module.js';
import { InvitationsController } from './api/invitations.controller.js';
import { InvitesController } from './api/invites.controller.js';
import { MembersController } from './api/members.controller.js';
import { PermissionsController } from './api/permissions.controller.js';
import { RolesController } from './api/roles.controller.js';
import { AcceptInvitationService } from './application/accept-invitation.service.js';
import { InvitationsService } from './application/invitations.service.js';
import { MembersService } from './application/members.service.js';
import { RolesService } from './application/roles.service.js';

/**
 * A store's team: roles, members, invitations, and joining from an invite link (Step 9). Owns no tables: it combines
 * access (roles, memberships), identity (users), stores and audit. Nothing imports this module.
 */
@Module({
  imports: [DatabaseModule, AccessModule, AuditModule, IdentityModule, StoresModule],
  controllers: [
    PermissionsController,
    RolesController,
    MembersController,
    InvitationsController,
    InvitesController,
  ],
  providers: [RolesService, MembersService, InvitationsService, AcceptInvitationService],
})
export class TeamModule {}
