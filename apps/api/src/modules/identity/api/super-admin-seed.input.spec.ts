import { inputFromEnv } from './super-admin-seed.input.js';

describe('seed-super-admin input from environment variables', () => {
  it('neither set: undefined, so the command asks in the terminal', () => {
    expect(inputFromEnv({})).toBeUndefined();
  });

  it('both set: normalized like sign-up (trimmed, lowercase email)', () => {
    expect(
      inputFromEnv({
        SUPER_ADMIN_EMAIL: ' Admin@Example.com ',
        SUPER_ADMIN_PASSWORD: 'a long passphrase',
      }),
    ).toEqual({ email: 'admin@example.com', password: 'a long passphrase' });
  });

  it('only one set: an error, never a half-filled input', () => {
    expect(inputFromEnv({ SUPER_ADMIN_EMAIL: 'admin@example.com' })).toBe(
      'Set both SUPER_ADMIN_EMAIL and SUPER_ADMIN_PASSWORD, or neither (to be asked).',
    );
  });

  it('the same rules as sign-up: a short password is refused, with the reason', () => {
    expect(
      inputFromEnv({ SUPER_ADMIN_EMAIL: 'admin@example.com', SUPER_ADMIN_PASSWORD: 'short' }),
    ).toMatch(/^password: /);
    expect(
      inputFromEnv({
        SUPER_ADMIN_EMAIL: 'not-an-email',
        SUPER_ADMIN_PASSWORD: 'a long passphrase',
      }),
    ).toMatch(/^email: /);
  });
});
