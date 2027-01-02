import { Body, Controller, Delete, Get, HttpCode, Param, Patch } from '@nestjs/common';
import { RequirePlatformPermission } from '../../access/api/platform-access.decorators.js';
import { AdminStaffService } from '../application/admin-staff.service.js';
import {
  type ChangeStaffRoleInput,
  changeStaffRoleSchema,
  staffUserIdSchema,
} from './staff.schemas.js';

/**
 * StoreGrid's staff (R16). Every route needs platform_members:manage, the list too: it shows
 * email addresses, as the store members list does (Step 9).
 */
@Controller('admin/staff')
export class AdminStaffController {
  constructor(private readonly staff: AdminStaffService) {}

  @Get()
  @RequirePlatformPermission('platform_members:manage')
  async list() {
    return { staff: await this.staff.list() };
  }

  @Patch(':userId')
  @RequirePlatformPermission('platform_members:manage')
  changeRole(
    @Param('userId', { schema: staffUserIdSchema }) userId: string,
    @Body({ schema: changeStaffRoleSchema }) body: ChangeStaffRoleInput,
  ) {
    return this.staff.changeRole(userId, body.roleId);
  }

  @Delete(':userId')
  @HttpCode(204)
  @RequirePlatformPermission('platform_members:manage')
  async remove(@Param('userId', { schema: staffUserIdSchema }) userId: string) {
    await this.staff.remove(userId);
  }
}
