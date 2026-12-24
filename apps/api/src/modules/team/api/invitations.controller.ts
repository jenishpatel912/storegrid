import { Body, Controller, Delete, Get, HttpCode, Param, Post } from '@nestjs/common';
import { RequirePermission } from '../../access/api/store-access.decorators.js';
import { InvitationsService } from '../application/invitations.service.js';
import {
  type CreateInvitationInput,
  createInvitationSchema,
  invitationIdSchema,
} from './invitation.schemas.js';

/** A store's waiting invitations. Every route needs members:manage. */
@Controller('stores/:storeId/invitations')
export class InvitationsController {
  constructor(private readonly invitations: InvitationsService) {}

  /** 201 with the invitation, but never its link (it goes to the invited person only). */
  @Post()
  @RequirePermission('members:manage')
  create(@Body({ schema: createInvitationSchema }) body: CreateInvitationInput) {
    return this.invitations.create(body.email, body.roleId);
  }

  @Get()
  @RequirePermission('members:manage')
  async list() {
    return { invitations: await this.invitations.list() };
  }

  @Delete(':invitationId')
  @HttpCode(204)
  @RequirePermission('members:manage')
  async revoke(@Param('invitationId', { schema: invitationIdSchema }) invitationId: string) {
    await this.invitations.revoke(invitationId);
  }
}
