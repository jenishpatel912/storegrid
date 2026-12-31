import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../platform/database/database.module.js';
import { PlatformAccessService } from './application/platform-access.service.js';
import { PlatformInvitationsService } from './application/platform-invitations.service.js';
import { PlatformRolesService } from './application/platform-roles.service.js';
import { PlatformStaffService } from './application/platform-staff.service.js';
import { StoreAccessService } from './application/store-access.service.js';
import { StoreAccessSetupService } from './application/store-access-setup.service.js';
import { StoreInvitationsService } from './application/store-invitations.service.js';
import { StoreMembersService } from './application/store-members.service.js';
import { StoreRolesService } from './application/store-roles.service.js';
import { InvitationsRepository } from './infrastructure/invitations.repository.js';
import { MembershipsRepository } from './infrastructure/memberships.repository.js';
import { PlatformInvitationsRepository } from './infrastructure/platform-invitations.repository.js';
import { PlatformMembersRepository } from './infrastructure/platform-members.repository.js';
import { PlatformRolesRepository } from './infrastructure/platform-roles.repository.js';
import { RolesRepository } from './infrastructure/roles.repository.js';

/**
 * Owns who may do what: in a store (`permissions`, `roles`, `role_permissions`, `memberships`)
 * and on the platform (`platform_roles`, `platform_role_permissions`, `platform_members`). And
 * the invitations of both (Steps 9 and 13).
 */
@Module({
  imports: [DatabaseModule],
  providers: [
    StoreAccessService,
    StoreAccessSetupService,
    StoreRolesService,
    StoreMembersService,
    StoreInvitationsService,
    PlatformAccessService,
    PlatformRolesService,
    PlatformStaffService,
    PlatformInvitationsService,
    RolesRepository,
    InvitationsRepository,
    MembershipsRepository,
    PlatformMembersRepository,
    PlatformRolesRepository,
    PlatformInvitationsRepository,
  ],
  // @RequirePermission (api/store-access.decorators.ts) is how other modules protect a route. Nest
  // creates the guard inside the module of the controller that uses it, so that module needs the
  // guard's dependency: StoreAccessService is exported for that.
  // StoreRolesService, StoreMembersService, StoreInvitationsService: the building blocks of the team module (Step 9).
  // PlatformRolesService, PlatformStaffService, PlatformInvitationsService: the same for the
  // platform-team module (Step 13).
  exports: [
    StoreAccessService,
    StoreAccessSetupService,
    StoreRolesService,
    StoreMembersService,
    StoreInvitationsService,
    PlatformAccessService,
    PlatformRolesService,
    PlatformStaffService,
    PlatformInvitationsService,
  ],
})
export class AccessModule {}
