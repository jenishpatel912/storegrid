import type { Request, Response } from 'express';
import type { ClientInfo, IssuedTokens } from '../application/sessions.service.js';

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

/** Removes the cookie: same name and path, or the browser keeps it. */
export function clearRefreshCookie(res: Response): void {
  res.clearCookie(REFRESH_COOKIE, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: REFRESH_COOKIE_PATH,
  });
}

/** The refresh token the browser sent, if any. */
export function refreshTokenOf(req: Request): unknown {
  return (req.cookies as Record<string, unknown> | undefined)?.[REFRESH_COOKIE];
}

/**
 * Signs the caller in: the refresh token only in the httpOnly cookie, never in the body, so page
 * scripts never see it; the access token in the body (the web app keeps it in memory).
 * Used by every route that signs someone in (sign-up, login, sign-up from an invite).
 */
export function issueTokens(res: Response, tokens: IssuedTokens) {
  setRefreshCookie(res, tokens.refreshToken, tokens.refreshExpiresAt);
  return { accessToken: tokens.accessToken, tokenType: 'Bearer', expiresIn: tokens.expiresIn };
}

export function clientInfo(req: Request): ClientInfo {
  return {
    userAgent: req.get('user-agent')?.slice(0, 512) ?? null,
    // The direct caller. Behind a load balancer this needs Express's "trust proxy" (deployment step).
    ip: req.ip ?? null,
  };
}
