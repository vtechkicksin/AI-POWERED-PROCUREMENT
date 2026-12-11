import { ROLES } from '@procurement/shared';
import { z } from 'zod';
import { paginationQuerySchema } from '../../core/pagination.js';

/** Roles the API may assign. super_admin is never created or granted through the API. */
export const ASSIGNABLE_ROLES = ROLES.filter((r) => r !== 'super_admin') as [
  'org_admin',
  'procurement_manager',
  'employee',
  'approver',
];
export const assignableRoleSchema = z.enum(ASSIGNABLE_ROLES);

export const passwordSchema = z.string().min(10, 'must be at least 10 characters').max(200);

export const createUserSchema = z.object({
  email: z.email().max(254),
  fullName: z.string().trim().min(1).max(120),
  password: passwordSchema,
  role: assignableRoleSchema,
  department: z.string().trim().min(1).max(80).optional(),
  /** Only a super_admin may (and must) choose the organization. */
  orgId: z.guid().optional(),
});
export type CreateUserInput = z.infer<typeof createUserSchema>;

export const updateUserSchema = z
  .object({
    fullName: z.string().trim().min(1).max(120),
    department: z.string().trim().min(1).max(80).nullable(),
    role: assignableRoleSchema,
    isActive: z.boolean(),
  })
  .partial()
  .strict() // unknown fields (e.g. "email", "orgId", "passwordHash") are rejected, not ignored
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });
export type UpdateUserInput = z.infer<typeof updateUserSchema>;

export const listUsersQuerySchema = paginationQuerySchema.extend({
  role: z.enum(ROLES).optional(),
  isActive: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  search: z.string().trim().min(1).max(100).optional(),
  /** super_admin only: narrow the list to one organization. */
  orgId: z.guid().optional(),
});
export type ListUsersQuery = z.infer<typeof listUsersQuerySchema>;

export const idParamSchema = z.object({ id: z.guid() });
