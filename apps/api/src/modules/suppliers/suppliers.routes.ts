import type { FastifyInstance } from 'fastify';
import { requirePermission } from '../../auth/require-permission.js';
import { withTenant } from '../../db/tenant.js';
import {
  contactInputSchema,
  contactParamsSchema,
  createProductSchema,
  createSupplierSchema,
  listSuppliersQuerySchema,
  performanceQuerySchema,
  productParamsSchema,
  supplierParamsSchema,
  updateContactSchema,
  updateProductSchema,
  updateSupplierSchema,
} from './suppliers.schemas.js';
import {
  addContact,
  addProduct,
  createSupplier,
  deleteContact,
  getSupplier,
  getSupplierPerformance,
  listSuppliers,
  updateContact,
  updateProduct,
  updateSupplier,
} from './suppliers.service.js';

/**
 * Suppliers. There is deliberately no DELETE /suppliers/:id: quotations and purchase orders
 * will reference suppliers, so they are deactivated (PATCH status) instead.
 * Every handler validates input BEFORE touching the database.
 */
export async function suppliersRoutes(app: FastifyInstance): Promise<void> {
  const canRead = { preHandler: [app.authenticate, requirePermission('supplier.read')] };
  const canManage = { preHandler: [app.authenticate, requirePermission('supplier.manage')] };

  app.get('/suppliers', canRead, async (request) => {
    const query = listSuppliersQuerySchema.parse(request.query);
    return withTenant(request.tenant, (tx) => listSuppliers(tx, request.auth, query));
  });

  app.get('/suppliers/:id', canRead, async (request) => {
    const { id } = supplierParamsSchema.parse(request.params);
    const supplier = await withTenant(request.tenant, (tx) => getSupplier(tx, request.auth, id));
    return { supplier };
  });

  app.get('/suppliers/:id/performance', canRead, async (request) => {
    const { id } = supplierParamsSchema.parse(request.params);
    const { months } = performanceQuerySchema.parse(request.query);
    const performance = await withTenant(request.tenant, (tx) =>
      getSupplierPerformance(tx, id, months),
    );
    return { performance };
  });

  app.post('/suppliers', canManage, async (request, reply) => {
    const input = createSupplierSchema.parse(request.body);
    const supplier = await withTenant(request.tenant, (tx) =>
      createSupplier(tx, request.auth, input),
    );
    return reply.code(201).send({ supplier });
  });

  app.patch('/suppliers/:id', canManage, async (request) => {
    const { id } = supplierParamsSchema.parse(request.params);
    const patch = updateSupplierSchema.parse(request.body);
    const supplier = await withTenant(request.tenant, (tx) =>
      updateSupplier(tx, request.auth, id, patch),
    );
    return { supplier };
  });

  // ---- contacts ----
  app.post('/suppliers/:id/contacts', canManage, async (request, reply) => {
    const { id } = supplierParamsSchema.parse(request.params);
    const input = contactInputSchema.parse(request.body);
    const contact = await withTenant(request.tenant, (tx) =>
      addContact(tx, request.auth, id, input),
    );
    return reply.code(201).send({ contact });
  });

  app.patch('/suppliers/:id/contacts/:contactId', canManage, async (request) => {
    const { id, contactId } = contactParamsSchema.parse(request.params);
    const patch = updateContactSchema.parse(request.body);
    const contact = await withTenant(request.tenant, (tx) =>
      updateContact(tx, request.auth, id, contactId, patch),
    );
    return { contact };
  });

  app.delete('/suppliers/:id/contacts/:contactId', canManage, async (request, reply) => {
    const { id, contactId } = contactParamsSchema.parse(request.params);
    await withTenant(request.tenant, (tx) => deleteContact(tx, request.auth, id, contactId));
    return reply.code(204).send();
  });

  // ---- products ----
  app.post('/suppliers/:id/products', canManage, async (request, reply) => {
    const { id } = supplierParamsSchema.parse(request.params);
    const input = createProductSchema.parse(request.body);
    const product = await withTenant(request.tenant, (tx) =>
      addProduct(tx, request.auth, id, input),
    );
    return reply.code(201).send({ product });
  });

  app.patch('/suppliers/:id/products/:productId', canManage, async (request) => {
    const { id, productId } = productParamsSchema.parse(request.params);
    const patch = updateProductSchema.parse(request.body);
    const product = await withTenant(request.tenant, (tx) =>
      updateProduct(tx, request.auth, id, productId, patch),
    );
    return { product };
  });
}
