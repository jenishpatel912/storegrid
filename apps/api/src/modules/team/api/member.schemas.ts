import { z } from 'zod';

export const memberUserIdSchema = z.uuid();

export const changeMemberRoleSchema = z.strictObject({
  roleId: z.uuid(),
});

export type ChangeMemberRoleInput = z.infer<typeof changeMemberRoleSchema>;
