import { Injectable } from '@nestjs/common';
import { PlatformMembersRepository } from '../infrastructure/platform-members.repository.js';

/** Platform staff (Super Admin and the roles they create, R15/R16) as other modules see them. */
@Injectable()
export class PlatformAccessService {
  constructor(private readonly members: PlatformMembersRepository) {}

  /** Whether the person works for StoreGrid. What they may do there is checked per route (Step 8). */
  isPlatformStaff(userId: string): Promise<boolean> {
    return this.members.exists(userId);
  }
}
