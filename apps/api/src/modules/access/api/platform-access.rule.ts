import type { PlatformPermission } from '../domain/permissions.js';

/** The metadata key the platform decorator writes and the guard (and the route-scan test) read. */
export const PLATFORM_ACCESS = 'storegrid:platformAccess';

export interface PlatformAccessRule {
  permission: PlatformPermission;
}
