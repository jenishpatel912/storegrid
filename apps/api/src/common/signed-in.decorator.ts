import { SetMetadata } from '@nestjs/common';

export const SIGNED_IN = 'storegrid:signedIn';

/**
 * For routes any signed-in person may call, about themselves (`/me`). The global AuthGuard already
 * requires a token; this label states that nothing more is needed, so the route-scan test can tell
 * a deliberate choice from a forgotten permission rule.
 */
export const SignedIn = () => SetMetadata(SIGNED_IN, true);
