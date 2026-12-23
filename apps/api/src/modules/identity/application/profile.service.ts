import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PlatformAccessService } from '../../access/application/platform-access.service.js';
import { UsersRepository } from '../infrastructure/users.repository.js';

export interface Profile {
  id: string;
  email: string;
  createdAt: Date;
  isPlatformStaff: boolean;
}

@Injectable()
export class ProfileService {
  constructor(
    private readonly users: UsersRepository,
    private readonly platformAccess: PlatformAccessService,
  ) {}

  async profile(userId: string): Promise<Profile> {
    const [user, isPlatformStaff] = await Promise.all([
      this.users.findProfile(userId),
      this.platformAccess.isPlatformStaff(userId),
    ]);
    // A valid token for a user who no longer exists (not possible in Phase 1: users are never deleted).
    if (!user) throw new UnauthorizedException('Please sign in.');
    return { ...user, isPlatformStaff };
  }
}
