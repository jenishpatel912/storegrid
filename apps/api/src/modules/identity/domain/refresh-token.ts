import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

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

/** Signed out after 7 days without use (Step 5, section 2). */
export const SESSION_IDLE_MS = 7 * 24 * 60 * 60 * 1000;

/** Two tabs refreshing at once: the slower one may still use the token just replaced. */
export const ROTATION_GRACE_MS = 30 * 1000;

/** The two parts of `<sessionId>.<secret>`, or null if the value cannot be one of our tokens. */
export function parseRefreshToken(value: unknown): { sessionId: string; secret: string } | null {
  if (typeof value !== 'string') return null;
  const match =
    /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([\w-]{43})$/.exec(value);
  return match ? { sessionId: match[1], secret: match[2] } : null;
}

export interface SessionState {
  tokenHash: string;
  previousTokenHash: string | null;
  rotatedAt: Date;
  lastUsedAt: Date;
  expiresAt: Date;
  revokedAt: Date | null;
}

/**
 * What to do with a refresh token (Step 5, section 2):
 * - `rotate`: it is the current token → issue a new pair, the old one stops working
 * - `grace`:  it was replaced less than 30 s ago (another tab was faster) → a new access token only
 * - `reuse`:  the replaced token came back after 30 s. Only a copy can do that: stolen → end the session
 * - `wrong`:  a secret we never issued for this session (a guess) → refuse, but keep the session.
 *             The session id is readable in every access token, so ending the session here would
 *             let anyone who saw one sign its owner out.
 * - `ended`:  no such session, signed out, or too old
 */
export type RefreshDecision = 'rotate' | 'grace' | 'reuse' | 'wrong' | 'ended';

export function decideRefresh(
  session: SessionState | null,
  presentedHash: string,
  now: Date,
): RefreshDecision {
  if (!session || session.revokedAt) return 'ended';
  if (now >= session.expiresAt) return 'ended';
  if (now.getTime() - session.lastUsedAt.getTime() > SESSION_IDLE_MS) return 'ended';

  if (sameHash(presentedHash, session.tokenHash)) return 'rotate';
  if (session.previousTokenHash && sameHash(presentedHash, session.previousTokenHash)) {
    const sinceRotation = now.getTime() - session.rotatedAt.getTime();
    return sinceRotation <= ROTATION_GRACE_MS ? 'grace' : 'reuse';
  }
  return 'wrong';
}

/** Compares in constant time, so response timing reveals nothing about how much matched. */
function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
