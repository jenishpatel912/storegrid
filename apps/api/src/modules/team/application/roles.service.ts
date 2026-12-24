import { Injectable } from '@nestjs/common';
import { StoreContext } from '../../../platform/database/store-context.js';
import { TenantDb } from '../../../platform/database/tenant-db.js';
import { StoreRolesService } from '../../access/application/store-roles.service.js';
import type { StorePermission } from '../../access/domain/permissions.js';
import { AuditLog } from '../../audit/application/audit-log.service.js';

/**
 * The role use cases (R14). Each one is a short recipe, run in one transaction in the current
 * store: lock or read, check "at or below my level", change, write the audit entry. If any step
 * fails, nothing of it is saved.
 */
@Injectable()
export class RolesService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly context: StoreContext,
    private readonly roles: StoreRolesService,
    private readonly audit: AuditLog,
  ) {}

  /** No store needed: the list is the same everywhere. */
  permissionCatalog() {
    return this.tenantDb.runForCurrentUser((tx) => this.roles.permissionCatalog(tx));
  }

  list() {
    return this.tenantDb.run((tx) => this.roles.list(tx));
  }

  create(input: { name: string; permissions: StorePermission[] }) {
    return this.tenantDb.run(async (tx) => {
      await this.roles.assertCanGrant(tx, input.permissions);
      const role = await this.roles.create(tx, input);
      await this.audit.record(tx, 'store.role.created', {
        storeId: this.context.requireStoreId(),
        data: { roleId: role.id, name: role.name, permissions: role.permissions },
      });
      return role;
    });
  }

  update(roleId: string, changes: { name?: string; permissions?: StorePermission[] }) {
    return this.tenantDb.run(async (tx) => {
      const before = await this.roles.findForChange(tx, roleId);
      // Both sides: the role as it is (whom I touch) and as it will be (what I give).
      await this.roles.assertCanGrant(tx, before.permissions, changes.permissions ?? []);
      const after = await this.roles.update(tx, before, changes);
      await this.audit.record(tx, 'store.role.updated', {
        storeId: this.context.requireStoreId(),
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
    return this.tenantDb.run(async (tx) => {
      const role = await this.roles.findForChange(tx, roleId);
      await this.roles.assertCanGrant(tx, role.permissions);
      await this.roles.delete(tx, role);
      await this.audit.record(tx, 'store.role.deleted', {
        storeId: this.context.requireStoreId(),
        data: { roleId, name: role.name, permissions: role.permissions },
      });
    });
  }
}
