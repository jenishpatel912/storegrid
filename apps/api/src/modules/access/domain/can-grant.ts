import type { StorePermission } from './permissions.js';

/**
 * The one safety rule of Step 9: you can only hand out, or touch, what you have yourself.
 * True when every permission in every list of `wanted` is also in `mine`.
 *
 * Callers pass both sides of a change: when editing a role, its old permissions (whom I touch) and
 * its new ones (what I give). Checking only what I give would let a manager demote an Owner.
 */
export function canGrant(
  mine: readonly StorePermission[],
  ...wanted: (readonly StorePermission[])[]
): boolean {
  const have = new Set(mine);
  return wanted.every((list) => list.every((permission) => have.has(permission)));
}
