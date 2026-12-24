import { Injectable } from '@nestjs/common';
import type { TenantTx } from '../../../platform/database/tenant-db.js';
import type { PlatformPermission } from '../domain/permissions.js';
import { PlatformMembersRepository } from '../infrastructure/platform-members.repository.js';

/** Platform staff (Super Admin and the roles they create, R15/R16) as other modules see them. */
@Injectable()
export class PlatformAccessService {
  constructor(private readonly members: PlatformMembersRepository) {}

  /** Whether the person works for StoreGrid. What they may do there is checked per route (Step 8). */
  isPlatformStaff(userId: string): Promise<boolean> {
    return this.members.exists(userId);
  }

  hasPermission(userId: string, permission: PlatformPermission): Promise<boolean> {
    return this.members.hasPermission(userId, permission);
  }

  /** For a friendly early answer only; `makeFirstSuperAdmin` checks again, safely. */
  superAdminExists(): Promise<boolean> {
    return this.members.superAdminExists();
  }

  /**
   * Makes the first Super Admin and returns their user id, or `null` if there already is one (R15).
   * In order, inside the caller's transaction:
   *   1. wait for our turn (lock)   2. check again   3. getUserId()   4. add the Super Admin
   * `getUserId` may create the user: if this returns `null`, it was never called; if a later
   * step fails, the caller's transaction undoes the user too.
   */
  async makeFirstSuperAdmin(
    tx: TenantTx,
    getUserId: () => Promise<string>,
  ): Promise<string | null> {
    await this.members.lockFirstSuperAdmin(tx);
    if (await this.members.superAdminExists(tx)) return null;
    const userId = await getUserId();
    await this.members.addSuperAdmin(tx, userId);
    return userId;
  }
}
