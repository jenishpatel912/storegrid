/** Limits that keep one cart from becoming a bot's playground (Step 11 plan). */
export const MAX_QUANTITY = 99;
export const MAX_LINES = 50;

export type LineStatus = 'ok' | 'not_enough_stock' | 'unavailable';

/**
 * What a cart line can say about itself today. Products change after they are put in a cart: the
 * cart shows it instead of hiding it (R10).
 */
export function lineStatus(line: {
  buyable: boolean;
  stockQuantity: number;
  quantity: number;
}): LineStatus {
  if (!line.buyable) return 'unavailable'; // a draft or archived product now
  if (line.stockQuantity < line.quantity) return 'not_enough_stock';
  return 'ok';
}

/** The total the shopper would pay now: unavailable lines do not count. */
export function cartTotal(
  lines: { status: LineStatus; priceCents: number; quantity: number }[],
): number {
  return lines
    .filter((l) => l.status !== 'unavailable')
    .reduce((sum, l) => sum + l.priceCents * l.quantity, 0);
}
