import { applyDecorators, SetMetadata, UseGuards } from '@nestjs/common';
import type { PlatformPermission } from '../domain/permissions.js';
import { PLATFORM_ACCESS, type PlatformAccessRule } from './platform-access.rule.js';
import { PlatformPermissionGuard } from './platform-permission.guard.js';

/**
 * For StoreGrid staff routes (`/admin/...`): the caller must be platform staff whose platform role
 * has `permission`. Like @RequirePermission, but checked against platform_members, not a store.
 *
 *   @Get()
 *   @RequirePlatformPermission('stores:read')
 *   list() {}
 */
export const RequirePlatformPermission = (permission: PlatformPermission) =>
  platformAccess({ permission });

/** For admin routes any platform staff may call, e.g. listing the platform roles (Step 13). */
export const RequirePlatformStaff = () => platformAccess({ permission: null });

function platformAccess(rule: PlatformAccessRule) {
  return applyDecorators(SetMetadata(PLATFORM_ACCESS, rule), UseGuards(PlatformPermissionGuard));
}
