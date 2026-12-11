import { hasPermission } from '@procurement/shared';
import {
  and,
  arrayContains,
  asc,
  count,
  desc,
  eq,
  gte,
  ilike,
  ne,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { AuthContext } from '../../auth/authenticate.js';
import { recordAudit } from '../../core/audit.js';
import { isUniqueViolation } from '../../core/db-errors.js';
import { ConflictError, NotFoundError, ValidationError } from '../../core/errors.js';
import { offsetOf, toPage } from '../../core/pagination.js';
import { escapeLike } from '../../core/sql.js';
import {
  supplierContacts,
  supplierDeliveries,
  supplierProducts,
  suppliers,
} from '../../db/schema/index.js';
import type { Tx } from '../../db/tenant.js';
import { computePerformance } from './performance.js';
import {
  paymentTermsError,
  type ContactInput,
  type CreateProductInput,
  type CreateSupplierInput,
  type ListSuppliersQuery,
  type UpdateContactInput,
  type UpdateProductInput,
  type UpdateSupplierInput,
} from './suppliers.schemas.js';

// ---------------------------------------------------------------------------
// Visibility of internal procurement opinions
// ---------------------------------------------------------------------------

/** Internal rating and notes are procurement's own opinions: only supplier managers see them. */
export const canSeeInternal = (actor: AuthContext) => hasPermission(actor.role, 'supplier.manage');

function present<T extends { internalRating: number | null; notes: string | null }>(
  supplier: T,
  internal: boolean,
) {
  if (internal) return supplier;
  const { internalRating: _rating, notes: _notes, ...rest } = supplier;
  return rest;
}

const supplierColumns = {
  id: suppliers.id,
  name: suppliers.name,
  legalName: suppliers.legalName,
  taxId: suppliers.taxId,
  email: suppliers.email,
  phone: suppliers.phone,
  website: suppliers.website,
  addressLine: suppliers.addressLine,
  city: suppliers.city,
  country: suppliers.country,
  categories: suppliers.categories,
  paymentTerms: suppliers.paymentTerms,
  paymentTermsDays: suppliers.paymentTermsDays,
  currency: suppliers.currency,
  status: suppliers.status,
  internalRating: suppliers.internalRating,
  notes: suppliers.notes,
  createdAt: suppliers.createdAt,
  updatedAt: suppliers.updatedAt,
};

const contactColumns = {
  id: supplierContacts.id,
  name: supplierContacts.name,
  email: supplierContacts.email,
  phone: supplierContacts.phone,
  title: supplierContacts.title,
  isPrimary: supplierContacts.isPrimary,
};

const productColumns = {
  id: supplierProducts.id,
  sku: supplierProducts.sku,
  name: supplierProducts.name,
  category: supplierProducts.category,
  unit: supplierProducts.unit,
  unitPrice: supplierProducts.unitPrice, // decimal string, e.g. "1250.50"
  leadTimeDays: supplierProducts.leadTimeDays,
  minOrderQty: supplierProducts.minOrderQty,
  isAvailable: supplierProducts.isAvailable,
};

/** Translates unique-index violations into friendly 409s; rethrows anything else. */
function rethrowConflict(err: unknown): never {
  if (isUniqueViolation(err, 'suppliers_org_name_uq')) {
    throw new ConflictError('A supplier with this name already exists');
  }
  if (isUniqueViolation(err, 'supplier_products_sku_uq')) {
    throw new ConflictError('This supplier already has a product with this SKU');
  }
  // Two requests making different contacts primary at the same moment: both clear the old
  // primary, both write theirs, and the one-primary index rejects whichever commits second.
  if (isUniqueViolation(err, 'supplier_contacts_one_primary_uq')) {
    throw new ConflictError('Another primary contact was set at the same time, try again');
  }
  throw err;
}

/** RLS hides other organizations' suppliers, so "not yours" and "doesn't exist" look the same. */
async function requireSupplier(tx: Tx, id: string) {
  const [row] = await tx
    .select({
      id: suppliers.id,
      orgId: suppliers.orgId,
      paymentTerms: suppliers.paymentTerms,
      paymentTermsDays: suppliers.paymentTermsDays,
    })
    .from(suppliers)
    .where(eq(suppliers.id, id));
  if (!row) throw new NotFoundError('Supplier not found');
  return row;
}

// ---------------------------------------------------------------------------
// Suppliers
// ---------------------------------------------------------------------------

/** ORDER BY for each sort key. Ratings can be NULL (unrated): those always go last. */
const SORT_ORDER: Record<ListSuppliersQuery['sort'], SQL[]> = {
  name: [asc(suppliers.name)],
  '-name': [desc(suppliers.name)],
  createdAt: [asc(suppliers.createdAt)],
  '-createdAt': [desc(suppliers.createdAt)],
  rating: [sql`${suppliers.internalRating} ASC NULLS LAST`],
  '-rating': [sql`${suppliers.internalRating} DESC NULLS LAST`],
};

export async function listSuppliers(tx: Tx, actor: AuthContext, query: ListSuppliersQuery) {
  const internal = canSeeInternal(actor);

  // Filtering or sorting by a hidden field would leak it ("which suppliers are rated >= 4?").
  if (!internal) {
    const details = [];
    if (query.minRating !== undefined) {
      details.push({ path: 'minRating', message: 'not available for your role' });
    }
    if (query.sort.endsWith('rating')) {
      details.push({ path: 'sort', message: 'not available for your role' });
    }
    if (details.length > 0) throw new ValidationError('Invalid request', details);
  }

  const pattern = query.search ? `%${escapeLike(query.search)}%` : undefined;
  // RLS already limits rows to the caller's organization; these only narrow further.
  const where = and(
    pattern
      ? or(
          ilike(suppliers.name, pattern),
          ilike(suppliers.legalName, pattern),
          ilike(suppliers.email, pattern),
          ilike(suppliers.city, pattern),
        )
      : undefined,
    query.status ? eq(suppliers.status, query.status) : undefined,
    // categories @> ARRAY['steel'] — can use the GIN index from migration 0003.
    query.category ? arrayContains(suppliers.categories, [query.category]) : undefined,
    query.country ? sql`lower(${suppliers.country}) = ${query.country.toLowerCase()}` : undefined,
    query.minRating !== undefined ? gte(suppliers.internalRating, query.minRating) : undefined,
  );

  const rows = await tx
    .select(supplierColumns)
    .from(suppliers)
    .where(where)
    // id breaks ties, so the same row never shows up on two pages.
    .orderBy(...SORT_ORDER[query.sort], asc(suppliers.id))
    .limit(query.pageSize)
    .offset(offsetOf(query));
  // Same filters, so "total" counts what the list shows.
  const [{ total } = { total: 0 }] = await tx
    .select({ total: count() })
    .from(suppliers)
    .where(where);

  return toPage(
    rows.map((s) => present(s, internal)),
    total,
    query,
  );
}

export async function getSupplier(tx: Tx, actor: AuthContext, id: string) {
  const [supplier] = await tx.select(supplierColumns).from(suppliers).where(eq(suppliers.id, id));
  if (!supplier) throw new NotFoundError('Supplier not found');

  // Sequential, not Promise.all: one transaction = one connection (see withTenant).
  const contacts = await tx
    .select(contactColumns)
    .from(supplierContacts)
    .where(eq(supplierContacts.supplierId, id))
    .orderBy(asc(supplierContacts.name));
  const products = await tx
    .select(productColumns)
    .from(supplierProducts)
    .where(eq(supplierProducts.supplierId, id))
    .orderBy(asc(supplierProducts.sku));

  return { ...present(supplier, canSeeInternal(actor)), contacts, products };
}

export async function createSupplier(tx: Tx, actor: AuthContext, input: CreateSupplierInput) {
  const { contacts, ...fields } = input;
  const orgId = actor.orgId!; // supplier.manage is never granted to super_admin (no org)

  let supplier;
  try {
    [supplier] = await tx
      .insert(suppliers)
      .values({ ...fields, orgId })
      .returning({ id: suppliers.id });
  } catch (err) {
    rethrowConflict(err);
  }
  const supplierId = supplier!.id;

  for (const contact of contacts) {
    await tx.insert(supplierContacts).values({ ...contact, orgId, supplierId });
  }

  await recordAudit(tx, {
    orgId,
    actorUserId: actor.userId,
    action: 'supplier.created',
    entityType: 'supplier',
    entityId: supplierId,
    metadata: { contacts: contacts.length },
  });
  return getSupplier(tx, actor, supplierId);
}

export async function updateSupplier(
  tx: Tx,
  actor: AuthContext,
  id: string,
  patch: UpdateSupplierInput,
) {
  const current = await requireSupplier(tx, id);

  // Terms and days must be consistent AFTER the change, so check the merged result.
  const terms = patch.paymentTerms ?? current.paymentTerms;
  const days = patch.paymentTermsDays ?? current.paymentTermsDays;
  const termsError = paymentTermsError(terms, days);
  if (termsError) {
    throw new ValidationError('Invalid request', [
      { path: 'paymentTermsDays', message: termsError },
    ]);
  }

  try {
    await tx.update(suppliers).set(patch).where(eq(suppliers.id, id));
  } catch (err) {
    rethrowConflict(err);
  }

  await recordAudit(tx, {
    orgId: current.orgId,
    actorUserId: actor.userId,
    action: 'supplier.updated',
    entityType: 'supplier',
    entityId: id,
    changedFields: Object.keys(patch).sort(),
  });
  return getSupplier(tx, actor, id);
}

// ---------------------------------------------------------------------------
// Contacts
// ---------------------------------------------------------------------------

/** Clears the current primary contact, so a new one can be set (one primary per supplier). */
async function clearPrimary(tx: Tx, supplierId: string, exceptId?: string) {
  await tx
    .update(supplierContacts)
    .set({ isPrimary: false })
    .where(
      and(
        eq(supplierContacts.supplierId, supplierId),
        eq(supplierContacts.isPrimary, true),
        exceptId ? ne(supplierContacts.id, exceptId) : undefined,
      ),
    );
}

export async function addContact(
  tx: Tx,
  actor: AuthContext,
  supplierId: string,
  input: ContactInput,
) {
  const supplier = await requireSupplier(tx, supplierId);
  if (input.isPrimary) await clearPrimary(tx, supplierId);

  let contact;
  try {
    [contact] = await tx
      .insert(supplierContacts)
      .values({ ...input, orgId: supplier.orgId, supplierId })
      .returning(contactColumns);
  } catch (err) {
    rethrowConflict(err);
  }

  await recordAudit(tx, {
    orgId: supplier.orgId,
    actorUserId: actor.userId,
    action: 'supplier_contact.created',
    entityType: 'supplier_contact',
    entityId: contact!.id,
    metadata: { supplierId },
  });
  return contact!;
}

export async function updateContact(
  tx: Tx,
  actor: AuthContext,
  supplierId: string,
  contactId: string,
  patch: UpdateContactInput,
) {
  const supplier = await requireSupplier(tx, supplierId);
  if (patch.isPrimary) await clearPrimary(tx, supplierId, contactId);

  // The contact must belong to THIS supplier, not just to the organization.
  let contact;
  try {
    [contact] = await tx
      .update(supplierContacts)
      .set(patch)
      .where(and(eq(supplierContacts.id, contactId), eq(supplierContacts.supplierId, supplierId)))
      .returning(contactColumns);
  } catch (err) {
    rethrowConflict(err);
  }
  if (!contact) throw new NotFoundError('Contact not found');

  await recordAudit(tx, {
    orgId: supplier.orgId,
    actorUserId: actor.userId,
    action: 'supplier_contact.updated',
    entityType: 'supplier_contact',
    entityId: contactId,
    changedFields: Object.keys(patch).sort(),
    metadata: { supplierId },
  });
  return contact;
}

export async function deleteContact(
  tx: Tx,
  actor: AuthContext,
  supplierId: string,
  contactId: string,
) {
  const supplier = await requireSupplier(tx, supplierId);
  const [deleted] = await tx
    .delete(supplierContacts)
    .where(and(eq(supplierContacts.id, contactId), eq(supplierContacts.supplierId, supplierId)))
    .returning({ id: supplierContacts.id });
  if (!deleted) throw new NotFoundError('Contact not found');

  await recordAudit(tx, {
    orgId: supplier.orgId,
    actorUserId: actor.userId,
    action: 'supplier_contact.deleted',
    entityType: 'supplier_contact',
    entityId: contactId,
    metadata: { supplierId },
  });
}

// ---------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------

export async function addProduct(
  tx: Tx,
  actor: AuthContext,
  supplierId: string,
  input: CreateProductInput,
) {
  const supplier = await requireSupplier(tx, supplierId);
  let product;
  try {
    [product] = await tx
      .insert(supplierProducts)
      .values({ ...input, orgId: supplier.orgId, supplierId })
      .returning(productColumns);
  } catch (err) {
    rethrowConflict(err);
  }

  await recordAudit(tx, {
    orgId: supplier.orgId,
    actorUserId: actor.userId,
    action: 'supplier_product.created',
    entityType: 'supplier_product',
    entityId: product!.id,
    metadata: { supplierId },
  });
  return product!;
}

export async function updateProduct(
  tx: Tx,
  actor: AuthContext,
  supplierId: string,
  productId: string,
  patch: UpdateProductInput,
) {
  const supplier = await requireSupplier(tx, supplierId);
  let product;
  try {
    [product] = await tx
      .update(supplierProducts)
      .set(patch)
      .where(and(eq(supplierProducts.id, productId), eq(supplierProducts.supplierId, supplierId)))
      .returning(productColumns);
  } catch (err) {
    rethrowConflict(err);
  }
  if (!product) throw new NotFoundError('Product not found');

  await recordAudit(tx, {
    orgId: supplier.orgId,
    actorUserId: actor.userId,
    action: 'supplier_product.updated',
    entityType: 'supplier_product',
    entityId: productId,
    changedFields: Object.keys(patch).sort(),
    metadata: { supplierId },
  });
  return product;
}

// ---------------------------------------------------------------------------
// Performance (delivery history)
// ---------------------------------------------------------------------------

export async function getSupplierPerformance(tx: Tx, supplierId: string, months: number) {
  await requireSupplier(tx, supplierId);
  const d = supplierDeliveries;
  const isLate = sql`${d.deliveredDate} > ${d.promisedDate}`;

  // SQL only COUNTS; computePerformance() does the maths. date - date = whole days in Postgres.
  const [counts] = await tx
    .select({
      total: count(),
      delivered: count(d.deliveredDate), // count(column) skips NULLs
      onTime: sql<number>`count(*) FILTER (WHERE ${d.deliveredDate} <= ${d.promisedDate})`.mapWith(
        Number,
      ),
      late: sql<number>`count(*) FILTER (WHERE ${isLate})`.mapWith(Number),
      totalDaysLate:
        sql<number>`coalesce(sum(${d.deliveredDate} - ${d.promisedDate}) FILTER (WHERE ${isLate}), 0)`.mapWith(
          Number,
        ),
      qualityIssues:
        sql<number>`count(*) FILTER (WHERE ${d.deliveredDate} IS NOT NULL AND ${d.qualityIssue})`.mapWith(
          Number,
        ),
      overdue:
        sql<number>`count(*) FILTER (WHERE ${d.deliveredDate} IS NULL AND ${d.promisedDate} < current_date)`.mapWith(
          Number,
        ),
    })
    .from(d)
    .where(
      and(
        eq(d.supplierId, supplierId),
        sql`${d.promisedDate} > current_date - make_interval(months => ${months})`,
      ),
    );

  return computePerformance(counts!, months);
}
