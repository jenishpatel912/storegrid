import { z } from 'zod';
import { MAX_QUANTITY } from '../domain/cart-line.js';

export const cartIdSchema = z.uuid();

/** "Add to cart": this variant, this many more (default 1). */
export const addToCartSchema = z.strictObject({
  variantId: z.uuid(),
  quantity: z.int().min(1).max(MAX_QUANTITY).default(1),
});

export type AddToCartInput = z.infer<typeof addToCartSchema>;
