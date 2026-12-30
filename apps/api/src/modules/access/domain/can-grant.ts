/**
 * The one safety rule of Step 9: you can only hand out, or touch, what you have yourself.
 * True when every permission in every list of `wanted` is also in `mine`. The same rule for store
 * and platform permissions (Step 13); one call always gets one kind, as `P` makes both sides match.
 *
 * Callers pass both sides of a change: when editing a role, its old permissions (whom I touch) and
 * its new ones (what I give). Checking only what I give would let a manager demote an Owner.
 */
export function canGrant<P extends string>(
  mine: readonly P[],
  ...wanted: (readonly P[])[]
): boolean {
  const have = new Set(mine);
  return wanted.every((list) => list.every((permission) => have.has(permission)));
}
