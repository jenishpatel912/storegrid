import { generateKeyPairSync } from 'node:crypto';
import { importJWK, SignJWT, UnsecuredJWT } from 'jose';
import type { Env } from '../../../config/env.js';
import { ACCESS_TOKEN_TTL_SECONDS, AccessTokens } from './access-tokens.js';

type Jwk = Env['AUTH_JWT_PRIVATE_KEY'];
const newKey = () => generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' }) as Jwk;

async function makeTokens(key: Jwk = newKey(), keyId = 'key-1') {
  const tokens = new AccessTokens({ AUTH_JWT_PRIVATE_KEY: key, AUTH_JWT_KEY_ID: keyId } as Env);
  await tokens.onModuleInit();
  return tokens;
}

const claims = { userId: 'user-1', sessionId: 'session-1' };

/** Signs a token like ours, but with the given changes, to try every way of forging one. */
async function forge(key: Jwk, change: { typ?: string; kid?: string; aud?: string } = {}) {
  return new SignJWT({ sid: 'session-1' })
    .setProtectedHeader({ alg: 'EdDSA', typ: change.typ ?? 'at+jwt', kid: change.kid ?? 'key-1' })
    .setSubject('user-1')
    .setIssuer('storegrid-api')
    .setAudience(change.aud ?? 'storegrid-api')
    .setIssuedAt()
    .setExpirationTime('15m')
    .sign(await importJWK({ ...key, alg: 'EdDSA' }));
}

describe('AccessTokens', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('a token it signed is valid and carries the user and session', async () => {
    const tokens = await makeTokens();
    expect(await tokens.verify(await tokens.sign(claims))).toEqual(claims);
  });

  it('a token is expired after 15 minutes (plus 5 s for clock differences)', async () => {
    const tokens = await makeTokens();
    vi.useFakeTimers({ now: new Date('2026-12-23T10:00:00Z') });
    const token = await tokens.sign(claims);

    vi.setSystemTime(new Date('2026-12-23T10:14:59Z'));
    expect(await tokens.verify(token)).toEqual(claims);
    vi.setSystemTime(Date.parse('2026-12-23T10:00:00Z') + (ACCESS_TOKEN_TTL_SECONDS + 6) * 1000);
    expect(await tokens.verify(token)).toBeNull();
  });

  it('a token with a changed payload is rejected (the signature no longer matches)', async () => {
    const tokens = await makeTokens();
    const [header, , signature] = (await tokens.sign(claims)).split('.');
    const otherPayload = Buffer.from(JSON.stringify({ sub: 'admin', sid: 'x' })).toString(
      'base64url',
    );
    expect(await tokens.verify(`${header}.${otherPayload}.${signature}`)).toBeNull();
  });

  it('a token signed with another key is rejected', async () => {
    const tokens = await makeTokens();
    expect(await tokens.verify(await forge(newKey()))).toBeNull();
  });

  it('an unsigned token ("alg": "none") is rejected', async () => {
    const tokens = await makeTokens();
    const unsigned = new UnsecuredJWT({ sid: 'session-1' })
      .setSubject('user-1')
      .setIssuer('storegrid-api')
      .setAudience('storegrid-api')
      .setIssuedAt()
      .setExpirationTime('15m')
      .encode();
    expect(await tokens.verify(unsigned)).toBeNull();
  });

  it('our key, but the wrong token type, audience or key id → rejected', async () => {
    const key = newKey();
    const tokens = await makeTokens(key);
    expect(await tokens.verify(await forge(key))).toEqual(claims); // the forge itself is right
    expect(await tokens.verify(await forge(key, { typ: 'JWT' }))).toBeNull();
    expect(await tokens.verify(await forge(key, { aud: 'another-service' }))).toBeNull();
    expect(await tokens.verify(await forge(key, { kid: 'old-key' }))).toBeNull();
  });

  it('garbage is rejected, not an exception', async () => {
    const tokens = await makeTokens();
    expect(await tokens.verify('not-a-token')).toBeNull();
    expect(await tokens.verify('')).toBeNull();
  });
});
