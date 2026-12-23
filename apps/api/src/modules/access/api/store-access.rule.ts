import type { StorePermission } from '../domain/permissions.js';

/** The metadata key the store decorators write and the guard (and the route-scan test) read. */
export const STORE_ACCESS = 'storegrid:storeAccess';

/** What a store route needs: a permission, or `null` for any member of the store. */
export interface StoreAccessRule {
  permission: StorePermission | null;
}
