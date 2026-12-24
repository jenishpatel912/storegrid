import { z } from 'zod';

export const adminStoresQuerySchema = z.strictObject({
  /** The `nextCursor` of the previous page. */
  after: z.uuid().optional(),
});

export type AdminStoresQuery = z.infer<typeof adminStoresQuerySchema>;

export const storeIdSchema = z.uuid();
