import { ConflictException, Inject, Injectable, Logger } from '@nestjs/common';
import { ENV } from '../../../config/config.module.js';
import type { Env } from '../../../config/env.js';
import { StoreContext } from '../../../platform/database/store-context.js';
import { TenantDb } from '../../../platform/database/tenant-db.js';
import {
  type PlatformInvitationRecord,
  PlatformInvitationsService,
} from '../../access/application/platform-invitations.service.js';
import { PlatformRolesService } from '../../access/application/platform-roles.service.js';
import { PlatformStaffService } from '../../access/application/platform-staff.service.js';
import { AuditLog } from '../../audit/application/audit-log.service.js';
import { UsersService } from '../../identity/application/users.service.js';

export interface PlatformInvitationView {
  id: string;
  email: string;
  role: { id: string; name: string };
  invitedBy: { userId: string; email: string | null };
  expiresAt: string;
  /** An expired invite stays listed until someone invites the same email again or revokes it. */
  expired: boolean;
}

/**
 * Inviting people to work for StoreGrid (R16), the twin of the team module's InvitationsService.
 * The link is never returned to the inviter (Step 9, answer 2): until emails are sent (Phase 2)
 * it is written to the API log, and only outside production.
 */
@Injectable()
export class AdminInvitationsService {
  private readonly logger = new Logger('PlatformInvitations');

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly tenantDb: TenantDb,
    private readonly context: StoreContext,
    private readonly invitations: PlatformInvitationsService,
    private readonly staff: PlatformStaffService,
    private readonly roles: PlatformRolesService,
    private readonly users: UsersService,
    private readonly audit: AuditLog,
  ) {}

  async create(email: string, roleId: string): Promise<PlatformInvitationView> {
    const inviterId = this.requireUserId();
    // users belongs to identity: looked up before the transaction, as on the store side.
    const existingUserId = await this.users.idByEmail(email);

    const { invitation, token } = await this.tenantDb.runOnPlatform(async (tx) => {
      const role = await this.staff.findRole(tx, roleId);
      await this.roles.assertCanGrant(tx, role.permissions);
      if (existingUserId && (await this.staff.isStaff(tx, existingUserId))) {
        throw new ConflictException('This person is already platform staff.');
      }
      const created = await this.invitations.create(tx, {
        email,
        role,
        invitedById: inviterId,
        now: new Date(),
      });
      await this.audit.record(tx, 'platform.invitation.created', {
        data: { invitationId: created.invitation.id, email, roleId: role.id, roleName: role.name },
      });
      return created;
    });

    // After the commit: a link is only ever written for an invite that was really saved.
    this.sendLink(email, `${this.webOrigin()}/staff-invite/${token}`);
    const [view] = await this.toViews([invitation]);
    if (!view) throw new Error('The new invitation could not be shown.');
    return view;
  }

  async list(): Promise<PlatformInvitationView[]> {
    const invitations = await this.tenantDb.runOnPlatform((tx) => this.invitations.list(tx));
    return this.toViews(invitations);
  }

  async revoke(invitationId: string): Promise<void> {
    await this.tenantDb.runOnPlatform(async (tx) => {
      const invitation = await this.invitations.find(tx, invitationId);
      // Touch only what you have: a Staff manager cannot cancel an invite to become Super Admin.
      await this.roles.assertCanGrant(tx, invitation.role.permissions);
      await this.invitations.revoke(tx, invitation);
      await this.audit.record(tx, 'platform.invitation.revoked', {
        data: { invitationId, email: invitation.email, roleId: invitation.role.id },
      });
    });
  }

  /**
   * Stands in for an email until Phase 2. Outside production the whole link is logged, so it can
   * be opened in development; in production a working secret in a log line would be readable by
   * anyone with log access, so only the fact is logged.
   */
  private sendLink(email: string, link: string): void {
    if (this.env.NODE_ENV === 'production') {
      this.logger.log(
        `Platform invitation created for ${email}; email delivery arrives in Phase 2.`,
      );
      return;
    }
    this.logger.log(`Platform invitation link for ${email}: ${link}`);
  }

  /** The website's address: the first allowed web origin (WEB_ORIGINS). */
  private webOrigin(): string {
    const [origin] = this.env.WEB_ORIGINS;
    if (!origin) throw new Error('WEB_ORIGINS is empty.');
    return origin;
  }

  private async toViews(
    invitations: PlatformInvitationRecord[],
  ): Promise<PlatformInvitationView[]> {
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
