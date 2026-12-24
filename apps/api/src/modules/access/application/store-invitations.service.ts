import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { StoreContext } from '../../../platform/database/store-context.js';
import type { TenantTx } from '../../../platform/database/tenant-db.js';
import { hashInviteToken, INVITE_TTL_MS, newInviteToken } from '../domain/invite-token.js';
import {
  type InvitationRecord,
  InvitationsRepository,
} from '../infrastructure/invitations.repository.js';
import type { RoleRecord } from '../infrastructure/roles.repository.js';

export type { InvitationRecord } from '../infrastructure/invitations.repository.js';

/**
 * One answer for every bad link: unknown, used, revoked, expired, or for another store. Someone
 * guessing links learns nothing about which invites exist.
 */
export const invalidLink = () =>
  new NotFoundException('This invite link is not valid or has expired.');

/**
 * The building blocks for a store's invitations, for the team module's use cases. Every method
 * takes the caller's transaction, which must be in the current store (TenantDb.run).
 */
@Injectable()
export class StoreInvitationsService {
  constructor(
    private readonly context: StoreContext,
    private readonly invitations: InvitationsRepository,
  ) {}

  /**
   * Saves a waiting invite and returns it with its secret token. The token exists only in this
   * answer (for the link); the table keeps its hash. 409 if this email already has a waiting
   * invite here; an expired one is removed first, so the person can simply be invited again.
   */
  async create(
    tx: TenantTx,
    input: { email: string; role: RoleRecord; invitedById: string; now: Date },
  ): Promise<{ invitation: InvitationRecord; token: string }> {
    const storeId = this.context.requireStoreId();
    await this.invitations.deleteExpired(tx, storeId, input.email, input.now);

    const { token, tokenHash } = newInviteToken();
    const expiresAt = new Date(input.now.getTime() + INVITE_TTL_MS);
    const created = await this.invitations.create(tx, {
      storeId,
      email: input.email,
      roleId: input.role.id,
      invitedById: input.invitedById,
      tokenHash,
      expiresAt,
    });
    if (!created) {
      throw new ConflictException(
        'This email already has a waiting invitation. Revoke it first to send a new one.',
      );
    }
    const invitation: InvitationRecord = {
      id: created.id,
      email: input.email,
      role: { id: input.role.id, name: input.role.name, permissions: input.role.permissions },
      invitedById: input.invitedById,
      expiresAt,
      createdAt: input.now,
    };
    return { invitation, token };
  }

  /**
   * The invite behind a link, if it is waiting and unexpired. `tx` must be in the link's store:
   * a link with the wrong store finds nothing, because RLS hides the other store's invites.
   */
  async findByToken(tx: TenantTx, token: string, now: Date): Promise<InvitationRecord> {
    const found = await this.invitations.findValidByTokenHash(
      tx,
      this.context.requireStoreId(),
      hashInviteToken(token),
      now,
    );
    if (!found) throw invalidLink();
    return found;
  }

  /** Uses the invite up: deleted, so the link works only once. 404 if someone was faster. */
  async consume(tx: TenantTx, invitation: InvitationRecord, now: Date): Promise<void> {
    const consumed = await this.invitations.consume(
      tx,
      this.context.requireStoreId(),
      invitation.id,
      now,
    );
    if (!consumed) throw invalidLink();
  }

  list(tx: TenantTx): Promise<InvitationRecord[]> {
    return this.invitations.listInStore(tx, this.context.requireStoreId());
  }

  async find(tx: TenantTx, invitationId: string): Promise<InvitationRecord> {
    const found = await this.invitations.findById(tx, this.context.requireStoreId(), invitationId);
    if (!found) throw new NotFoundException('Invitation not found.');
    return found;
  }

  /** 404 if someone else revoked or accepted it in the meantime. */
  async revoke(tx: TenantTx, invitation: InvitationRecord): Promise<void> {
    const deleted = await this.invitations.delete(tx, this.context.requireStoreId(), invitation.id);
    if (!deleted) throw new NotFoundException('Invitation not found.');
  }
}
