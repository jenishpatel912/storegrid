import { z } from 'zod';

/** Made by the website when the checkout page opens; the same key on every retry of "Pay". */
export const idempotencyKeySchema = z.uuid({ error: 'Must be a UUID.' });

const text = z.string().trim().min(1).max(200);
/** Left out, null or blank: the address has no such line. */
const optionalText = z
  .string()
  .trim()
  .max(200)
  .nullish()
  .transform((value) => value || null);

/** One shape for every country; `country` is ISO 3166-1 alpha-2 (US, DE, IN). */
export const shippingAddressSchema = z.strictObject({
  name: text,
  line1: text,
  line2: optionalText,
  city: text,
  region: optionalText,
  postalCode: text,
  country: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/, 'Must be a 2-letter country code, like US.'),
});

export const checkoutSchema = z.strictObject({
  // Trimmed and lowercase, as the orders table requires (Step 3).
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  shippingAddress: shippingAddressSchema,
  /** The total the shopper saw in the cart. */
  expectedTotalCents: z.int().min(0),
});

export type CheckoutInput = z.infer<typeof checkoutSchema>;
export type ShippingAddress = z.infer<typeof shippingAddressSchema>;
