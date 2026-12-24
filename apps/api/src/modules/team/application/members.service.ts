import { Injectable } from '@nestjs/common';
import { StoreContext } from '../../../platform/database/store-context.js';
import { TenantDb } from '../../../platform/database/tenant-db.js';
import {
  type MemberRecord,
  StoreMembersService,
} from '../../access/application/store-members.service.js';
import { StoreRolesService } from '../../access/application/store-roles.service.js';
import { AuditLog } from '../../audit/application/audit-log.service.js';
import { UsersService } from '../../identity/application/users.service.js';

export interface MemberView {
  userId: string;
  email: string;
  role: { id: string; name: string };
  joinedAt: string;
}

/**
 * The member use cases. Each change is a short recipe in one transaction in the current store:
 * lock the store's members, read, check, change, write the audit entry.
 */
@Injectable()
export class MembersService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly context: StoreContext,
    private readonly members: StoreMembersService,
    private readonly roles: StoreRolesService,
    private readonly users: UsersService,
    private readonly audit: AuditLog,
  ) {}

  /**
   * The whole team in one answer: a store's staff is small (people who run it, not its
   * customers). The `{ members }` shape leaves room for a `nextCursor` if that ever changes.
   */
  async list(): Promise<MemberView[]> {
    const members = await this.tenantDb.run((tx) => this.members.list(tx));
    return this.withEmails(members);
  }

  async changeRole(userId: string, roleId: string): Promise<MemberView> {
    const changed = await this.tenantDb.run(async (tx) => {
      const member = await this.members.findForChange(tx, userId);
      const role = await this.members.findRole(tx, roleId);
      // Both sides: whom I touch (their current role) and what I give (the new role).
      await this.roles.assertCanGrant(tx, member.role.permissions, role.permissions);
      await this.members.assertKeepsAnOwner(tx, member, role);
      const after = await this.members.changeRole(tx, member, role);
      await this.audit.record(tx, 'store.member.role_changed', {
        storeId: this.context.requireStoreId(),
        data: {
          userId,
          from: { roleId: member.role.id, name: member.role.name },
          to: { roleId: role.id, name: role.name },
        },
      });
      return after;
    });
    const [view] = await this.withEmails([changed]);
    if (!view) throw new Error('A member without a user account.');
    return view;
  }

  async remove(userId: string): Promise<void> {
    await this.tenantDb.run(async (tx) => {
      const member = await this.members.findForChange(tx, userId);
      await this.roles.assertCanGrant(tx, member.role.permissions);
      await this.members.assertKeepsAnOwner(tx, member, null);
      await this.members.remove(tx, member);
      await this.audit.record(tx, 'store.member.removed', {
        storeId: this.context.requireStoreId(),
        data: { userId, role: { roleId: member.role.id, name: member.role.name } },
      });
    });
  }

  /** Adds each member's email (identity owns `users`): one query for the whole list. */
  private async withEmails(members: MemberRecord[]): Promise<MemberView[]> {
    const emails = await this.users.emailsByIds(members.map((m) => m.userId));
    return members.flatMap((m) => {
      const email = emails.get(m.userId);
      // Users are never deleted in Phase 1, so every member has one; skip rather than guess.
      if (!email) return [];
      return [
        {
          userId: m.userId,
          email,
          role: { id: m.role.id, name: m.role.name },
          joinedAt: m.joinedAt.toISOString(),
        },
      ];
    });
  }
}
