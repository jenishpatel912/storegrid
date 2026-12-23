import {
  decideRefresh,
  formatRefreshToken,
  hashRefreshSecret,
  newRefreshSecret,
  parseRefreshToken,
  type SessionState,
} from './refresh-token.js';

const NOW = new Date('2026-12-23T12:00:00Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const SECOND = 1000;
const DAY = 24 * 60 * 60 * SECOND;

const current = hashRefreshSecret('current-secret');
const previous = hashRefreshSecret('previous-secret');

/** A healthy session: rotated a minute ago, used a minute ago, 20 days left. */
const session = (change: Partial<SessionState> = {}): SessionState => ({
  tokenHash: current,
  previousTokenHash: previous,
  rotatedAt: ago(60 * SECOND),
  lastUsedAt: ago(60 * SECOND),
  expiresAt: new Date(NOW.getTime() + 20 * DAY),
  revokedAt: null,
  ...change,
});

describe('decideRefresh', () => {
  it('the current token → rotate', () => {
    expect(decideRefresh(session(), current, NOW)).toBe('rotate');
  });

  it('the token replaced 10 s ago (another tab was faster) → grace', () => {
    expect(decideRefresh(session({ rotatedAt: ago(10 * SECOND) }), previous, NOW)).toBe('grace');
  });

  it('the token replaced 31 s ago → reuse (stolen)', () => {
    expect(decideRefresh(session({ rotatedAt: ago(31 * SECOND) }), previous, NOW)).toBe('reuse');
  });

  it('a secret we never issued for this session → wrong (a guess; the session stays)', () => {
    expect(decideRefresh(session(), hashRefreshSecret('guessed-secret'), NOW)).toBe('wrong');
  });

  it.each([
    ['no session', null],
    ['signed out', session({ revokedAt: ago(SECOND) })],
    ['past the 30-day limit', session({ expiresAt: ago(SECOND) })],
    ['unused for more than 7 days', session({ lastUsedAt: ago(7 * DAY + SECOND) })],
  ])('%s → ended, even with the current token', (_, state) => {
    expect(decideRefresh(state, current, NOW)).toBe('ended');
  });

  it('unused for just under 7 days → still fine', () => {
    expect(decideRefresh(session({ lastUsedAt: ago(7 * DAY - SECOND) }), current, NOW)).toBe(
      'rotate',
    );
  });
});

describe('parseRefreshToken', () => {
  const id = '01a2a2fc-7b90-7ef4-b288-e8afef5f1f58';

  it('reads a token we made', () => {
    const secret = newRefreshSecret();
    expect(parseRefreshToken(formatRefreshToken(id, secret))).toEqual({ sessionId: id, secret });
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['no secret', `${id}.`],
    ['not a uuid', `not-a-uuid.${newRefreshSecret()}`],
    ['extra parts', `${id}.${newRefreshSecret()}.x`],
  ])('rejects a value that is %s', (_, value) => {
    expect(parseRefreshToken(value)).toBeNull();
  });
});
