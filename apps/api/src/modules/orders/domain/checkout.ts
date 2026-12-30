/**
 * Can this cart become an order? A pure function: the rules of checkout (R11) without the
 * database, so a unit test can try every case. Checkout calls it inside its transaction, with the
 * cart locked and the variants just read.
 */

/** `total_cents` is a 32-bit int (max about 2.1 billion); 50 lines × 99 × the top price is more. */
export const MAX_ORDER_TOTAL_CENTS = 1_000_000_000;

export interface CheckoutLine {
  quantity: number;
  /** Missing if the variant is gone (in practice CASCADE removes its cart line first). */
  variant?: { priceCents: number; stockQuantity: number; buyable: boolean };
}

export type CheckoutProblem = 'empty' | 'items_changed' | 'too_large' | 'total_changed';

export type CheckoutCheck =
  { ok: true; totalCents: number } | { ok: false; problem: CheckoutProblem };

/**
 * `expectedTotalCents` is what the shopper saw: a price that changed since then is refused, so a
 * shopper is never charged an amount they were not shown.
 */
export function checkCheckout(lines: CheckoutLine[], expectedTotalCents: number): CheckoutCheck {
  if (lines.length === 0) return { ok: false, problem: 'empty' };
  let totalCents = 0;
  for (const { quantity, variant } of lines) {
    // The same rule as the cart's line status: only "ok" lines can be bought.
    if (!variant?.buyable || variant.stockQuantity < quantity) {
      return { ok: false, problem: 'items_changed' };
    }
    totalCents += variant.priceCents * quantity;
  }
  if (totalCents > MAX_ORDER_TOTAL_CENTS) return { ok: false, problem: 'too_large' };
  if (totalCents !== expectedTotalCents) return { ok: false, problem: 'total_changed' };
  return { ok: true, totalCents };
}
