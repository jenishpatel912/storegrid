import { randomUUIDv7 } from 'node:crypto';

export const REQUEST_ID_HEADER = 'X-Request-Id';

// An incoming id ends up in our logs and response headers, so only a short, plain value is kept.
// Anything else (too long, spaces, line breaks that could fake extra log lines) is replaced.
const SAFE_REQUEST_ID = /^[\w.:-]{1,128}$/;

/**
 * The id for this request: the caller's `X-Request-Id` if it is safe (so a load balancer or another
 * service can follow one request through every system), otherwise a new UUIDv7.
 */
export function resolveRequestId(incoming: string | string[] | undefined): string {
  const value = Array.isArray(incoming) ? incoming[0] : incoming;
  return value !== undefined && SAFE_REQUEST_ID.test(value) ? value : randomUUIDv7();
}
