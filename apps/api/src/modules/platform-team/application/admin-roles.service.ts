import { Injectable } from '@nestjs/common';
import { TenantDb } from '../../../platform/database/tenant-db.js';
import { PlatformRolesService } from '../../access/application/platform-roles.service.js';
import type { PlatformPermission } from '../../access/domain/permissions.js';
import { AuditLog } from '../../audit/application/audit-log.service.js';

/**
 * The platform role use cases (R16), the twin of the team module's RolesService. Each is one
 * transaction on the platform tables (no store): lock or read, check "at or below my level",
 * change, write the audit entry. If any step fails, nothing of it is saved.
 */
@Injectable()
export class AdminRolesService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly roles: PlatformRolesService,
    private readonly audit: AuditLog,
  ) {}

  permissionCatalog() {
    return this.tenantDb.runOnPlatform((tx) => this.roles.permissionCatalog(tx));
  }

  list() {
    return this.tenantDb.runOnPlatform((tx) => this.roles.list(tx));
  }

  create(input: { name: string; permissions: PlatformPermission[] }) {
    return this.tenantDb.runOnPlatform(async (tx) => {
      await this.roles.assertCanGrant(tx, input.permissions);
      const role = await this.roles.create(tx, input);
      await this.audit.record(tx, 'platform.role.created', {
        data: { roleId: role.id, name: role.name, permissions: role.permissions },
      });
      return role;
    });
  }

  update(roleId: string, changes: { name?: string; permissions?: PlatformPermission[] }) {
    return this.tenantDb.runOnPlatform(async (tx) => {
      const before = await this.roles.findForChange(tx, roleId);
      // Both sides: the role as it is (whom I touch) and as it will be (what I give).
      await this.roles.assertCanGrant(tx, before.permissions, changes.permissions ?? []);
      const after = await this.roles.update(tx, before, changes);
      await this.audit.record(tx, 'platform.role.updated', {
        data: {
          roleId,
          before: { name: before.name, permissions: before.permissions },
          after: { name: after.name, permissions: after.permissions },
        },
      });
      return after;
    });
  }

  delete(roleId: string) {
    return this.tenantDb.runOnPlatform(async (tx) => {
      const role = await this.roles.findForChange(tx, roleId);
      await this.roles.assertCanGrant(tx, role.permissions);
      await this.roles.delete(tx, role);
      await this.audit.record(tx, 'platform.role.deleted', {
        data: { roleId, name: role.name, permissions: role.permissions },
      });
    });
  }
}
