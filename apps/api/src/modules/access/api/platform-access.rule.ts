import type { PlatformPermission } from '../domain/permissions.js';

/** The metadata key the platform decorator writes and the guard (and the route-scan test) read. */
export const PLATFORM_ACCESS = 'storegrid:platformAccess';

/** What an admin route needs: a platform permission, or `null` for any platform staff. */
export interface PlatformAccessRule {
  permission: PlatformPermission | null;
}
