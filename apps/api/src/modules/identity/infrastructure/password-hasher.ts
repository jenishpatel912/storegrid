import { Injectable } from '@nestjs/common';
import { hash, verify } from '@node-rs/argon2';

/**
 * Argon2id with OWASP's recommended minimum (Password Storage Cheat Sheet): 19 MiB of memory,
 * 2 passes, 1 lane. The memory is what makes guessing expensive on graphics cards.
 * About 20 ms per hash; it runs on a background thread, so other requests are not blocked.
 * Argon2id is the library's default (its `Algorithm` enum cannot be imported here); the unit
 * test checks every hash starts with `$argon2idimport { Injectable } from '@nestjs/common';
import { hash, verify } from '@node-rs/argon2';

/**
 * Argon2id with OWASP's recommended minimum (Password Storage Cheat Sheet): 19 MiB of memory,
 * 2 passes, 1 lane. The memory is what makes guessing expensive on graphics cards.
.
 */
const OPTIONS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 };

@Injectable()
export class PasswordHasher {
  /** The hash includes its own random salt and settings: `$argon2id$v=19$m=19456,t=2,p=1$...`. */
  hash(password: string): Promise<string> {
    return hash(normalize(password), OPTIONS);
  }

  verify(passwordHash: string, password: string): Promise<boolean> {
    return verify(passwordHash, normalize(password));
  }
}

/**
 * "é" can be typed as one character or as "e" + accent; they look the same but are different
 * bytes. Normalizing (NIST SP 800-63B) makes the same password always give the same hash.
 */
function normalize(password: string): string {
  return password.normalize('NFKC');
}
