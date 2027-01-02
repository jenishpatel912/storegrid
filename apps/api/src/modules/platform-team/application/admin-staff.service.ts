import { Injectable } from '@nestjs/common';
import { TenantDb } from '../../../platform/database/tenant-db.js';
import { PlatformRolesService } from '../../access/application/platform-roles.service.js';
import {
  PlatformStaffService,
  type PlatformStaffRecord,
} from '../../access/application/platform-staff.service.js';
import { AuditLog } from '../../audit/application/audit-log.service.js';
import { UsersService } from '../../identity/application/users.service.js';

export interface StaffView {
  userId: string;
  email: string;
  role: { id: string; name: string };
  joinedAt: string;
}

/**
 * The platform staff use cases (R16), the twin of the team module's MembersService. Each change
 * is one transaction: take the staff lock, read, check, change, write the audit entry.
 */
@Injectable()
export class AdminStaffService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly staff: PlatformStaffService,
    private readonly roles: PlatformRolesService,
    private readonly users: UsersService,
    private readonly audit: AuditLog,
  ) {}

  /** Everyone in one answer: StoreGrid's own staff is small. `{ staff }` leaves room for paging. */
  async list(): Promise<StaffView[]> {
    const staff = await this.tenantDb.runOnPlatform((tx) => this.staff.list(tx));
    return this.withEmails(staff);
  }

  async changeRole(userId: string, roleId: string): Promise<StaffView> {
    const changed = await this.tenantDb.runOnPlatform(async (tx) => {
      const member = await this.staff.findForChange(tx, userId);
      const role = await this.staff.findRole(tx, roleId);
      // Both sides: whom I touch (their current role) and what I give (the new role).
      await this.roles.assertCanGrant(tx, member.role.permissions, role.permissions);
      await this.staff.assertKeepsASuperAdmin(tx, member, role);
      const after = await this.staff.changeRole(tx, member, role);
      await this.audit.record(tx, 'platform.staff.role_changed', {
        data: {
          userId,
          from: { roleId: member.role.id, name: member.role.name },
          to: { roleId: role.id, name: role.name },
        },
      });
      return after;
    });
    const [view] = await this.withEmails([changed]);
    if (!view) throw new Error('A staff member without a user account.');
    return view;
  }

  async remove(userId: string): Promise<void> {
    await this.tenantDb.runOnPlatform(async (tx) => {
      const member = await this.staff.findForChange(tx, userId);
      await this.roles.assertCanGrant(tx, member.role.permissions);
      await this.staff.assertKeepsASuperAdmin(tx, member, null);
      await this.staff.remove(tx, member);
      await this.audit.record(tx, 'platform.staff.removed', {
        data: { userId, role: { roleId: member.role.id, name: member.role.name } },
      });
    });
  }

  /** Adds each person's email (identity owns `users`): one query for the whole list. */
  private async withEmails(staff: PlatformStaffRecord[]): Promise<StaffView[]> {
    const emails = await this.users.emailsByIds(staff.map((s) => s.userId));
    return staff.flatMap((s) => {
      const email = emails.get(s.userId);
      // Users are never deleted in Phase 1, so everyone has one; skip rather than guess.
      if (!email) return [];
      return [
        {
          userId: s.userId,
          email,
          role: { id: s.role.id, name: s.role.name },
          joinedAt: s.joinedAt.toISOString(),
        },
      ];
    });
  }
}
