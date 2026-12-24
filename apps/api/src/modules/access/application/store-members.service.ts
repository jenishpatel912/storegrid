import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { StoreContext } from '../../../platform/database/store-context.js';
import type { TenantTx } from '../../../platform/database/tenant-db.js';
import {
  type MemberRecord,
  MembershipsRepository,
} from '../infrastructure/memberships.repository.js';
import { type RoleRecord, RolesRepository } from '../infrastructure/roles.repository.js';

export type { MemberRecord } from '../infrastructure/memberships.repository.js';

/**
 * The building blocks for a store's members, for the team module's use cases. Every method takes
 * the caller's transaction, which must be in the current store (TenantDb.run).
 */
@Injectable()
export class StoreMembersService {
  constructor(
    private readonly context: StoreContext,
    private readonly memberships: MembershipsRepository,
    private readonly roles: RolesRepository,
  ) {}

  list(tx: TenantTx): Promise<MemberRecord[]> {
    return this.memberships.listInStore(tx, this.context.requireStoreId());
  }

  /**
   * The member, after taking this store's members lock (held until the transaction ends), so the
   * checks that follow ("is there another Owner?") stay true until the change is saved.
   */
  async findForChange(tx: TenantTx, userId: string): Promise<MemberRecord> {
    const storeId = this.context.requireStoreId();
    await this.memberships.lockStoreMembers(tx, storeId);
    const member = await this.memberships.findInStore(tx, storeId, userId);
    if (!member) throw new NotFoundException('Member not found.');
    return member;
  }

  /** Adds a member to this store. 409 if they already are one (the primary key decides). */
  async add(tx: TenantTx, userId: string, roleId: string): Promise<void> {
    const storeId = this.context.requireStoreId();
    if (await this.isMember(tx, userId)) {
      throw new ConflictException('You are already a member of this store.');
    }
    await this.memberships.create(tx, { storeId, userId, roleId });
  }

  async isMember(tx: TenantTx, userId: string): Promise<boolean> {
    const found = await this.memberships.findInStore(tx, this.context.requireStoreId(), userId);
    return found !== null;
  }

  /** A role of this store, to give to someone. 404 if this store has no such role. */
  async findRole(tx: TenantTx, roleId: string): Promise<RoleRecord> {
    const role = await this.roles.findById(tx, roleId);
    if (!role) throw new NotFoundException('Role not found.');
    return role;
  }

  /**
   * 409 if the change would leave the store without an Owner: `member` is an Owner, is losing
   * that role (`newRole` is not Owner, or null for "removed"), and is the only one.
   * Call after `findForChange`, which holds the lock that keeps the count true.
   */
  async assertKeepsAnOwner(
    tx: TenantTx,
    member: MemberRecord,
    newRole: RoleRecord | null,
  ): Promise<void> {
    if (!member.role.isSystem || newRole?.isSystem) return;
    const owners = await this.memberships.countOwners(tx, this.context.requireStoreId());
    if (owners <= 1) throw new ConflictException('A store needs at least one Owner.');
  }

  async changeRole(tx: TenantTx, member: MemberRecord, role: RoleRecord): Promise<MemberRecord> {
    await this.memberships.changeRole(tx, this.context.requireStoreId(), member.userId, role.id);
    return { ...member, role };
  }

  async remove(tx: TenantTx, member: MemberRecord): Promise<void> {
    await this.memberships.delete(tx, this.context.requireStoreId(), member.userId);
  }
}
