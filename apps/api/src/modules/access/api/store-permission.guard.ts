import {
  BadRequestException,
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { z } from 'zod';
import { StoreAccessService } from '../application/store-access.service.js';
import { STORE_ACCESS, type StoreAccessRule } from './store-access.rule.js';

const storeIdSchema = z.uuid();

/**
 * Runs on routes marked @RequirePermission / @RequireMembership, after the global AuthGuard.
 * Every refusal is the same 403: a stranger cannot tell "no such store" from "not your store".
 */
@Injectable()
export class StorePermissionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly storeAccess: StoreAccessService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const rule = this.reflector.get<StoreAccessRule | undefined>(
      STORE_ACCESS,
      context.getHandler(),
    );
    // A programming error, not a client one: the decorator always sets the rule.
    if (!rule)
      throw new Error('StorePermissionGuard needs @RequirePermission or @RequireMembership');

    const raw = context.switchToHttp().getRequest<Request>().params.storeId;
    if (raw === undefined) throw new Error('A store route must have :storeId in its path');
    const storeId = storeIdSchema.safeParse(raw);
    if (!storeId.success) throw new BadRequestException('The store id is not valid.');

    if (await this.storeAccess.enterStore(storeId.data, rule.permission)) return true;
    throw new ForbiddenException('You do not have access to this.');
  }
}
