import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { TenantTx } from '../../../platform/database/tenant-db.js';
import { hashInviteToken, INVITE_TTL_MS, newInviteToken } from '../domain/invite-token.js';
import {
  type PlatformInvitationRecord,
  PlatformInvitationsRepository,
} from '../infrastructure/platform-invitations.repository.js';
import type { PlatformRoleRecord } from '../infrastructure/platform-roles.repository.js';
import { invalidLink } from './store-invitations.service.js';

export type { PlatformInvitationRecord } from '../infrastructure/platform-invitations.repository.js';

/**
 * The building blocks for invitations to StoreGrid's staff (R16), for the platform-team module:
 * the platform twin of StoreInvitationsService. The same token rules (Step 9): 32 random bytes,
 * only the hash saved, 7 days, works once.
 */
@Injectable()
export class PlatformInvitationsService {
  constructor(private readonly invitations: PlatformInvitationsRepository) {}

  /**
   * Saves a waiting invite and returns it with its secret token. The token exists only in this
   * answer (for the link); the table keeps its hash. 409 if this email already has a waiting
   * invite; an expired one is removed first, so the person can simply be invited again.
   */
  async create(
    tx: TenantTx,
    input: { email: string; role: PlatformRoleRecord; invitedById: string; now: Date },
  ): Promise<{ invitation: PlatformInvitationRecord; token: string }> {
    await this.invitations.deleteExpired(tx, input.email, input.now);

    const { token, tokenHash } = newInviteToken();
    const expiresAt = new Date(input.now.getTime() + INVITE_TTL_MS);
    const created = await this.invitations.create(tx, {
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
    const invitation: PlatformInvitationRecord = {
      id: created.id,
      email: input.email,
      role: { id: input.role.id, name: input.role.name, permissions: input.role.permissions },
      invitedById: input.invitedById,
      expiresAt,
      createdAt: input.now,
    };
    return { invitation, token };
  }

  /** The invite behind a link, if it is waiting and unexpired; the same 404 for every bad link. */
  async findByToken(tx: TenantTx, token: string, now: Date): Promise<PlatformInvitationRecord> {
    const found = await this.invitations.findValidByTokenHash(tx, hashInviteToken(token), now);
    if (!found) throw invalidLink();
    return found;
  }

  /** Uses the invite up: deleted, so the link works only once. 404 if someone was faster. */
  async consume(tx: TenantTx, invitation: PlatformInvitationRecord, now: Date): Promise<void> {
    if (!(await this.invitations.consume(tx, invitation.id, now))) throw invalidLink();
  }

  list(tx: TenantTx): Promise<PlatformInvitationRecord[]> {
    return this.invitations.list(tx);
  }

  async find(tx: TenantTx, invitationId: string): Promise<PlatformInvitationRecord> {
    const found = await this.invitations.findById(tx, invitationId);
    if (!found) throw new NotFoundException('Invitation not found.');
    return found;
  }

  /** 404 if someone else revoked or accepted it in the meantime. */
  async revoke(tx: TenantTx, invitation: PlatformInvitationRecord): Promise<void> {
    if (!(await this.invitations.delete(tx, invitation.id))) {
      throw new NotFoundException('Invitation not found.');
    }
  }
}
