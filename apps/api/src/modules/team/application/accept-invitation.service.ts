import { ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { StoreContext } from '../../../platform/database/store-context.js';
import { TenantDb, type TenantTx } from '../../../platform/database/tenant-db.js';
import {
  type InvitationRecord,
  invalidLink,
  StoreInvitationsService,
} from '../../access/application/store-invitations.service.js';
import { StoreMembersService } from '../../access/application/store-members.service.js';
import type { StorePermission } from '../../access/domain/permissions.js';
import { AuditLog } from '../../audit/application/audit-log.service.js';
import type { ClientInfo, IssuedTokens } from '../../identity/application/sessions.service.js';
import { UsersService } from '../../identity/application/users.service.js';
import { StoresService } from '../../stores/application/stores.service.js';

/** The two parts of `/invite/{storeId}/{token}`. Anything else is not one of our links. */
const inviteLink = z.object({ storeId: z.uuid(), token: z.string().regex(/^[\w-]{43}$/) });

export interface InvitePreview {
  store: { name: string };
  email: string;
  role: { name: string };
  expiresAt: string;
  /** Tells the page whether to offer "sign in and accept" or "choose a password". */
  accountExists: boolean;
}

export interface JoinedStore {
  store: { id: string; slug: string; name: string };
  role: { id: string; name: string; permissions: StorePermission[] };
}

/**
 * Joining a store from an invite link (R3). The link's store becomes this request's store, so
 * the invite is looked up under that store's Row-Level Security: a link with the wrong store
 * finds nothing. Every bad link gets the same 404.
 */
@Injectable()
export class AcceptInvitationService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly context: StoreContext,
    private readonly invitations: StoreInvitationsService,
    private readonly members: StoreMembersService,
    private readonly users: UsersService,
    private readonly stores: StoresService,
    private readonly audit: AuditLog,
  ) {}

  /** "Acme invites you as Picker." Public: the secret link is the proof. Changes nothing. */
  async preview(storeId: string, token: string): Promise<InvitePreview> {
    this.enterLinkStore(storeId, token);
    const invitation = await this.tenantDb.run((tx) =>
      this.invitations.findByToken(tx, token, new Date()),
    );
    const store = await this.stores.get(storeId);
    return {
      store: { name: store.name },
      email: invitation.email,
      role: { name: invitation.role.name },
      expiresAt: invitation.expiresAt.toISOString(),
      accountExists: (await this.users.idByEmail(invitation.email)) !== null,
    };
  }

  /** A signed-in person accepts. Their account's email must be the invited email (Step 5). */
  async accept(storeId: string, token: string): Promise<JoinedStore> {
    this.enterLinkStore(storeId, token);
    const userId = this.requireUserId();
    const myEmail = (await this.users.emailsByIds([userId])).get(userId);

    const invitation = await this.tenantDb.run(async (tx) => {
      const now = new Date();
      const found = await this.invitations.findByToken(tx, token, now);
      if (found.email !== myEmail) {
        throw new ForbiddenException('This invite is for a different email address.');
      }
      await this.join(tx, found, userId, now);
      return found;
    });
    return this.joined(storeId, invitation);
  }

  /**
   * Someone new: chooses a password, and gets an account with the invited email (never one they
   * type), joins the store, and is signed in. No store is created for them.
   */
  async signUp(
    storeId: string,
    token: string,
    password: string,
    client: ClientInfo,
  ): Promise<JoinedStore & { user: { id: string; email: string }; tokens: IssuedTokens }> {
    this.enterLinkStore(storeId, token);
    // Friendly answers first, before the slow password hash: is the link good, is the email free?
    const first = await this.tenantDb.run((tx) =>
      this.invitations.findByToken(tx, token, new Date()),
    );
    if ((await this.users.idByEmail(first.email)) !== null) throw accountExists();
    const passwordHash = await this.users.hashPassword(password);

    // One transaction: the account, the used-up invite, the membership and the audit entry all
    // exist, or none do. Read the invite again: it may have been used or revoked meanwhile.
    const { user, invitation } = await this.tenantDb.run(async (tx) => {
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
    return { ...(await this.joined(storeId, invitation)), user, tokens };
  }

  /** Used up, member, recorded: the steps both ways of joining share. */
  private async join(tx: TenantTx, invitation: InvitationRecord, userId: string, now: Date) {
    await this.invitations.consume(tx, invitation, now);
    await this.members.add(tx, userId, invitation.role.id);
    await this.audit.record(tx, 'store.invitation.accepted', {
      storeId: this.context.requireStoreId(),
      data: {
        invitationId: invitation.id,
        email: invitation.email,
        roleId: invitation.role.id,
        roleName: invitation.role.name,
        invitedById: invitation.invitedById,
      },
    });
  }

  private async joined(storeId: string, invitation: InvitationRecord): Promise<JoinedStore> {
    const store = await this.stores.get(storeId);
    return { store: { id: store.id, slug: store.slug, name: store.name }, role: invitation.role };
  }

  /** A link that cannot be ours (not a UUID, wrong token shape) gets the same 404, not a 400. */
  private enterLinkStore(storeId: string, token: string): void {
    if (!inviteLink.safeParse({ storeId, token }).success) throw invalidLink();
    this.context.setStore(storeId);
  }

  private requireUserId(): string {
    const userId = this.context.userId;
    if (!userId) throw new Error('No signed-in user in the request context.');
    return userId;
  }
}

const accountExists = () =>
  new ConflictException(
    'An account with this email already exists. Sign in to accept the invitation.',
  );
