import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { TenantTx } from '../../../platform/database/tenant-db.js';
import {
  PlatformMembersRepository,
  type PlatformStaffRecord,
} from '../infrastructure/platform-members.repository.js';
import {
  type PlatformRoleRecord,
  PlatformRolesRepository,
} from '../infrastructure/platform-roles.repository.js';

export type { PlatformStaffRecord } from '../infrastructure/platform-members.repository.js';

/**
 * The building blocks for StoreGrid's staff (R16), for the platform-team module's use cases: the
 * platform twin of StoreMembersService. Every method takes the caller's transaction.
 */
@Injectable()
export class PlatformStaffService {
  constructor(
    private readonly members: PlatformMembersRepository,
    private readonly roles: PlatformRolesRepository,
  ) {}

  list(tx: TenantTx): Promise<PlatformStaffRecord[]> {
    return this.members.list(tx);
  }

  /**
   * The staff member, after taking the platform staff lock (held until the transaction ends), so
   * the checks that follow ("is there another Super Admin?") stay true until the change is saved.
   */
  async findForChange(tx: TenantTx, userId: string): Promise<PlatformStaffRecord> {
    await this.members.lockStaff(tx);
    const member = await this.members.find(tx, userId);
    if (!member) throw new NotFoundException('Staff member not found.');
    return member;
  }

  /** Adds someone to the platform staff (an accepted invite). 409 if they already are. */
  async add(
    tx: TenantTx,
    member: { userId: string; roleId: string; invitedById: string },
  ): Promise<void> {
    if (!(await this.members.create(tx, member))) {
      throw new ConflictException('You are already platform staff.');
    }
  }

  async isStaff(tx: TenantTx, userId: string): Promise<boolean> {
    return (await this.members.find(tx, userId)) !== null;
  }

  /** A platform role, to give to someone. 404 if there is no such role. */
  async findRole(tx: TenantTx, roleId: string): Promise<PlatformRoleRecord> {
    const role = await this.roles.findById(tx, roleId);
    if (!role) throw new NotFoundException('Role not found.');
    return role;
  }

  /**
   * 409 if the change would leave the platform without a Super Admin: `member` is one, is losing
   * that role (`newRole` is another role, or null for "removed"), and is the only one. Call after
   * `findForChange`, which holds the lock that keeps the count true.
   */
  async assertKeepsASuperAdmin(
    tx: TenantTx,
    member: PlatformStaffRecord,
    newRole: PlatformRoleRecord | null,
  ): Promise<void> {
    if (!member.role.isSystem || newRole?.isSystem) return;
    if ((await this.members.countSuperAdmins(tx)) <= 1) {
      throw new ConflictException('The platform needs at least one Super Admin.');
    }
  }

  async changeRole(
    tx: TenantTx,
    member: PlatformStaffRecord,
    role: PlatformRoleRecord,
  ): Promise<PlatformStaffRecord> {
    await this.members.changeRole(tx, member.userId, role.id);
    return { ...member, role };
  }

  async remove(tx: TenantTx, member: PlatformStaffRecord): Promise<void> {
    await this.members.delete(tx, member.userId);
  }
}
