// Prints a new Ed25519 key pair for signing access tokens, as lines for .env (or a secrets store).
// Usage: pnpm auth:keys
// The private key signs tokens and must stay secret; only the API needs it.
import { generateKeyPairSync, randomBytes } from 'node:crypto';

const { privateKey } = generateKeyPairSync('ed25519');
const jwk = privateKey.export({ format: 'jwk' });
const date = new Date().toISOString().slice(0, 7); // e.g. 2026-12
const keyId = `${date}-${randomBytes(3).toString('hex')}`;

console.log(`AUTH_JWT_KEY_ID=${keyId}`);
console.log(`AUTH_JWT_PRIVATE_KEY='${JSON.stringify(jwk)}'`);
