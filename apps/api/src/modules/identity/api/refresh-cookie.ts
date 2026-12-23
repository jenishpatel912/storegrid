import type { Request, Response } from 'express';
import type { ClientInfo } from '../application/sessions.service.js';

/**
 * `__Secure-` prefix: browsers accept this cookie only with `Secure` and from an HTTPS (or
 * localhost) page, so an attacker on plain HTTP cannot plant their own refresh cookie.
 */
export const REFRESH_COOKIE = '__Secure-sg-refresh';

/** Only the endpoints that need the refresh token receive it: refresh and logout (Step 5). */
const REFRESH_COOKIE_PATH = '/auth';

export function setRefreshCookie(res: Response, token: string, expiresAt: Date): void {
  res.cookie(REFRESH_COOKIE, token, {
    httpOnly: true, // page scripts cannot read it, so an injected script (XSS) cannot steal it
    secure: true, // HTTPS only; browsers treat http://localhost as secure too
    sameSite: 'strict', // never sent when another site starts the request (CSRF)
    path: REFRESH_COOKIE_PATH,
    expires: expiresAt,
  });
}

export function clientInfo(req: Request): ClientInfo {
  return {
    userAgent: req.get('user-agent')?.slice(0, 512) ?? null,
    // The direct caller. Behind a load balancer this needs Express's "trust proxy" (deployment step).
    ip: req.ip ?? null,
  };
}
