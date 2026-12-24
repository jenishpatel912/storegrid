import type { StorePermission } from './permissions.js';

/** The two roles every new store starts with (schema plan, `roles`). */
export const OWNER_ROLE_NAME = 'Owner';
export const STAFF_ROLE_NAME = 'Staff';

/**
 * Staff run the shop day to day (R3): products and orders, not people, roles or settings.
 * The Owner gets every store permission in the catalog, so a permission added later reaches
 * owners without code changes here.
 */
export const STAFF_PERMISSIONS: readonly StorePermission[] = [
  'products:read',
  'products:write',
  'orders:read',
  'orders:write',
];
