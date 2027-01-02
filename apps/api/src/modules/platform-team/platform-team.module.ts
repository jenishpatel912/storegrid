import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../platform/database/database.module.js';
import { AccessModule } from '../access/access.module.js';
import { AuditModule } from '../audit/audit.module.js';
import { IdentityModule } from '../identity/identity.module.js';
import { AdminInvitationsController } from './api/admin-invitations.controller.js';
import { AdminPermissionsController } from './api/admin-permissions.controller.js';
import { AdminRolesController } from './api/admin-roles.controller.js';
import { AdminStaffController } from './api/admin-staff.controller.js';
import { StaffInvitesController } from './api/staff-invites.controller.js';
import { AcceptStaffInvitationService } from './application/accept-staff-invitation.service.js';
import { AdminInvitationsService } from './application/admin-invitations.service.js';
import { AdminRolesService } from './application/admin-roles.service.js';
import { AdminStaffService } from './application/admin-staff.service.js';

/**
 * StoreGrid's own team: platform roles, staff and their invitations (Step 13, R16). The platform
 * twin of the team module. Owns no tables: it combines access (the platform tables), identity
 * (emails) and audit.
 * Nothing imports this module.
 */
@Module({
  imports: [DatabaseModule, AccessModule, AuditModule, IdentityModule],
  controllers: [
    AdminPermissionsController,
    AdminRolesController,
    AdminStaffController,
    AdminInvitationsController,
    StaffInvitesController,
  ],
  providers: [
    AdminRolesService,
    AdminStaffService,
    AdminInvitationsService,
    AcceptStaffInvitationService,
  ],
})
export class PlatformTeamModule {}
