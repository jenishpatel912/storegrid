import { Body, Controller, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { Public } from '../../../common/public.decorator.js';
import { SignedIn } from '../../../common/signed-in.decorator.js';
import { clientInfo, issueTokens } from '../../identity/api/refresh-cookie.js';
import { signUpSchema } from '../../identity/api/sign-up.schema.js';
import { AcceptInvitationService } from '../application/accept-invitation.service.js';

/** The same password rules as sign-up. The email is never sent: it comes from the invite. */
const inviteSignUpSchema = z.strictObject({ password: signUpSchema.shape.password });

/**
 * The invited person's side of an invite link. Not under /stores/{storeId}: they are not a
 * member yet, so no store guard can let them in. The link's secret is the proof instead.
 */
@Controller('invites/:storeId/:token')
export class InvitesController {
  constructor(private readonly invites: AcceptInvitationService) {}

  @Get()
  @Public()
  preview(@Param('storeId') storeId: string, @Param('token') token: string) {
    return this.invites.preview(storeId, token);
  }

  /** 200: joining creates no resource with its own URL. */
  @Post('accept')
  @SignedIn()
  @HttpCode(200)
  accept(@Param('storeId') storeId: string, @Param('token') token: string) {
    return this.invites.accept(storeId, token);
  }

  /** 201: a new account exists, and its owner is signed in. */
  @Post('signup')
  @Public()
  async signUp(
    @Param('storeId') storeId: string,
    @Param('token') token: string,
    @Body({ schema: inviteSignUpSchema }) body: z.infer<typeof inviteSignUpSchema>,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.invites.signUp(storeId, token, body.password, clientInfo(req));
    return {
      ...issueTokens(res, result.tokens),
      user: { id: result.user.id, email: result.user.email },
      store: result.store,
      role: result.role,
    };
  }
}
