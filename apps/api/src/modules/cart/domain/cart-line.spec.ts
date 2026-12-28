import { cartTotal, lineStatus } from './cart-line.js';

describe('lineStatus', () => {
  it.each([
    [{ buyable: true, stockQuantity: 5, quantity: 2 }, 'ok'],
    [{ buyable: true, stockQuantity: 2, quantity: 2 }, 'ok'],
    [{ buyable: true, stockQuantity: 1, quantity: 2 }, 'not_enough_stock'],
    [{ buyable: true, stockQuantity: 0, quantity: 1 }, 'not_enough_stock'],
    [{ buyable: false, stockQuantity: 5, quantity: 1 }, 'unavailable'],
  ] as const)('%j → %s', (line, status) => {
    expect(lineStatus(line)).toBe(status);
  });
});

describe('cartTotal', () => {
  it('adds price × quantity, leaving out unavailable lines', () => {
    expect(
      cartTotal([
        { status: 'ok', priceCents: 1299, quantity: 2 },
        { status: 'not_enough_stock', priceCents: 500, quantity: 1 },
        { status: 'unavailable', priceCents: 9999, quantity: 3 },
      ]),
    ).toBe(3098);
  });

  it('an empty cart costs 0', () => {
    expect(cartTotal([])).toBe(0);
  });
});
