import { applyDecorators, SetMetadata, UseGuards } from '@nestjs/common';
import type { StorePermission } from '../domain/permissions.js';
import { STORE_ACCESS, type StoreAccessRule } from './store-access.rule.js';
import { StorePermissionGuard } from './store-permission.guard.js';

/**
 * For routes under `/stores/:storeId/...`: the caller must be a member of that store whose role
 * has `permission`. Also attaches the guard to the route, so it runs after the global AuthGuard.
 *
 *   @Patch()
 *   @RequirePermission('store:settings')
 *   rename(...) {}
 */
export const RequirePermission = (permission: StorePermission) => storeAccess({ permission });

/** For store routes any member may call, e.g. reading the store's name. */
export const RequireMembership = () => storeAccess({ permission: null });

function storeAccess(rule: StoreAccessRule) {
  return applyDecorators(SetMetadata(STORE_ACCESS, rule), UseGuards(StorePermissionGuard));
}
