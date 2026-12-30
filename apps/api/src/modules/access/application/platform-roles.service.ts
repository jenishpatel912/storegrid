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
import type { PlatformPermission } from '../domain/permissions.js';
import { PlatformMembersRepository } from '../infrastructure/platform-members.repository.js';
import {
  type PlatformRoleRecord,
  PlatformRolesRepository,
} from '../infrastructure/platform-roles.repository.js';

export type { PlatformRoleRecord } from '../infrastructure/platform-roles.repository.js';

const NAME_TAKEN = () =>
  new FieldErrorsException(409, 'A platform role with this name already exists.', [
    { in: 'body', field: 'name', message: 'Already used by another role.' },
  ]);

/**
 * The building blocks for platform roles (R16), for the platform-team module's use cases: the
 * platform twin of StoreRolesService. Every method takes the caller's transaction, so a use case
 * does its steps and its audit entry in one transaction.
 */
@Injectable()
export class PlatformRolesService {
  constructor(
    private readonly context: StoreContext,
    private readonly roles: PlatformRolesRepository,
    private readonly members: PlatformMembersRepository,
  ) {}

  /** The platform permissions with descriptions, for the role editor's checkboxes. */
  permissionCatalog(tx: TenantTx) {
    return this.roles.permissionCatalog(tx);
  }

  /**
   * 403 unless every list in `wanted` is at or below the caller's own platform permissions, read
   * inside the use case's transaction (the caller's role as it is right now).
   */
  async assertCanGrant(tx: TenantTx, ...wanted: (readonly PlatformPermission[])[]): Promise<void> {
    const mine = await this.members.permissionsOf(tx, this.requireUserId());
    if (!canGrant(mine, ...wanted)) {
      throw new ForbiddenException('You cannot grant permissions you do not have yourself.');
    }
  }

  list(tx: TenantTx) {
    return this.roles.list(tx);
  }

  async create(tx: TenantTx, input: { name: string; permissions: PlatformPermission[] }) {
    const created = await this.roles.create(tx, input);
    if (!created) throw NAME_TAKEN();
    return { id: created.id, name: input.name, isSystem: false, permissions: input.permissions };
  }

  /**
   * The role, locked for the rest of the transaction. 404 if there is no such role; 409 for Super
   * Admin, which always has every platform permission and is never changed.
   */
  async findForChange(tx: TenantTx, roleId: string): Promise<PlatformRoleRecord> {
    const role = await this.roles.findAndLock(tx, roleId);
    if (!role) throw new NotFoundException('Role not found.');
    if (role.isSystem) {
      throw new ConflictException('The Super Admin role cannot be changed or deleted.');
    }
    return role;
  }

  async update(
    tx: TenantTx,
    role: PlatformRoleRecord,
    changes: { name?: string; permissions?: PlatformPermission[] },
  ): Promise<PlatformRoleRecord> {
    if (!(await this.roles.update(tx, role.id, changes))) throw NAME_TAKEN();
    return {
      ...role,
      name: changes.name ?? role.name,
      permissions: changes.permissions ?? role.permissions,
    };
  }

  /**
   * 409 while someone holds the role or a waiting invitation uses it (R16, as R14). The foreign
   * keys (RESTRICT) refuse too; this gives the friendly message. `role` is locked, so nobody can be
   * given it between the check and the delete.
   */
  async delete(tx: TenantTx, role: PlatformRoleRecord): Promise<void> {
    if (await this.roles.isInUse(tx, role.id)) {
      throw new ConflictException(
        'People hold this role or are invited with it. Assign them another role first.',
      );
    }
    await this.roles.delete(tx, role.id);
  }

  private requireUserId(): string {
    const userId = this.context.userId;
    // Admin routes run after the AuthGuard and the platform guard: a user is always set here.
    if (!userId) throw new Error('No signed-in user in the request context.');
    return userId;
  }
}
