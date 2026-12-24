import { Body, Controller, Delete, Get, HttpCode, Param, Patch } from '@nestjs/common';
import { RequirePermission } from '../../access/api/store-access.decorators.js';
import { MembersService } from '../application/members.service.js';
import {
  type ChangeMemberRoleInput,
  changeMemberRoleSchema,
  memberUserIdSchema,
} from './member.schemas.js';

/**
 * A store's members. Every route needs members:manage, the list too: it shows email addresses,
 * which are personal data (Step 9, answer 1).
 */
@Controller('stores/:storeId/members')
export class MembersController {
  constructor(private readonly members: MembersService) {}

  @Get()
  @RequirePermission('members:manage')
  async list() {
    return { members: await this.members.list() };
  }

  @Patch(':userId')
  @RequirePermission('members:manage')
  changeRole(
    @Param('userId', { schema: memberUserIdSchema }) userId: string,
    @Body({ schema: changeMemberRoleSchema }) body: ChangeMemberRoleInput,
  ) {
    return this.members.changeRole(userId, body.roleId);
  }

  @Delete(':userId')
  @HttpCode(204)
  @RequirePermission('members:manage')
  async remove(@Param('userId', { schema: memberUserIdSchema }) userId: string) {
    await this.members.remove(userId);
  }
}
