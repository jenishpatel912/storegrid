import { z } from 'zod';

export const staffUserIdSchema = z.uuid();

export const changeStaffRoleSchema = z.strictObject({
  roleId: z.uuid(),
});

export type ChangeStaffRoleInput = z.infer<typeof changeStaffRoleSchema>;
