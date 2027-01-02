import { Body, Controller, Delete, Get, HttpCode, Param, Post } from '@nestjs/common';
import { RequirePlatformPermission } from '../../access/api/platform-access.decorators.js';
import { AdminInvitationsService } from '../application/admin-invitations.service.js';
import {
  type CreatePlatformInvitationInput,
  createPlatformInvitationSchema,
  platformInvitationIdSchema,
} from './platform-invitation.schemas.js';

/** Waiting invitations to StoreGrid's staff (R16). Every route needs platform_members:manage. */
@Controller('admin/invitations')
export class AdminInvitationsController {
  constructor(private readonly invitations: AdminInvitationsService) {}

  /** 201 with the invitation, but never its link (it goes to the invited person only). */
  @Post()
  @RequirePlatformPermission('platform_members:manage')
  create(@Body({ schema: createPlatformInvitationSchema }) body: CreatePlatformInvitationInput) {
    return this.invitations.create(body.email, body.roleId);
  }

  @Get()
  @RequirePlatformPermission('platform_members:manage')
  async list() {
    return { invitations: await this.invitations.list() };
  }

  @Delete(':invitationId')
  @HttpCode(204)
  @RequirePlatformPermission('platform_members:manage')
  async revoke(
    @Param('invitationId', { schema: platformInvitationIdSchema }) invitationId: string,
  ) {
    await this.invitations.revoke(invitationId);
  }
}
