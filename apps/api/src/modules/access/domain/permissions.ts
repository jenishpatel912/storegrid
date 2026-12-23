/**
 * Every permission, as code sees them. The same keys are seeded into the `permissions` table by
 * the migration; a test checks both lists are equal, so they cannot drift apart.
 * A new permission needs: a migration row, a line here, and the Owner/Super Admin roles updated.
 */
export const STORE_PERMISSIONS = [
  'products:read',
  'products:write',
  'orders:read',
  'orders:write',
  'members:manage',
  'roles:manage',
  'store:settings',
] as const;

export const PLATFORM_PERMISSIONS = [
  'stores:read',
  'platform_members:manage',
  'platform_roles:manage',
] as const;

/** `'products:write'` compiles; `'prodcuts:write'` does not. */
export type StorePermission = (typeof STORE_PERMISSIONS)[number];
export type PlatformPermission = (typeof PLATFORM_PERMISSIONS)[number];
