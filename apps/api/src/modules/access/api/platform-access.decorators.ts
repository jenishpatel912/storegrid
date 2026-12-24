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
  applyDecorators(
    SetMetadata(PLATFORM_ACCESS, { permission } satisfies PlatformAccessRule),
    UseGuards(PlatformPermissionGuard),
  );
