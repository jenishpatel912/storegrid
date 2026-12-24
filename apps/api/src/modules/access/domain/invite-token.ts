import { createHash, randomBytes } from 'node:crypto';

/** R3: an invite link works for 7 days. */
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The secret part of an invite link: 32 random bytes (256 bits), which cannot be guessed.
 * Only its hash is saved, so someone who reads the invitations table gets no working links.
 */
export function newInviteToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, tokenHash: hashInviteToken(token) };
}

/** SHA-256 is enough: slow hashes protect guessable passwords; this secret is random. */
export function hashInviteToken(token: string): string {
  return createHash('sha256').update(token).digest('base64url');
}
