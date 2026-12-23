import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC = 'storegrid:isPublic';

/**
 * Opens a route (or a whole controller) to callers without an access token. Every other route
 * needs one (the global AuthGuard). Opening a route is meant to be a visible line that a reviewer
 * sees; the route-scan test lists every public route, so a new one also changes that test.
 */
export const Public = () => SetMetadata(IS_PUBLIC, true);
