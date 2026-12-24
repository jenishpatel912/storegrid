import { z } from 'zod';
import { STORE_PERMISSIONS } from '../../access/domain/permissions.js';

export const roleIdSchema = z.uuid();

const roleName = z.string().trim().min(1).max(50);

/** At least one permission from the fixed list; a key sent twice counts once. */
const permissionList = z
  .array(z.enum(STORE_PERMISSIONS))
  .min(1)
  .transform((keys) => [...new Set(keys)].sort());

export const createRoleSchema = z.strictObject({
  name: roleName,
  permissions: permissionList,
});

export const updateRoleSchema = z
  .strictObject({
    name: roleName.optional(),
    permissions: permissionList.optional(),
  })
  .refine((body) => body.name !== undefined || body.permissions !== undefined, {
    message: 'Send a new name, new permissions, or both.',
  });

export type CreateRoleInput = z.infer<typeof createRoleSchema>;
export type UpdateRoleInput = z.infer<typeof updateRoleSchema>;
