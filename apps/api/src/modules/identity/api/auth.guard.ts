import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { IS_PUBLIC } from '../../../common/public.decorator.js';
import { StoreContext } from '../../../platform/database/store-context.js';
import { AccessTokens } from '../infrastructure/access-tokens.js';

/**
 * Registered globally (identity.module.ts), so every route needs a valid access token unless it is
 * marked @Public(): a new controller is protected without anyone remembering to protect it.
 * No database: the token's signature is the proof. A signed-out token works until it expires
 * (at most 15 minutes); store access is checked live from Step 8 on, so that window stays small.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly accessTokens: AccessTokens,
    private readonly context: StoreContext,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // The handler's label first, then the controller's (a whole controller can be public).
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const http = context.switchToHttp();
    const token = bearerToken(http.getRequest<Request>());
    const claims = token ? await this.accessTokens.verify(token) : null;
    if (!claims) {
      // RFC 6750: tells the client which kind of credential is expected (and, if one was sent,
      // that it is not valid, so the web app knows to refresh).
      http
        .getResponse<Response>()
        .setHeader('WWW-Authenticate', token ? 'Bearer error="invalid_token"' : 'Bearer');
      throw new UnauthorizedException(
        token ? 'The access token is not valid or has expired.' : 'Please sign in.',
      );
    }
    // From here on, any code in this request can read who is asking (and TenantDb sends it to
    // Postgres as app.user_id).
    this.context.setUser(claims.userId);
    return true;
  }
}

/** The token from `Authorization: Bearer <token>`, or undefined. */
function bearerToken(req: Request): string | undefined {
  const match = /^Bearer ([\w.~+/-]+=*)$/i.exec(req.get('authorization') ?? '');
  return match?.[1];
}
