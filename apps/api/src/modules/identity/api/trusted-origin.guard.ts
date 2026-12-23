import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
} from '@nestjs/common';
import type { Request } from 'express';
import { ENV } from '../../../config/config.module.js';
import type { Env } from '../../../config/env.js';

/**
 * For the endpoints the refresh cookie is sent to (refresh, logout). Browsers add an `Origin`
 * header to every POST, saying which site started it, and a page cannot fake it. A request started
 * by another site is refused, even though the browser attached our cookie (CSRF, Step 5 s2).
 * This is a second wall: SameSite=Strict already stops most browsers from sending the cookie.
 *
 * No `Origin` at all means the caller is not a browser (curl, a mobile app, another server).
 * Those cannot be tricked into sending someone else's cookie, so they are allowed.
 */
@Injectable()
export class TrustedOriginGuard implements CanActivate {
  constructor(@Inject(ENV) private readonly env: Env) {}

  canActivate(context: ExecutionContext): boolean {
    const origin = context.switchToHttp().getRequest<Request>().get('origin');
    if (origin === undefined || this.env.WEB_ORIGINS.includes(origin)) return true;
    throw new ForbiddenException('This request must come from a StoreGrid website.');
  }
}
