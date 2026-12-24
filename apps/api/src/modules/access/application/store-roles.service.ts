import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { FieldErrorsException } from '../../../common/field-errors.exception.js';
import { StoreContext } from '../../../platform/database/store-context.js';
import type { TenantTx } from '../../../platform/database/tenant-db.js';
import { canGrant } from '../domain/can-grant.js';
import type { StorePermission } from '../domain/permissions.js';
import { MembershipsRepository } from '../infrastructure/memberships.repository.js';
import { type RoleRecord, RolesRepository } from '../infrastructure/roles.repository.js';

export type { RoleRecord } from '../infrastructure/roles.repository.js';

const NAME_TAKEN = () =>
  new FieldErrorsException(409, 'A role with this name already exists in this store.', [
    { in: 'body', field: 'name', message: 'Already used by another role.' },
  ]);

/**
 * The building blocks for store roles, for the team module's use cases. Every method takes the
 * caller's transaction, which must be in the current store (TenantDb.run), so a use case can do
 * several steps and its audit entry in one transaction.
 */
@Injectable()
export class StoreRolesService {
  constructor(
    private readonly context: StoreContext,
    private readonly roles: RolesRepository,
    private readonly memberships: MembershipsRepository,
  ) {}

  /** The fixed permission list, for the role editor's checkboxes. */
  permissionCatalog(tx: TenantTx) {
    return this.roles.storePermissionCatalog(tx);
  }

  /**
   * 403 unless every list in `wanted` is at or below the caller's own permissions in this store.
   * Read inside the use case's transaction, so it is the caller's role as it is right now.
   */
  async assertCanGrant(tx: TenantTx, ...wanted: (readonly StorePermission[])[]): Promise<void> {
    const mine = await this.memberships.permissionsOf(
      tx,
      this.context.requireStoreId(),
      this.requireUserId(),
    );
    if (!canGrant(mine, ...wanted)) {
      throw new ForbiddenException('You cannot grant permissions you do not have yourself.');
    }
  }

  list(tx: TenantTx) {
    return this.roles.listInStore(tx);
  }

  async create(tx: TenantTx, input: { name: string; permissions: StorePermission[] }) {
    const created = await this.roles.createRole(tx, {
      storeId: this.context.requireStoreId(),
      name: input.name,
      isSystem: false,
      permissionKeys: input.permissions,
    });
    if (!created) throw NAME_TAKEN();
    return { id: created.id, name: input.name, isSystem: false, permissions: input.permissions };
  }

  /**
   * The role, locked for the rest of the transaction. 404 if this store has no such role;
   * 409 for the Owner role, which is always every permission (R3) and is never changed.
   */
  async findForChange(tx: TenantTx, roleId: string): Promise<RoleRecord> {
    const role = await this.roles.findAndLock(tx, roleId);
    if (!role) throw new NotFoundException('Role not found.');
    if (role.isSystem) throw new ConflictException('The Owner role cannot be changed or deleted.');
    return role;
  }

  async update(
    tx: TenantTx,
    role: RoleRecord,
    changes: { name?: string; permissions?: StorePermission[] },
  ): Promise<RoleRecord> {
    const saved = await this.roles.update(
      tx,
      { storeId: this.context.requireStoreId(), id: role.id },
      { name: changes.name, permissionKeys: changes.permissions },
    );
    if (!saved) throw NAME_TAKEN();
    return {
      ...role,
      name: changes.name ?? role.name,
      permissions: changes.permissions ?? role.permissions,
    };
  }

  /**
   * 409 while someone holds the role or a waiting invitation uses it (R14). The foreign keys
   * (RESTRICT) would refuse too; this check gives the friendly message. Because `role` is locked,
   * nobody can be given this role between the check and the delete.
   */
  async delete(tx: TenantTx, role: RoleRecord): Promise<void> {
    if (await this.roles.isInUse(tx, role.id)) {
      throw new ConflictException(
        'People hold this role or are invited with it. Assign them another role first.',
      );
    }
    await this.roles.delete(tx, role.id);
  }

  private requireUserId(): string {
    const userId = this.context.userId;
    // Store routes run after the AuthGuard and a store guard: a user is always set here.
    if (!userId) throw new Error('No signed-in user in the request context.');
    return userId;
  }
}
