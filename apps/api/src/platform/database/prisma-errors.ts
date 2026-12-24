import { Prisma } from '../../generated/prisma/client.js';

/**
 * If `error` is a unique-constraint violation, the name of the broken unique index
 * (e.g. `users_email_key`), so the caller can say which value is taken. Otherwise undefined.
 *
 * Checking "is it free?" first and then inserting is not enough: two requests can both see
 * "free" and insert at the same moment. The unique index is the real guard; this reads its answer.
 */
export function uniqueViolation(error: unknown): string | undefined {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') {
    return undefined;
  }
  // Prisma 7 with a driver adapter (our pg Pool) reports the index here.
  const cause = (error.meta as UniqueViolationMeta | undefined)?.driverAdapterError?.cause;
  return cause?.constraint?.index;
}

interface UniqueViolationMeta {
  driverAdapterError?: { cause?: { constraint?: { index?: string } } };
}

/**
 * True if `error` is a foreign-key violation: the row is still pointed to by a row that must not
 * lose it (ON DELETE RESTRICT), e.g. a variant that appears in an order.
 */
export function foreignKeyViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003';
}
