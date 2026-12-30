import type { OrderStatus } from '../../../generated/prisma/enums.js';
import { checkStatusMove, refusedMoveMessage } from './order-status.js';

const ALL: OrderStatus[] = ['paid', 'shipped', 'delivered', 'cancelled'];

describe('checkStatusMove (R13)', () => {
  it('allows exactly these moves', () => {
    const allowed = ALL.flatMap((from) =>
      ALL.filter((to) => checkStatusMove(from, to) === 'allowed').map((to) => `${from}→${to}`),
    );
    expect(allowed).toEqual(['paid→shipped', 'paid→cancelled', 'shipped→delivered']);
  });

  it('the same status is "same", never refused', () => {
    for (const s of ALL) expect(checkStatusMove(s, s)).toBe('same');
  });

  it('refuses going back, skipping a step, and leaving delivered or cancelled', () => {
    expect(checkStatusMove('shipped', 'paid')).toBe('refused');
    expect(checkStatusMove('paid', 'delivered')).toBe('refused');
    expect(checkStatusMove('shipped', 'cancelled')).toBe('refused');
    expect(checkStatusMove('delivered', 'paid')).toBe('refused');
    expect(checkStatusMove('cancelled', 'paid')).toBe('refused');
  });

  it('says what was refused', () => {
    expect(refusedMoveMessage('delivered', 'paid')).toBe('A delivered order cannot become paid.');
  });
});
