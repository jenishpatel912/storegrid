import { HttpStatus, Injectable } from '@nestjs/common';
import { type FieldError, FieldErrorsException } from '../../../common/field-errors.exception.js';
import { TenantDb, type TenantTx } from '../../../platform/database/tenant-db.js';
import { StoreAccessSetupService } from '../../access/application/store-access-setup.service.js';
import { StoresService } from '../../stores/application/stores.service.js';
import type { SignUpInput } from '../api/sign-up.schema.js';
import { PasswordHasher } from '../infrastructure/password-hasher.js';
import { type UserRecord, UsersRepository } from '../infrastructure/users.repository.js';
import { type ClientInfo, type IssuedTokens, SessionsService } from './sessions.service.js';

export interface SignUpResult {
  user: UserRecord;
  store: { id: string; slug: string; name: string; currency: string };
  tokens: IssuedTokens;
}

const EMAIL_TAKEN: FieldError = {
  in: 'body',
  field: 'email',
  message: 'An account with this email already exists.',
};
const SLUG_TAKEN: FieldError = {
  in: 'body',
  field: 'storeSlug',
  message: 'This store address is already taken.',
};
const SLUG_RESERVED: FieldError = {
  in: 'body',
  field: 'storeSlug',
  message: 'This store address is reserved. Please choose another.',
};

/** R1: a merchant signs up and gets a store they own. */
@Injectable()
export class SignUpService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly passwords: PasswordHasher,
    private readonly users: UsersRepository,
    private readonly stores: StoresService,
    private readonly access: StoreAccessSetupService,
    private readonly sessions: SessionsService,
  ) {}

  async signUp(input: SignUpInput, client: ClientInfo): Promise<SignUpResult> {
    // Before the transaction: hashing takes ~20 ms, and a transaction holds a pooled connection.
    const passwordHash = await this.passwords.hash(input.password);

    // One transaction: user, store, its roles and the owner's membership all exist, or none do.
    const created = await this.tenantDb.runForNewStore(async (tx, enterStore) => {
      await this.rejectUnavailable(tx, input);

      const user = await this.users.insert(tx, { email: input.email, passwordHash });
      if (!user) throw conflict([EMAIL_TAKEN]);

      const created = await this.stores.create(tx, {
        slug: input.storeSlug,
        name: input.storeName,
        currency: input.currency,
      });
      if ('unavailable' in created) {
        throw created.unavailable === 'reserved' ? reserved() : conflict([SLUG_TAKEN]);
      }

      await enterStore(created.store.id);
      await this.access.setUpNewStore(tx, created.store.id, user.id);
      return { user, store: created.store };
    });

    // After the commit: a new merchant is signed in straight away. If this failed, the account
    // still exists and they can sign in normally.
    return { ...created, tokens: await this.sessions.start(created.user.id, client) };
  }

  /**
   * Checks both fields first, so the form can show every problem at once. This is for a friendly
   * answer only: two sign-ups at the same moment can both pass it, and then the unique indexes
   * (checked again in `insert`/`create`) decide.
   */
  private async rejectUnavailable(tx: TenantTx, input: SignUpInput): Promise<void> {
    const slug = await this.stores.slugAvailability(tx, input.storeSlug);
    if (slug === 'reserved') throw reserved();

    const taken: FieldError[] = [];
    if (await this.users.emailExists(tx, input.email)) taken.push(EMAIL_TAKEN);
    if (slug === 'taken') taken.push(SLUG_TAKEN);
    if (taken.length > 0) throw conflict(taken);
  }
}

function conflict(errors: FieldError[]): FieldErrorsException {
  return new FieldErrorsException(HttpStatus.CONFLICT, 'Already in use.', errors);
}

function reserved(): FieldErrorsException {
  return new FieldErrorsException(HttpStatus.BAD_REQUEST, 'The request is not valid.', [
    SLUG_RESERVED,
  ]);
}
