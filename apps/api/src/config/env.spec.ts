import { parseEnv } from './env.js';

// A throwaway key made for this test only.
const jwk = { kty: 'OKP', crv: 'Ed25519', x: 'public-part', d: 'private-part' };
const valid = {
  DATABASE_URL: 'postgresql://app_user:secret@localhost:5432/storegrid',
  AUTH_JWT_PRIVATE_KEY: JSON.stringify(jwk),
  AUTH_JWT_KEY_ID: '2026-12-abc123',
  WEB_ORIGINS: 'http://localhost:5173, https://admin.example.com/',
};

describe('parseEnv', () => {
  it('fills in defaults', () => {
    expect(parseEnv(valid)).toEqual({
      ...valid,
      AUTH_JWT_PRIVATE_KEY: jwk,
      WEB_ORIGINS: ['http://localhost:5173', 'https://admin.example.com'],
      NODE_ENV: 'development',
      PORT: 3000,
    });
  });

  it('turns PORT text into a number', () => {
    expect(parseEnv({ ...valid, PORT: '8080' }).PORT).toBe(8080);
  });

  it('stops when DATABASE_URL is missing', () => {
    expect(() => parseEnv({ ...valid, DATABASE_URL: undefined })).toThrow(/DATABASE_URL/);
  });

  it('stops when DATABASE_URL is not a Postgres URL', () => {
    expect(() => parseEnv({ ...valid, DATABASE_URL: 'mysql://localhost/db' })).toThrow(
      /DATABASE_URL/,
    );
  });

  it('never puts the value (it may hold a password) in the error', () => {
    let message = '';
    try {
      parseEnv({ ...valid, DATABASE_URL: 'mysql://user:hunter2@localhost/db' });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('DATABASE_URL');
    expect(message).not.toContain('hunter2');
  });

  it('stops on an invalid PORT', () => {
    expect(() => parseEnv({ ...valid, PORT: '99999' })).toThrow(/PORT/);
  });

  it('stops when the signing key is not an Ed25519 private key', () => {
    expect(() => parseEnv({ ...valid, AUTH_JWT_PRIVATE_KEY: 'not json' })).toThrow(
      /AUTH_JWT_PRIVATE_KEY/,
    );
    const publicOnly = { kty: 'OKP', crv: 'Ed25519', x: 'public-part' };
    expect(() => parseEnv({ ...valid, AUTH_JWT_PRIVATE_KEY: JSON.stringify(publicOnly) })).toThrow(
      /AUTH_JWT_PRIVATE_KEY/,
    );
  });

  it('never puts the private key in the error', () => {
    const message = (() => {
      try {
        parseEnv({ ...valid, AUTH_JWT_PRIVATE_KEY: JSON.stringify({ ...jwk, crv: 'X25519' }) });
        return '';
      } catch (error) {
        return (error as Error).message;
      }
    })();
    expect(message).toContain('AUTH_JWT_PRIVATE_KEY');
    expect(message).not.toContain('private-part');
  });

  it('refuses the development key in production', () => {
    const dev = { ...valid, AUTH_JWT_KEY_ID: 'dev-only-2026-12' };
    expect(() => parseEnv({ ...dev, NODE_ENV: 'production' })).toThrow(/AUTH_JWT_KEY_ID/);
    expect(parseEnv(dev).AUTH_JWT_KEY_ID).toBe('dev-only-2026-12');
  });

  it('needs at least one valid web origin', () => {
    expect(() => parseEnv({ ...valid, WEB_ORIGINS: '' })).toThrow(/WEB_ORIGINS/);
    expect(() => parseEnv({ ...valid, WEB_ORIGINS: 'not a url' })).toThrow(/WEB_ORIGINS/);
  });
});
