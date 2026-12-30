import { Prisma, type PrismaClient } from '../../generated/prisma/client.js';
import type { StoreContext } from './store-context.js';
import { DatabaseBusyException, TenantDb } from './tenant-db.js';

/** A Prisma client whose transactions fail with `error` before they start. */
function failingPrisma(error: Error): PrismaClient {
  return { $transaction: () => Promise.reject(error) } as unknown as PrismaClient;
}
const context = { storeId: 'acme' } as StoreContext;
const known = (code: string, message: string) =>
  new Prisma.PrismaClientKnownRequestError(message, { code, clientVersion: 'test' });

describe('TenantDb under overload', () => {
  it('no free connection in time → a 503 "busy", not a 500', async () => {
    const error = known(
      'P2028',
      'Transaction API error: Unable to start a transaction in the given time.',
    );
    const db = new TenantDb(failingPrisma(error), context);
    const run = db.run(() => Promise.resolve(1));
    await expect(run).rejects.toBeInstanceOf(DatabaseBusyException);
    await expect(run).rejects.toMatchObject({ status: 503 });
  });

  it('any other transaction error is passed on unchanged', async () => {
    const error = known('P2028', 'Transaction API error: Transaction already closed.');
    const db = new TenantDb(failingPrisma(error), context);
    await expect(db.run(() => Promise.resolve(1))).rejects.toBe(error);
  });
});
