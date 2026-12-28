import { z } from 'zod';
import { MAX_QUANTITY } from '../domain/cart-line.js';

export const cartIdSchema = z.uuid();

/** "Add to cart": this variant, this many more (default 1). */
export const addToCartSchema = z.strictObject({
  variantId: z.uuid(),
  quantity: z.int().min(1).max(MAX_QUANTITY).default(1),
});

/** The cart page's quantity box: sets the number. 0 is not a quantity: remove the line instead. */
export const setQuantitySchema = z.strictObject({
  quantity: z.int().min(1).max(MAX_QUANTITY),
});

export const cartVariantIdSchema = z.uuid();

export type SetQuantityInput = z.infer<typeof setQuantitySchema>;
export type AddToCartInput = z.infer<typeof addToCartSchema>;
