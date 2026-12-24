import { hashInviteToken, newInviteToken } from './invite-token.js';

describe('invite tokens', () => {
  it('are 32 random bytes in base64url (43 characters), different every time', () => {
    const a = newInviteToken();
    const b = newInviteToken();
    expect(a.token).toMatch(/^[\w-]{43}$/);
    expect(a.token).not.toBe(b.token);
  });

  it('the saved hash is not the token, and the same token always gives the same hash', () => {
    const { token, tokenHash } = newInviteToken();
    expect(tokenHash).not.toContain(token);
    expect(hashInviteToken(token)).toBe(tokenHash);
  });
});
