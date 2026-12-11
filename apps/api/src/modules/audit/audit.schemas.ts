import { z } from 'zod';
import { paginationQuerySchema } from '../../core/pagination.js';

export const listAuditLogQuerySchema = paginationQuerySchema
  .extend({
    action: z.string().trim().min(1).max(100).optional(), // e.g. "user.updated"
    entityType: z.string().trim().min(1).max(50).optional(),
    entityId: z.guid().optional(),
    actorUserId: z.guid().optional(),
    /** super_admin only in practice: for org users RLS already limits rows to their org. */
    orgId: z.guid().optional(),
    // ISO 8601, e.g. 2026-12-01 or 2026-12-01T09:30:00Z
    from: z.iso.datetime({ offset: true }).or(z.iso.date()).optional(),
    to: z.iso.datetime({ offset: true }).or(z.iso.date()).optional(),
  })
  .refine((q) => !q.from || !q.to || new Date(q.from) <= new Date(q.to), {
    message: '"from" must not be after "to"',
    path: ['from'],
  });

export type ListAuditLogQuery = z.infer<typeof listAuditLogQuerySchema>;
