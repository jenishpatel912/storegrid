import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { Public } from '../../../common/public.decorator.js';
import { type IssuedTokens, SessionsService } from '../application/sessions.service.js';
import { LoginService } from '../application/login.service.js';
import { type SignUpResult, SignUpService } from '../application/sign-up.service.js';
import { type LoginInput, loginSchema } from './login.schema.js';
import {
  clearRefreshCookie,
  clientInfo,
  refreshTokenOf,
  setRefreshCookie,
} from './refresh-cookie.js';
import { type SignUpInput, signUpSchema } from './sign-up.schema.js';
import { TrustedOriginGuard } from './trusted-origin.guard.js';

// Each route opens itself with @Public(): the cookie endpoints prove who you are with the refresh
// cookie, not an access token. A future /auth route stays locked unless marked.
@Controller('auth')
export class AuthController {
  constructor(
    private readonly signUpService: SignUpService,
    private readonly loginService: LoginService,
    private readonly sessions: SessionsService,
  ) {}

  /** 201 Created: a user and a store now exist, and the new owner is signed in. */
  @Post('signup')
  @Public()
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
  @Public()
  @HttpCode(HttpStatus.OK)
  async login(
    @Body({ schema: loginSchema }) body: LoginInput,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { user, tokens } = await this.loginService.login(body, clientInfo(req));
    return { ...issue(res, tokens), user: { id: user.id, email: user.email } };
  }

  /** A new access token for the refresh cookie. The web app calls this when its token expires. */
  @Post('refresh')
  @Public()
  @HttpCode(HttpStatus.OK)
  @UseGuards(TrustedOriginGuard)
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    try {
      const tokens = await this.sessions.refresh(refreshTokenOf(req));
      if ('refreshToken' in tokens) return issue(res, tokens);
      return { accessToken: tokens.accessToken, tokenType: 'Bearer', expiresIn: tokens.expiresIn };
    } catch (error) {
      // A dead refresh cookie is useless: tell the browser to drop it.
      if (error instanceof UnauthorizedException) clearRefreshCookie(res);
      throw error;
    }
  }

  /** Signs out this device. 204 even if already signed out: the result is the same. */
  @Post('logout')
  @Public()
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(TrustedOriginGuard)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    await this.sessions.logout(refreshTokenOf(req));
    clearRefreshCookie(res);
  }

  /** Signs out every device ("I lost my phone"). Needs a valid refresh cookie. */
  @Post('logout-all')
  @Public()
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(TrustedOriginGuard)
  async logoutAll(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    await this.sessions.logoutEverywhere(refreshTokenOf(req));
    clearRefreshCookie(res);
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
