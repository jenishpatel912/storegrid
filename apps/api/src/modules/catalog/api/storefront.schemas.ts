import { z } from 'zod';
import { PRODUCT_SLUG_MAX } from '../domain/slug.js';

/** As for the store's URL name: a malformed one cannot exist, so it is a plain 404. */
export const storefrontProductSlugSchema = z.string().trim().toLowerCase().max(PRODUCT_SLUG_MAX);

export const storefrontListQuerySchema = z.strictObject({
  /** The `nextCursor` of the previous page. */
  after: z.uuid().optional(),
});
