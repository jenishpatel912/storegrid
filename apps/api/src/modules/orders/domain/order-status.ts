import type { OrderStatus } from '../../../generated/prisma/enums.js';

/**
 * The life of an order (R13):
 *
 *   paid ──► shipped ──► delivered
 *     └────► cancelled              (only a paid order: once shipped, getting it back is a return)
 *
 * Every move goes forward, never back, so a status can never be reached twice. That is what
 * lets the status act as the order's version in the compare-and-set (orders.service.ts).
 */
const NEXT: Record<OrderStatus, readonly OrderStatus[]> = {
  paid: ['shipped', 'cancelled'],
  shipped: ['delivered'],
  delivered: [],
  cancelled: [],
};

export type StatusMove = 'same' | 'allowed' | 'refused';

/** `'same'`: nothing to do (a double click on "Ship" is harmless). */
export function checkStatusMove(from: OrderStatus, to: OrderStatus): StatusMove {
  if (from === to) return 'same';
  return NEXT[from].includes(to) ? 'allowed' : 'refused';
}

export function refusedMoveMessage(from: OrderStatus, to: OrderStatus): string {
  return `A ${from} order cannot become ${to}.`;
}
