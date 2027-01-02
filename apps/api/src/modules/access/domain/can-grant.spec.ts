import { canGrant } from './can-grant.js';
import { STORE_PERMISSIONS, type StorePermission } from './permissions.js';

const owner = [...STORE_PERMISSIONS];
// A team lead: runs people and orders, but not roles or store settings.
const lead: StorePermission[] = ['members:manage', 'orders:read', 'orders:write'];

describe('canGrant', () => {
  it('allows giving what I have, or less', () => {
    expect(canGrant(lead, ['orders:read'])).toBe(true);
    expect(canGrant(lead, lead)).toBe(true);
  });

  it('refuses giving a permission I do not have', () => {
    expect(canGrant(lead, ['orders:read', 'store:settings'])).toBe(false);
  });

  it('refuses touching someone above me, even when what I give is allowed (both sides)', () => {
    // Demoting an Owner to "orders:read": the new role is fine, the old one is above me.
    expect(canGrant(lead, owner, ['orders:read'])).toBe(false);
    expect(canGrant(lead, ['orders:read'], owner)).toBe(false);
  });

  it('allows both sides when both are at or below me', () => {
    expect(canGrant(lead, ['orders:read'], ['orders:read', 'orders:write'])).toBe(true);
  });

  it('an Owner can grant everything', () => {
    expect(canGrant(owner, owner, owner)).toBe(true);
  });

  it('nothing to give is always allowed; having nothing allows only that', () => {
    expect(canGrant([], [])).toBe(true);
    expect(canGrant([], ['products:read'])).toBe(false);
  });

  it('works the same for platform permissions (Step 13)', () => {
    const roleEditor = ['platform_roles:manage'] as const;
    expect(canGrant(roleEditor, ['platform_roles:manage'])).toBe(true);
    expect(canGrant(roleEditor, ['stores:read'])).toBe(false);
    // Whom I touch: a role with more than mine, even when the new list is within mine.
    expect(canGrant(roleEditor, ['stores:read'], ['platform_roles:manage'])).toBe(false);
  });
});
