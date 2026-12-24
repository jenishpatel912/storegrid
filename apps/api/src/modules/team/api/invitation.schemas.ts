import { z } from 'zod';

export const invitationIdSchema = z.uuid();

export const createInvitationSchema = z.strictObject({
  // The same rules as sign-up (and the database's CHECK): trimmed, lowercase, a valid address.
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  roleId: z.uuid(),
});

export type CreateInvitationInput = z.infer<typeof createInvitationSchema>;
