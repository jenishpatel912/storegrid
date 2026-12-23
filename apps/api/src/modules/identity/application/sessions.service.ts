import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import {
  decideRefresh,
  formatRefreshToken,
  hashRefreshSecret,
  newRefreshSecret,
  parseRefreshToken,
  SESSION_MAX_AGE_MS,
} from '../domain/refresh-token.js';
import { ACCESS_TOKEN_TTL_SECONDS, AccessTokens } from '../infrastructure/access-tokens.js';
import { SessionsRepository } from '../infrastructure/sessions.repository.js';

/** Which device signed in, for a "your devices" page later. */
export interface ClientInfo {
  userAgent: string | null;
  ip: string | null;
}

export interface AccessTokenOnly {
  accessToken: string;
  /** Seconds until the access token expires. */
  expiresIn: number;
}

export interface IssuedTokens extends AccessTokenOnly {
  refreshToken: string;
  refreshExpiresAt: Date;
}

/** The same answer for every refusal: the caller learns nothing about why. */
const sessionEnded = () =>
  new UnauthorizedException('Your session has ended. Please sign in again.');

@Injectable()
export class SessionsService {
  private readonly logger = new Logger('Sessions');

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
      ...(await this.accessToken(userId, session.id)),
      refreshToken: formatRefreshToken(session.id, secret),
      refreshExpiresAt,
    };
  }

  /**
   * A new access token for a refresh token (Step 5, section 2). Rotation: a new pair, the old
   * refresh token stops working. Grace: only an access token, because the faster tab already got
   * the new cookie (all tabs share it), and we could not send it again: we keep only its hash.
   */
  async refresh(token: unknown): Promise<IssuedTokens | AccessTokenOnly> {
    const parsed = parseRefreshToken(token);
    if (!parsed) throw sessionEnded();
    const presentedHash = hashRefreshSecret(parsed.secret);

    for (let attempt = 0; attempt < 2; attempt++) {
      const session = await this.sessions.find(parsed.sessionId);
      const decision = decideRefresh(session, presentedHash, new Date());

      if (decision === 'ended' || decision === 'wrong' || !session) throw sessionEnded();
      if (decision === 'reuse') {
        await this.sessions.revoke(parsed.sessionId);
        // A security event worth alerting on later: someone used a copy of a refresh token.
        this.logger.warn(
          `Refresh token reuse: session ${parsed.sessionId} of user ${session.userId} revoked`,
        );
        throw sessionEnded();
      }
      if (decision === 'grace') return this.accessToken(session.userId, parsed.sessionId);

      const secret = newRefreshSecret();
      if (await this.sessions.rotate(parsed.sessionId, presentedHash, hashRefreshSecret(secret))) {
        return {
          ...(await this.accessToken(session.userId, parsed.sessionId)),
          refreshToken: formatRefreshToken(parsed.sessionId, secret),
          refreshExpiresAt: session.expiresAt,
        };
      }
      // Another request rotated it between our read and our update: read again (now `grace`).
    }
    throw sessionEnded();
  }

  /** Signs out this device. Always succeeds: signing out twice, or with an old token, is harmless. */
  async logout(token: unknown): Promise<void> {
    const parsed = parseRefreshToken(token);
    if (!parsed) return;
    const session = await this.sessions.find(parsed.sessionId);
    const decision = decideRefresh(session, hashRefreshSecret(parsed.secret), new Date());
    // Only the holder of a valid token may end the session, not anyone who knows its id.
    if (decision === 'rotate' || decision === 'grace') await this.sessions.revoke(parsed.sessionId);
  }

  /** Signs out every device of the user who holds this valid refresh token. */
  async logoutEverywhere(token: unknown): Promise<void> {
    const parsed = parseRefreshToken(token);
    if (!parsed) throw sessionEnded();
    const session = await this.sessions.find(parsed.sessionId);
    const decision = decideRefresh(session, hashRefreshSecret(parsed.secret), new Date());
    if (!session || (decision !== 'rotate' && decision !== 'grace')) throw sessionEnded();
    await this.sessions.revokeAllOfUser(session.userId);
  }

  private async accessToken(userId: string, sessionId: string): Promise<AccessTokenOnly> {
    return {
      accessToken: await this.accessTokens.sign({ userId, sessionId }),
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
    };
  }
}
