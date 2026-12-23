import { Body, Controller, HttpCode, HttpStatus, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { IssuedTokens } from '../application/sessions.service.js';
import { LoginService } from '../application/login.service.js';
import { type SignUpResult, SignUpService } from '../application/sign-up.service.js';
import { type LoginInput, loginSchema } from './login.schema.js';
import { clientInfo, setRefreshCookie } from './refresh-cookie.js';
import { type SignUpInput, signUpSchema } from './sign-up.schema.js';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly signUpService: SignUpService,
    private readonly loginService: LoginService,
  ) {}

  /** 201 Created: a user and a store now exist, and the new owner is signed in. */
  @Post('signup')
  async signUp(
    @Body({ schema: signUpSchema }) body: SignUpInput,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.signUpService.signUp(body, clientInfo(req));
    return { ...issue(res, result.tokens), ...toSignUpResponse(result) };
  }

  /** 200, not 201: signing in creates no resource the caller can fetch. */
  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(
    @Body({ schema: loginSchema }) body: LoginInput,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { user, tokens } = await this.loginService.login(body, clientInfo(req));
    return { ...issue(res, tokens), user: { id: user.id, email: user.email } };
  }
}

/**
 * The access token goes in the body (the web app keeps it in memory); the refresh token only in
 * the httpOnly cookie, never in the body, so page scripts never see it.
 */
function issue(res: Response, tokens: IssuedTokens) {
  setRefreshCookie(res, tokens.refreshToken, tokens.refreshExpiresAt);
  return { accessToken: tokens.accessToken, tokenType: 'Bearer', expiresIn: tokens.expiresIn };
}

/** Picks the fields to send explicitly, so a field added to the result is never sent by accident. */
function toSignUpResponse({ user, store }: SignUpResult) {
  return {
    user: { id: user.id, email: user.email },
    store: { id: store.id, slug: store.slug, name: store.name, currency: store.currency },
  };
}
