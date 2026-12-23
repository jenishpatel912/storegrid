import { z } from 'zod';

/** Only the name for now: changing the address (slug) or currency affects links and prices. */
export const renameStoreSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
});

export type RenameStoreInput = z.infer<typeof renameStoreSchema>;
