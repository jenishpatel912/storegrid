import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { StoreContext } from '../../../platform/database/store-context.js';
import { PlatformAccessService } from '../application/platform-access.service.js';
import { PLATFORM_ACCESS, type PlatformAccessRule } from './platform-access.rule.js';

/**
 * Runs on routes marked @RequirePlatformPermission / @RequirePlatformStaff, after the global AuthGuard. Checked live on
 * every request, like store permissions: removing someone's platform role works at once.
 */
@Injectable()
export class PlatformPermissionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly context: StoreContext,
    private readonly platformAccess: PlatformAccessService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const rule = this.reflector.get<PlatformAccessRule | undefined>(
      PLATFORM_ACCESS,
      context.getHandler(),
    );
    if (!rule) throw new Error('PlatformPermissionGuard needs @RequirePlatformPermission');

    const userId = this.context.userId;
    if (userId && (await this.allows(userId, rule))) return true;
    // The same words as the store guard: a caller learns nothing about why.
    throw new ForbiddenException('You do not have access to this.');
  }

  private allows(userId: string, rule: PlatformAccessRule): Promise<boolean> {
    return rule.permission === null
      ? this.platformAccess.isPlatformStaff(userId)
      : this.platformAccess.hasPermission(userId, rule.permission);
  }
}
