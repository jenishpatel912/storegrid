import { z } from 'zod';
import { PRODUCT_SLUG_MAX, PRODUCT_SLUG_PATTERN } from '../domain/slug.js';

export const PRODUCT_STATUSES = ['draft', 'active', 'archived'] as const;
export const MAX_VARIANTS = 100;
export const MAX_STOCK = 1_000_000;

export const productIdSchema = z.uuid();
export const variantIdSchema = z.uuid();

// ---- the fields, each rule written once ----

/** The version the person loaded (R8): a save from an older version is refused with 409. */
const version = z.int().min(1);

const title = z.string().trim().min(1).max(200);
const slug = z.string().trim().toLowerCase().max(PRODUCT_SLUG_MAX).regex(PRODUCT_SLUG_PATTERN, {
  message: 'Use letters, digits and hyphens; start and end with a letter or digit',
});
const description = z.string().trim().max(5_000).nullable();
const status = z.enum(PRODUCT_STATUSES);

const variantTitle = z.string().trim().min(1).max(100);
// Stored uppercase, so "mug-1" and "MUG-1" cannot become two different SKUs.
const sku = z
  .string()
  .trim()
  .toUpperCase()
  .min(1)
  .max(64)
  .regex(/^[A-Z0-9][A-Z0-9._-]*$/, { message: 'Use letters, digits, dots, dashes, underscores' });
const priceCents = z.int().min(0).max(100_000_000);
const stockQuantity = z.int().min(0).max(MAX_STOCK);

const newVariant = {
  title: variantTitle,
  sku,
  priceCents,
  /** The first count; later changes are stock adjustments (10.3). */
  stockQuantity: stockQuantity.default(0),
};

/** "Send at least one thing to change", besides the version. */
const changesSomething = (body: Record<string, unknown>) =>
  Object.keys(body).some((key) => key !== 'version' && body[key] !== undefined);
const NOTHING_TO_CHANGE = { message: 'Send at least one field to change.' };

// ---- the request bodies ----

export const createProductSchema = z.strictObject({
  title,
  /** Optional: made from the title when left out. */
  slug: slug.optional(),
  description: description.default(null),
  status: status.default('draft'),
  variants: z
    .array(z.strictObject(newVariant))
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

export const updateProductSchema = z
  .strictObject({
    version,
    title: title.optional(),
    slug: slug.optional(),
    description: description.optional(),
    status: status.optional(),
  })
  .refine(changesSomething, NOTHING_TO_CHANGE);

export const addVariantSchema = z.strictObject({ version, ...newVariant });

/** No stock here: stock changes are adjustments (10.3), so they never undo a sale. */
export const updateVariantSchema = z
  .strictObject({
    version,
    title: variantTitle.optional(),
    sku: sku.optional(),
    priceCents: priceCents.optional(),
  })
  .refine(changesSomething, NOTHING_TO_CHANGE);

/** `+5` adds five, `-1` removes one (R7): never "set to", so it cannot undo a sale. */
export const stockAdjustmentSchema = z.strictObject({
  change: z
    .int()
    .min(-MAX_STOCK)
    .max(MAX_STOCK)
    .refine((n) => n !== 0, { message: 'Use a positive or negative number, not 0' }),
});

/** DELETE has no body, so the version comes in the query: `?version=3`. */
export const versionQuerySchema = z.strictObject({ version: z.coerce.number().pipe(version) });

export const listProductsQuerySchema = z.strictObject({
  /** The `nextCursor` of the previous page. */
  after: z.uuid().optional(),
  status: status.optional(),
});

export type CreateProductInput = z.infer<typeof createProductSchema>;
export type UpdateProductInput = z.infer<typeof updateProductSchema>;
export type AddVariantInput = z.infer<typeof addVariantSchema>;
export type UpdateVariantInput = z.infer<typeof updateVariantSchema>;
export type StockAdjustmentInput = z.infer<typeof stockAdjustmentSchema>;
export type VersionQuery = z.infer<typeof versionQuerySchema>;
export type ListProductsQuery = z.infer<typeof listProductsQuerySchema>;
