import { z } from 'zod';
import { PRODUCT_SLUG_MAX, PRODUCT_SLUG_PATTERN } from '../domain/slug.js';

export const PRODUCT_STATUSES = ['draft', 'active', 'archived'] as const;
export const MAX_VARIANTS = 100;

export const productIdSchema = z.uuid();

const slug = z.string().trim().toLowerCase().max(PRODUCT_SLUG_MAX).regex(PRODUCT_SLUG_PATTERN, {
  message: 'Use letters, digits and hyphens; start and end with a letter or digit',
});

const variant = z.strictObject({
  title: z.string().trim().min(1).max(100),
  // Stored uppercase, so "mug-1" and "MUG-1" cannot become two different SKUs.
  sku: z
    .string()
    .trim()
    .toUpperCase()
    .min(1)
    .max(64)
    .regex(/^[A-Z0-9][A-Z0-9._-]*$/, { message: 'Use letters, digits, dots, dashes, underscores' }),
  priceCents: z.int().min(0).max(100_000_000),
  stockQuantity: z.int().min(0).max(1_000_000).default(0),
});

export const createProductSchema = z.strictObject({
  title: z.string().trim().min(1).max(200),
  /** Optional: made from the title when left out. */
  slug: slug.optional(),
  description: z.string().trim().max(5_000).nullable().default(null),
  status: z.enum(PRODUCT_STATUSES).default('draft'),
  variants: z
    .array(variant)
    .min(1, { message: 'A product needs at least one variant' })
    .max(MAX_VARIANTS)
    .superRefine((variants, ctx) => {
      const seen = new Set<string>();
      variants.forEach((v, index) => {
        if (seen.has(v.sku)) {
          ctx.addIssue({
            code: 'custom',
            path: [index, 'sku'],
            message: 'Used twice in this product',
          });
        }
        seen.add(v.sku);
      });
    }),
});

export const listProductsQuerySchema = z.strictObject({
  /** The `nextCursor` of the previous page. */
  after: z.uuid().optional(),
  status: z.enum(PRODUCT_STATUSES).optional(),
});

export type CreateProductInput = z.infer<typeof createProductSchema>;
export type ListProductsQuery = z.infer<typeof listProductsQuerySchema>;
