/** The same rule as the database's CHECK on products.slug: DNS-like, lowercase, max 200. */
export const PRODUCT_SLUG_PATTERN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;
export const PRODUCT_SLUG_MAX = 200;

/**
 * A URL name from a product title: "Blue Mug (Large)!" → "blue-mug-large", "Café crème" →
 * "cafe-creme". Returns null when nothing usable is left (e.g. a title in Chinese script): the
 * merchant then chooses the slug themselves.
 */
export function slugFromTitle(title: string): string | null {
  const slug = title
    .normalize('NFKD') // "é" becomes "e" + an accent mark ...
    .replace(/[\u0300-\u036f]/g, '') // ... and the accent mark is dropped
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, PRODUCT_SLUG_MAX)
    .replace(/^-+|-+$/g, '');
  return slug.length > 0 ? slug : null;
}
