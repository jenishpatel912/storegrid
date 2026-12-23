import { z } from 'zod';

export const loginSchema = z.strictObject({
  email: z.string().trim().toLowerCase().max(254),
  // No minimum here: the rules for new passwords may change, and old ones must still sign in.
  password: z.string().min(1).max(128),
});

export type LoginInput = z.infer<typeof loginSchema>;
