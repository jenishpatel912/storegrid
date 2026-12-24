import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../platform/database/database.module.js';
import { PlatformAccessService } from './application/platform-access.service.js';
import { StoreAccessService } from './application/store-access.service.js';
import { StoreAccessSetupService } from './application/store-access-setup.service.js';
import { StoreInvitationsService } from './application/store-invitations.service.js';
import { StoreMembersService } from './application/store-members.service.js';
import { StoreRolesService } from './application/store-roles.service.js';
import { InvitationsRepository } from './infrastructure/invitations.repository.js';
import { MembershipsRepository } from './infrastructure/memberships.repository.js';
import { PlatformMembersRepository } from './infrastructure/platform-members.repository.js';
import { RolesRepository } from './infrastructure/roles.repository.js';

/**
 * Owns who may do what: in a store (`permissions`, `roles`, `role_permissions`, `memberships`)
 * and on the platform (`platform_members`, later its roles). And store invitations (Step 9).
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
    RolesRepository,
    InvitationsRepository,
    MembershipsRepository,
    PlatformMembersRepository,
  ],
  // @RequirePermission (api/store-access.decorators.ts) is how other modules protect a route. Nest
  // creates the guard inside the module of the controller that uses it, so that module needs the
  // guard's dependency: StoreAccessService is exported for that.
  // StoreRolesService, StoreMembersService, StoreInvitationsService: the building blocks of the team module (Step 9).
  exports: [
    StoreAccessService,
    StoreAccessSetupService,
    StoreRolesService,
    StoreMembersService,
    StoreInvitationsService,
    PlatformAccessService,
  ],
})
export class AccessModule {}
