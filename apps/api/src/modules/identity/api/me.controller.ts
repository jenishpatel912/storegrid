import { Controller, Get, UnauthorizedException } from '@nestjs/common';
import { SignedIn } from '../../../common/signed-in.decorator.js';
import { StoreContext } from '../../../platform/database/store-context.js';
import { MyStoresService } from '../application/my-stores.service.js';
import { ProfileService } from '../application/profile.service.js';

/** Signed in only, about yourself. The AuthGuard has put the user in the request context. */
@Controller('me')
export class MeController {
  constructor(
    private readonly profiles: ProfileService,
    private readonly myStores: MyStoresService,
    private readonly context: StoreContext,
  ) {}

  @Get()
  @SignedIn()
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

  /**
   * For the dashboard's store switcher. The permissions let the web app hide buttons the user
   * cannot use; the API still checks every request (8.1). An object, not a bare list, so paging
   * can be added later without breaking clients.
   */
  @Get('stores')
  @SignedIn()
  async stores() {
    return { stores: await this.myStores.list() };
  }
}
