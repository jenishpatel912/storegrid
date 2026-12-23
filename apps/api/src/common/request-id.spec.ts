import { resolveRequestId } from './request-id.js';

describe('resolveRequestId', () => {
  it('keeps a safe incoming id', () => {
    expect(resolveRequestId('abc-123_x.y:z')).toBe('abc-123_x.y:z');
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['too long', 'a'.repeat(129)],
    ['a line break (fake log lines)', 'ok\nlevel=error msg=fake'],
    ['spaces', 'two words'],
  ])('replaces an id that is %s with a new UUIDv7', (_, incoming) => {
    expect(resolveRequestId(incoming)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it('uses the first value when the header was sent twice', () => {
    expect(resolveRequestId(['first', 'second'])).toBe('first');
  });
});
