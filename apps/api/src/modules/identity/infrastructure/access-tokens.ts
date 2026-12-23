import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { errors, importJWK, jwtVerify, SignJWT } from 'jose';
import { ENV } from '../../../config/config.module.js';
import type { Env } from '../../../config/env.js';

/** 15 minutes: an access token cannot be cancelled, so it must expire soon (Step 5, section 2). */
export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;

const ALGORITHM = 'EdDSA';
// RFC 9068: marks the token as an access token, so no other kind of JWT can be used as one.
const TOKEN_TYPE = 'at+jwt';
// Who made the token and who it is for: a token made for another service is not accepted here.
const ISSUER = 'storegrid-api';
const AUDIENCE = 'storegrid-api';

export interface AccessTokenClaims {
  userId: string;
  sessionId: string;
}

type Key = Awaited<ReturnType<typeof importJWK>>;

/**
 * Signs and checks access tokens. Checking needs no database: the signature proves we made the
 * token and nobody changed it, so any number of API servers can check tokens independently.
 */
@Injectable()
export class AccessTokens implements OnModuleInit {
  private privateKey!: Key;
  private publicKey!: Key;

  constructor(@Inject(ENV) private readonly env: Env) {}

  async onModuleInit(): Promise<void> {
    const { kty, crv, x, d } = this.env.AUTH_JWT_PRIVATE_KEY;
    this.privateKey = await importJWK({ kty, crv, x, d, alg: ALGORITHM });
    // Checking uses only the public half (no `d`), as another service would.
    this.publicKey = await importJWK({ kty, crv, x, alg: ALGORITHM });
  }

  sign(claims: AccessTokenClaims): Promise<string> {
    return new SignJWT({ sid: claims.sessionId })
      .setProtectedHeader({ alg: ALGORITHM, typ: TOKEN_TYPE, kid: this.env.AUTH_JWT_KEY_ID })
      .setSubject(claims.userId)
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(`${ACCESS_TOKEN_TTL_SECONDS}s`)
      .sign(this.privateKey);
  }

  /** The claims of a valid token; `null` if it is expired, changed, signed by another key, or not ours. */
  async verify(token: string): Promise<AccessTokenClaims | null> {
    try {
      const { payload, protectedHeader } = await jwtVerify(token, this.publicKey, {
        algorithms: [ALGORITHM], // never let the token choose its own algorithm (e.g. "none")
        typ: TOKEN_TYPE,
        issuer: ISSUER,
        audience: AUDIENCE,
        requiredClaims: ['sub', 'sid', 'iat', 'exp'],
        clockTolerance: 5, // seconds: servers' clocks are never exactly equal
      });
      if (protectedHeader.kid !== this.env.AUTH_JWT_KEY_ID) return null;
      if (typeof payload.sub !== 'string' || typeof payload.sid !== 'string') return null;
      return { userId: payload.sub, sessionId: payload.sid };
    } catch (error) {
      if (error instanceof errors.JOSEError) return null;
      throw error;
    }
  }
}
