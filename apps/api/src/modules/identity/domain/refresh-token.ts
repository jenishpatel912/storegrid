import { createHash, randomBytes } from 'node:crypto';

/** 30 days at most, then sign in again (Step 5, section 2). */
export const SESSION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * A refresh token is `<sessionId>.<secret>`: the id finds the session row, the secret proves the
 * caller holds the latest token. 32 random bytes (256 bits) cannot be guessed.
 */
export function newRefreshSecret(): string {
  return randomBytes(32).toString('base64url');
}

/**
 * We keep only a hash, so someone who reads the sessions table cannot use the tokens. SHA-256 is
 * enough here: slow hashes like Argon2 protect guessable passwords; this secret is random.
 */
export function hashRefreshSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('base64url');
}

export function formatRefreshToken(sessionId: string, secret: string): string {
  return `${sessionId}.${secret}`;
}
