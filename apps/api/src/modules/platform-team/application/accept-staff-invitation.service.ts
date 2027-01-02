import { ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { StoreContext } from '../../../platform/database/store-context.js';
import { TenantDb, type TenantTx } from '../../../platform/database/tenant-db.js';
import {
  type PlatformInvitationRecord,
  PlatformInvitationsService,
} from '../../access/application/platform-invitations.service.js';
import { PlatformStaffService } from '../../access/application/platform-staff.service.js';
import { invalidLink } from '../../access/application/store-invitations.service.js';
import type { PlatformPermission } from '../../access/domain/permissions.js';
import { AuditLog } from '../../audit/application/audit-log.service.js';
import type { ClientInfo, IssuedTokens } from '../../identity/application/sessions.service.js';
import { UsersService } from '../../identity/application/users.service.js';

/** The token part of `/staff-invite/{token}`. Anything else is not one of our links. */
const inviteToken = z.string().regex(/^[\w-]{43}$/);

export interface StaffInvitePreview {
  email: string;
  role: { name: string };
  expiresAt: string;
  /** Tells the page whether to offer "sign in and accept" or "choose a password". */
  accountExists: boolean;
}

export interface JoinedStaff {
  role: { id: string; name: string; permissions: PlatformPermission[] };
}

/**
 * Joining StoreGrid's staff from an invite link (R16), the twin of the team module's
 * AcceptInvitationService. No store in the link: platform invites have no RLS, so the token alone
 * finds the invite. Every bad link gets the same 404.
 */
@Injectable()
export class AcceptStaffInvitationService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly context: StoreContext,
    private readonly invitations: PlatformInvitationsService,
    private readonly staff: PlatformStaffService,
    private readonly users: UsersService,
    private readonly audit: AuditLog,
  ) {}

  /** "StoreGrid invites you as Support." Public: the secret link is the proof. Changes nothing. */
  async preview(token: string): Promise<StaffInvitePreview> {
    checkShape(token);
    const invitation = await this.tenantDb.runOnPlatform((tx) =>
      this.invitations.findByToken(tx, token, new Date()),
    );
    return {
      email: invitation.email,
      role: { name: invitation.role.name },
      expiresAt: invitation.expiresAt.toISOString(),
      accountExists: (await this.users.idByEmail(invitation.email)) !== null,
    };
  }

  /** A signed-in person accepts. Their account's email must be the invited email (Step 5). */
  async accept(token: string): Promise<JoinedStaff> {
    checkShape(token);
    const userId = this.requireUserId();
    const myEmail = (await this.users.emailsByIds([userId])).get(userId);

    const invitation = await this.tenantDb.runOnPlatform(async (tx) => {
      const now = new Date();
      const found = await this.invitations.findByToken(tx, token, now);
      if (found.email !== myEmail) {
        throw new ForbiddenException('This invite is for a different email address.');
      }
      await this.join(tx, found, userId, now);
      return found;
    });
    return { role: invitation.role };
  }

  /**
   * Someone new: chooses a password, and gets an account with the invited email (never one they
   * type), joins the staff, and is signed in. No store is created for them.
   */
  async signUp(
    token: string,
    password: string,
    client: ClientInfo,
  ): Promise<JoinedStaff & { user: { id: string; email: string }; tokens: IssuedTokens }> {
    checkShape(token);
    // Friendly answers first, before the slow password hash: is the link good, is the email free?
    const first = await this.tenantDb.runOnPlatform((tx) =>
      this.invitations.findByToken(tx, token, new Date()),
    );
    if ((await this.users.idByEmail(first.email)) !== null) throw accountExists();
    const passwordHash = await this.users.hashPassword(password);

    // One transaction: the account, the used-up invite, the staff row and the audit entry all
    // exist, or none do. Read the invite again: it may have been used or revoked meanwhile.
    const { user, invitation } = await this.tenantDb.runOnPlatform(async (tx) => {
      const now = new Date();
      const found = await this.invitations.findByToken(tx, token, now);
      const created = await this.users.createAccount(tx, found.email, passwordHash);
      if (!created) throw accountExists();
      // The new person is the one acting: the audit entry records them.
      this.context.setUser(created.id);
      await this.join(tx, found, created.id, now);
      return { user: created, invitation: found };
    });

    // After the commit, as in sign-up: if this failed, the account exists and they can sign in.
    const tokens = await this.users.startSession(user.id, client);
    return { role: invitation.role, user, tokens };
  }

  /** Used up, staff, recorded: the steps both ways of joining share. */
  private async join(
    tx: TenantTx,
    invitation: PlatformInvitationRecord,
    userId: string,
    now: Date,
  ): Promise<void> {
    await this.invitations.consume(tx, invitation, now);
    await this.staff.add(tx, {
      userId,
      roleId: invitation.role.id,
      invitedById: invitation.invitedById,
    });
    await this.audit.record(tx, 'platform.invitation.accepted', {
      data: {
        invitationId: invitation.id,
        email: invitation.email,
        roleId: invitation.role.id,
        roleName: invitation.role.name,
        invitedById: invitation.invitedById,
      },
    });
  }

  private requireUserId(): string {
    const userId = this.context.userId;
    if (!userId) throw new Error('No signed-in user in the request context.');
    return userId;
  }
}

/** A link that cannot be ours gets the same 404, not a 400: a guesser learns nothing. */
function checkShape(token: string): void {
  if (!inviteToken.safeParse(token).success) throw invalidLink();
}

const accountExists = () =>
  new ConflictException(
    'An account with this email already exists. Sign in to accept the invitation.',
  );
