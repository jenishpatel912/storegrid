import { Body, Controller, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { Public } from '../../../common/public.decorator.js';
import { SignedIn } from '../../../common/signed-in.decorator.js';
import { clientInfo, issueTokens } from '../../identity/api/refresh-cookie.js';
import { signUpSchema } from '../../identity/api/sign-up.schema.js';
import { AcceptStaffInvitationService } from '../application/accept-staff-invitation.service.js';

/** The same password rules as sign-up. The email is never sent: it comes from the invite. */
const inviteSignUpSchema = z.strictObject({ password: signUpSchema.shape.password });

/**
 * The invited person's side of a staff invite link. Not under /admin: they are not staff yet, and
 * the route scan keeps /admin for routes that need a platform permission. The secret is the proof.
 */
@Controller('staff-invites/:token')
export class StaffInvitesController {
  constructor(private readonly invites: AcceptStaffInvitationService) {}

  @Get()
  @Public()
  preview(@Param('token') token: string) {
    return this.invites.preview(token);
  }

  /** 200: joining creates no resource with its own URL. */
  @Post('accept')
  @SignedIn()
  @HttpCode(200)
  accept(@Param('token') token: string) {
    return this.invites.accept(token);
  }

  /** 201: a new account exists, and its owner is signed in. */
  @Post('signup')
  @Public()
  async signUp(
    @Param('token') token: string,
    @Body({ schema: inviteSignUpSchema }) body: z.infer<typeof inviteSignUpSchema>,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.invites.signUp(token, body.password, clientInfo(req));
    return {
      ...issueTokens(res, result.tokens),
      user: { id: result.user.id, email: result.user.email },
      role: result.role,
    };
  }
}
