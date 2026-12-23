import { Module } from '@nestjs/common';
import { StoreAccessSetupService } from './application/store-access-setup.service.js';
import { MembershipsRepository } from './infrastructure/memberships.repository.js';
import { RolesRepository } from './infrastructure/roles.repository.js';

/**
 * Owns who may do what in a store: `permissions`, `roles`, `role_permissions`, `memberships`
 * (later also invitations and the permission checks).
 */
@Module({
  providers: [StoreAccessSetupService, RolesRepository, MembershipsRepository],
  exports: [StoreAccessSetupService],
})
export class AccessModule {}
