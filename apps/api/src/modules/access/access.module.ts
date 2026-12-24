import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../platform/database/database.module.js';
import { PlatformAccessService } from './application/platform-access.service.js';
import { StoreAccessService } from './application/store-access.service.js';
import { StoreAccessSetupService } from './application/store-access-setup.service.js';
import { MembershipsRepository } from './infrastructure/memberships.repository.js';
import { PlatformMembersRepository } from './infrastructure/platform-members.repository.js';
import { RolesRepository } from './infrastructure/roles.repository.js';

/**
 * Owns who may do what: in a store (`permissions`, `roles`, `role_permissions`, `memberships`)
 * and on the platform (`platform_members`, later its roles). Later also invitations and checks.
 */
@Module({
  imports: [DatabaseModule],
  providers: [
    StoreAccessService,
    StoreAccessSetupService,
    PlatformAccessService,
    RolesRepository,
    MembershipsRepository,
    PlatformMembersRepository,
  ],
  // @RequirePermission (api/store-access.decorators.ts) is how other modules protect a route. Nest
  // creates the guard inside the module of the controller that uses it, so that module needs the
  // guard's dependency: StoreAccessService is exported for that.
  exports: [StoreAccessService, StoreAccessSetupService, PlatformAccessService],
})
export class AccessModule {}
