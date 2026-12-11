import { z } from 'zod';
import { moneySchema, quantitySchema } from '../../core/money.js';
import { paginationQuerySchema } from '../../core/pagination.js';

// These checks repeat the database CHECK constraints (migration 0003) so callers get a clear
// 400 naming the field; the database constraints remain the final safety net.

const optionalText = (max: number) => z.string().trim().min(1).max(max).optional();

export const paymentTermsSchema = z.enum(['advance', 'cod', 'net']);
export const supplierStatusSchema = z.enum(['active', 'inactive', 'blocked']);
export const productUnitSchema = z.enum([
  'each',
  'kg',
  'g',
  't',
  'm',
  'm2',
  'm3',
  'l',
  'box',
  'set',
  'hour',
]);

/** net terms need 1–365 days; advance / cash-on-delivery have 0. */
export function paymentTermsError(terms: string, days: number): string | null {
  if (terms === 'net') return days >= 1 && days <= 365 ? null : 'net terms need 1-365 days';
  return days === 0 ? null : `${terms} terms must have 0 days`;
}

/** Editable supplier fields, without defaults (shared by create and update). */
const supplierFields = {
  name: z.string().trim().min(2).max(120),
  legalName: optionalText(200),
  taxId: optionalText(50),
  email: z.email().max(254).optional(),
  phone: optionalText(40),
  website: z.url().max(200).optional(),
  addressLine: optionalText(200),
  city: optionalText(100),
  country: optionalText(100),
  categories: z.array(z.string().trim().toLowerCase().min(1).max(50)).max(20),
  paymentTerms: paymentTermsSchema,
  paymentTermsDays: z.number().int().min(0).max(365),
  currency: z.string().regex(/^[A-Z]{3}$/, 'must be a 3-letter code like USD'),
  status: supplierStatusSchema,
  internalRating: z.number().int().min(1).max(5).nullable(),
  notes: z.string().trim().max(2000).nullable(),
};

export const contactInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.email().max(254).optional(),
  phone: optionalText(40),
  title: optionalText(80),
  isPrimary: z.boolean().default(false),
});

export const createSupplierSchema = z
  .object({
    ...supplierFields,
    categories: supplierFields.categories.default([]),
    paymentTerms: supplierFields.paymentTerms.default('net'),
    paymentTermsDays: supplierFields.paymentTermsDays.optional(),
    currency: supplierFields.currency.default('USD'),
    status: supplierFields.status.default('active'),
    internalRating: supplierFields.internalRating.optional(),
    notes: supplierFields.notes.optional(),
    contacts: z.array(contactInputSchema).max(20).default([]),
  })
  // Default days follow the terms: net -> 30, advance/cod -> 0.
  .transform((s) => ({
    ...s,
    paymentTermsDays: s.paymentTermsDays ?? (s.paymentTerms === 'net' ? 30 : 0),
  }))
  .superRefine((s, ctx) => {
    const err = paymentTermsError(s.paymentTerms, s.paymentTermsDays);
    if (err) ctx.addIssue({ code: 'custom', path: ['paymentTermsDays'], message: err });
    if (s.contacts.filter((c) => c.isPrimary).length > 1) {
      ctx.addIssue({ code: 'custom', path: ['contacts'], message: 'only one primary contact' });
    }
  });
export type CreateSupplierInput = z.infer<typeof createSupplierSchema>;

export const updateSupplierSchema = z
  .object(supplierFields)
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });
export type UpdateSupplierInput = z.infer<typeof updateSupplierSchema>;

export const updateContactSchema = contactInputSchema
  .extend({ isPrimary: z.boolean() })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });
export type ContactInput = z.infer<typeof contactInputSchema>;
export type UpdateContactInput = z.infer<typeof updateContactSchema>;

const productFields = {
  sku: z.string().trim().min(1).max(60),
  name: z.string().trim().min(1).max(200),
  category: z.string().trim().toLowerCase().min(1).max(50).optional(),
  unit: productUnitSchema,
  unitPrice: moneySchema,
  leadTimeDays: z.number().int().min(0).max(3650).optional(),
  minOrderQty: quantitySchema,
  isAvailable: z.boolean(),
};

export const createProductSchema = z.object({
  ...productFields,
  unit: productFields.unit.default('each'),
  minOrderQty: productFields.minOrderQty.default('1'),
  isAvailable: productFields.isAvailable.default(true),
});
export const updateProductSchema = z
  .object(productFields)
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });
export type CreateProductInput = z.infer<typeof createProductSchema>;
export type UpdateProductInput = z.infer<typeof updateProductSchema>;

/** Sort keys; a leading "-" means descending. Rating sorts are for supplier managers only. */
export const SUPPLIER_SORTS = [
  'name',
  '-name',
  'createdAt',
  '-createdAt',
  'rating',
  '-rating',
] as const;

export const listSuppliersQuerySchema = paginationQuerySchema.extend({
  search: z.string().trim().min(1).max(100).optional(),
  status: supplierStatusSchema.optional(), // omitted = all statuses
  category: z.string().trim().toLowerCase().min(1).max(50).optional(),
  country: z.string().trim().min(1).max(100).optional(),
  minRating: z.coerce.number().int().min(1).max(5).optional(), // supplier managers only
  sort: z.enum(SUPPLIER_SORTS).default('name'),
});
export type ListSuppliersQuery = z.infer<typeof listSuppliersQuerySchema>;

export const supplierParamsSchema = z.object({ id: z.guid() });
export const contactParamsSchema = z.object({ id: z.guid(), contactId: z.guid() });
export const productParamsSchema = z.object({ id: z.guid(), productId: z.guid() });

/** ?months=12 — the look-back window for performance metrics, by promised date. */
export const performanceQuerySchema = z.object({
  months: z.coerce.number().int().min(1).max(36).default(12),
});
