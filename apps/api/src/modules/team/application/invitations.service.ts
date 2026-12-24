import { ConflictException, Inject, Injectable, Logger } from '@nestjs/common';
import { ENV } from '../../../config/config.module.js';
import type { Env } from '../../../config/env.js';
import { StoreContext } from '../../../platform/database/store-context.js';
import { TenantDb } from '../../../platform/database/tenant-db.js';
import {
  type InvitationRecord,
  StoreInvitationsService,
} from '../../access/application/store-invitations.service.js';
import { StoreMembersService } from '../../access/application/store-members.service.js';
import { StoreRolesService } from '../../access/application/store-roles.service.js';
import { AuditLog } from '../../audit/application/audit-log.service.js';
import { UsersService } from '../../identity/application/users.service.js';

export interface InvitationView {
  id: string;
  email: string;
  role: { id: string; name: string };
  invitedBy: { userId: string; email: string | null };
  expiresAt: string;
  /** An expired invite stays listed until someone invites the same email again or revokes it. */
  expired: boolean;
}

/**
 * Sending and revoking invitations (R3). Each is a short recipe in one transaction in the current
 * store. The link is never returned to the inviter (Step 9, answer 2): until emails are sent
 * (Phase 2) it is written to the API log.
 */
@Injectable()
export class InvitationsService {
  private readonly logger = new Logger('Invitations');

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly tenantDb: TenantDb,
    private readonly context: StoreContext,
    private readonly invitations: StoreInvitationsService,
    private readonly members: StoreMembersService,
    private readonly roles: StoreRolesService,
    private readonly users: UsersService,
    private readonly audit: AuditLog,
  ) {}

  async create(email: string, roleId: string): Promise<InvitationView> {
    const storeId = this.context.requireStoreId();
    const inviterId = this.requireUserId();
    // users has no RLS and belongs to identity: looked up before the store transaction.
    const existingUserId = await this.users.idByEmail(email);

    const { invitation, token } = await this.tenantDb.run(async (tx) => {
      const role = await this.members.findRole(tx, roleId);
      await this.roles.assertCanGrant(tx, role.permissions);
      if (existingUserId && (await this.members.isMember(tx, existingUserId))) {
        throw new ConflictException('This person is already a member of the store.');
      }
      const created = await this.invitations.create(tx, {
        email,
        role,
        invitedById: inviterId,
        now: new Date(),
      });
      await this.audit.record(tx, 'store.invitation.created', {
        storeId,
        data: { invitationId: created.invitation.id, email, roleId: role.id, roleName: role.name },
      });
      return created;
    });

    // After the commit: a link is only ever written for an invite that was really saved.
    this.sendLink(email, `${this.webOrigin()}/invite/${storeId}/${token}`);
    const [view] = await this.toViews([invitation]);
    if (!view) throw new Error('The new invitation could not be shown.');
    return view;
  }

  async list(): Promise<InvitationView[]> {
    const invitations = await this.tenantDb.run((tx) => this.invitations.list(tx));
    return this.toViews(invitations);
  }

  async revoke(invitationId: string): Promise<void> {
    await this.tenantDb.run(async (tx) => {
      const invitation = await this.invitations.find(tx, invitationId);
      // Touch only what you have: a Lead cannot cancel an Owner's invitation to another Owner.
      await this.roles.assertCanGrant(tx, invitation.role.permissions);
      await this.invitations.revoke(tx, invitation);
      await this.audit.record(tx, 'store.invitation.revoked', {
        storeId: this.context.requireStoreId(),
        data: { invitationId, email: invitation.email, roleId: invitation.role.id },
      });
    });
  }

  /**
   * Stands in for an email until Phase 2 (R3). Outside production the whole link is logged, so
   * it can be opened in development. In production a log line with a working secret would be
   * readable by anyone with log access, so only the fact is logged there.
   */
  private sendLink(email: string, link: string): void {
    if (this.env.NODE_ENV === 'production') {
      this.logger.log(`Invitation created for ${email}; email delivery arrives in Phase 2.`);
      return;
    }
    this.logger.log(`Invitation link for ${email}: ${link}`);
  }

  /** The dashboard's address: the first allowed web origin (WEB_ORIGINS). */
  private webOrigin(): string {
    const [origin] = this.env.WEB_ORIGINS;
    if (!origin) throw new Error('WEB_ORIGINS is empty.');
    return origin;
  }

  private async toViews(invitations: InvitationRecord[]): Promise<InvitationView[]> {
    const emails = await this.users.emailsByIds([
      ...new Set(invitations.map((i) => i.invitedById)),
    ]);
    const now = Date.now();
    return invitations.map((i) => ({
      id: i.id,
      email: i.email,
      role: { id: i.role.id, name: i.role.name },
      invitedBy: { userId: i.invitedById, email: emails.get(i.invitedById) ?? null },
      expiresAt: i.expiresAt.toISOString(),
      expired: i.expiresAt.getTime() <= now,
    }));
  }

  private requireUserId(): string {
    const userId = this.context.userId;
    if (!userId) throw new Error('No signed-in user in the request context.');
    return userId;
  }
}
