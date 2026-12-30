import { z } from 'zod';
import { PLATFORM_PERMISSIONS } from '../../access/domain/permissions.js';

export const platformRoleIdSchema = z.uuid();

const roleName = z.string().trim().min(1).max(50);

/** At least one platform permission; a key sent twice counts once. */
const permissionList = z
  .array(z.enum(PLATFORM_PERMISSIONS))
  .min(1)
  .transform((keys) => [...new Set(keys)].sort());

export const createPlatformRoleSchema = z.strictObject({
  name: roleName,
  permissions: permissionList,
});

export const updatePlatformRoleSchema = z
  .strictObject({
    name: roleName.optional(),
    permissions: permissionList.optional(),
  })
  .refine((body) => body.name !== undefined || body.permissions !== undefined, {
    message: 'Send a new name, new permissions, or both.',
  });

export type CreatePlatformRoleInput = z.infer<typeof createPlatformRoleSchema>;
export type UpdatePlatformRoleInput = z.infer<typeof updatePlatformRoleSchema>;
