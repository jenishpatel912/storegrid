import { z } from 'zod';

/**
 * A store's URL name as it comes in a storefront address. Only lowercased and length-capped, not
 * checked against the slug rules: a name that breaks them cannot exist, so it is a plain 404
 * ("Store not found."), the same answer as for any other store that does not exist.
 */
export const storefrontSlugSchema = z.string().trim().toLowerCase().max(63);
