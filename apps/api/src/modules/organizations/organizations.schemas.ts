import { z } from 'zod';
import { paginationQuerySchema } from '../../core/pagination.js';
import { passwordSchema } from '../users/users.schemas.js';

export const slugSchema = z
  .string()
  .min(3)
  .max(50)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'lowercase letters, digits and single hyphens only');

export const createOrganizationSchema = z.object({
  name: z.string().trim().min(2).max(120),
  slug: slugSchema,
  /** The organization's first org_admin, created in the same transaction. */
  admin: z.object({
    email: z.email().max(254),
    fullName: z.string().trim().min(1).max(120),
    password: passwordSchema,
  }),
});
export type CreateOrganizationInput = z.infer<typeof createOrganizationSchema>;

export const updateOrganizationSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    isActive: z.boolean(),
  })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });
export type UpdateOrganizationInput = z.infer<typeof updateOrganizationSchema>;

export const listOrganizationsQuerySchema = paginationQuerySchema;
