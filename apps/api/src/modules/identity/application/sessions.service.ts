import { Injectable } from '@nestjs/common';
import {
  formatRefreshToken,
  hashRefreshSecret,
  newRefreshSecret,
  SESSION_MAX_AGE_MS,
} from '../domain/refresh-token.js';
import { ACCESS_TOKEN_TTL_SECONDS, AccessTokens } from '../infrastructure/access-tokens.js';
import { SessionsRepository } from '../infrastructure/sessions.repository.js';

/** Which device signed in, for a "your devices" page later. */
export interface ClientInfo {
  userAgent: string | null;
  ip: string | null;
}

export interface IssuedTokens {
  accessToken: string;
  /** Seconds until the access token expires. */
  expiresIn: number;
  refreshToken: string;
  refreshExpiresAt: Date;
}

@Injectable()
export class SessionsService {
  constructor(
    private readonly sessions: SessionsRepository,
    private readonly accessTokens: AccessTokens,
  ) {}

  /** A new session (one per sign-in, per device) and its first pair of tokens. */
  async start(userId: string, client: ClientInfo): Promise<IssuedTokens> {
    const secret = newRefreshSecret();
    const refreshExpiresAt = new Date(Date.now() + SESSION_MAX_AGE_MS);
    const session = await this.sessions.create({
      userId,
      tokenHash: hashRefreshSecret(secret),
      expiresAt: refreshExpiresAt,
      userAgent: client.userAgent,
      ip: client.ip,
    });
    return {
      accessToken: await this.accessTokens.sign({ userId, sessionId: session.id }),
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
      refreshToken: formatRefreshToken(session.id, secret),
      refreshExpiresAt,
    };
  }
}
