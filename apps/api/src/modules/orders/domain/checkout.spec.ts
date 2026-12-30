import { checkCheckout, MAX_ORDER_TOTAL_CENTS } from './checkout.js';

const mug = { priceCents: 1299, stockQuantity: 5, buyable: true };

describe('checkCheckout', () => {
  it('ok: the total of price × quantity', () => {
    const lines = [
      { quantity: 2, variant: mug },
      { quantity: 1, variant: { ...mug, priceCents: 500 } },
    ];
    expect(checkCheckout(lines, 3098)).toEqual({ ok: true, totalCents: 3098 });
  });

  it('exactly the stock left is fine', () => {
    expect(checkCheckout([{ quantity: 5, variant: mug }], 6495).ok).toBe(true);
  });

  it('an empty cart', () => {
    expect(checkCheckout([], 0)).toEqual({ ok: false, problem: 'empty' });
  });

  it.each([
    ['not enough stock', { quantity: 6, variant: mug }],
    ['not active any more', { quantity: 1, variant: { ...mug, buyable: false } }],
    ['the variant is gone', { quantity: 1 }],
  ])('a line that cannot be bought: %s', (_, line) => {
    const lines = [{ quantity: 1, variant: mug }, line];
    expect(checkCheckout(lines, 0)).toEqual({ ok: false, problem: 'items_changed' });
  });

  it('a total that differs from what the shopper saw', () => {
    expect(checkCheckout([{ quantity: 1, variant: mug }], 1199)).toEqual({
      ok: false,
      problem: 'total_changed',
    });
  });

  it('a total above the limit, even if the shopper saw it', () => {
    const big = { priceCents: 100_000_000, stockQuantity: 99, buyable: true };
    const lines = [{ quantity: 11, variant: big }];
    expect(11 * 100_000_000).toBeGreaterThan(MAX_ORDER_TOTAL_CENTS);
    expect(checkCheckout(lines, 1_100_000_000)).toEqual({ ok: false, problem: 'too_large' });
    expect(checkCheckout([{ quantity: 10, variant: big }], MAX_ORDER_TOTAL_CENTS).ok).toBe(true);
  });
});
