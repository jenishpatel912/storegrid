import { Controller, Get, UnauthorizedException } from '@nestjs/common';
import { StoreContext } from '../../../platform/database/store-context.js';
import { ProfileService } from '../application/profile.service.js';

/** No @Public(): signed in only. The AuthGuard has put the user in the request context. */
@Controller('me')
export class MeController {
  constructor(
    private readonly profiles: ProfileService,
    private readonly context: StoreContext,
  ) {}

  @Get()
  async me() {
    const userId = this.context.userId;
    if (!userId) throw new UnauthorizedException('Please sign in.'); // cannot happen behind the guard
    const profile = await this.profiles.profile(userId);
    return {
      id: profile.id,
      email: profile.email,
      createdAt: profile.createdAt.toISOString(),
      isPlatformStaff: profile.isPlatformStaff,
    };
  }
}
