import { z } from 'zod';

const CURRENCIES = new Set(Intl.supportedValuesOf('currency'));

/** The same rules as the database's CHECK constraints, which stay as the last line of defence. */
export const signUpSchema = z.strictObject({
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  // Length only, no "must contain a digit" rules: long passphrases are stronger (NIST SP 800-63B).
  // The maximum stops someone from making us hash a megabyte.
  password: z.string().min(12).max(128),
  storeName: z.string().trim().min(1).max(100),
  storeSlug: z
    .string()
    .trim()
    .toLowerCase()
    .min(3)
    .max(63)
    .regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/, {
      message: 'Use letters, digits and hyphens; start and end with a letter or digit',
    }),
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .refine((code) => CURRENCIES.has(code), { message: 'Unknown currency code (ISO 4217)' }),
});

export type SignUpInput = z.infer<typeof signUpSchema>;
