import type { FastifyInstance } from "fastify";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { supplierProducts, suppliers } from "../../db/schema.js";
import { withTenant } from "../../db/tenant.js";
import { requireOrg, requirePermission } from "../../core/auth.js";
import { badRequest, conflict, notFound, parse } from "../../core/errors.js";
import { audit } from "../../core/audit.js";
import {
  compareSuppliers,
  getSupplier,
  listSuppliers,
  ProductInput,
  SupplierFilter,
  SupplierInput,
  SupplierPatch,
} from "./suppliers.service.js";

const isUniqueViolation = (e: unknown) => (e as { cause?: { code?: string } }).cause?.code === "23505";

export async function supplierRoutes(app: FastifyInstance) {
  const read = { preHandler: [app.authenticate, requirePermission("supplier:read")] };
  const write = { preHandler: [app.authenticate, requirePermission("supplier:write")] };

  app.get("/suppliers", read, async (req) => {
    const f = parse(SupplierFilter, req.query);
    return withTenant(req.ctx, (tx) => listSuppliers(tx, req.ctx, f));
  });

  app.get("/suppliers/compare", read, async (req) => {
    const { ids } = parse(z.object({ ids: z.string() }), req.query);
    const list = [...new Set(ids.split(",").map((s) => s.trim()).filter(Boolean))];
    const parsed = z.array(z.string().uuid()).min(2).max(6).safeParse(list);
    if (!parsed.success) throw badRequest("Provide 2 to 6 supplier ids");
    return withTenant(req.ctx, (tx) => compareSuppliers(tx, req.ctx, parsed.data));
  });

  app.get<{ Params: { id: string } }>("/suppliers/:id", read, async (req) => {
    const id = parse(z.string().uuid(), req.params.id);
    return withTenant(req.ctx, (tx) => getSupplier(tx, req.ctx, id));
  });

  app.post("/suppliers", write, async (req, reply) => {
    const orgId = requireOrg(req);
    const body = parse(SupplierInput, req.body);
    const created = await withTenant(req.ctx, async (tx) => {
      try {
        const [s] = await tx.insert(suppliers).values({ ...body, organizationId: orgId }).returning();
        await audit(tx, req.ctx, "supplier.create", "supplier", s!.id);
        return s!;
      } catch (e) {
        if (isUniqueViolation(e)) throw conflict(`Supplier code ${body.code} already exists`);
        throw e;
      }
    });
    reply.code(201);
    return created;
  });

  app.patch<{ Params: { id: string } }>("/suppliers/:id", write, async (req) => {
    const orgId = requireOrg(req);
    const id = parse(z.string().uuid(), req.params.id);
    const body = parse(SupplierPatch, req.body);
    return withTenant(req.ctx, async (tx) => {
      const [s] = await tx
        .update(suppliers)
        .set(body)
        .where(and(eq(suppliers.id, id), eq(suppliers.organizationId, orgId)))
        .returning();
      if (!s) throw notFound("Supplier");
      await audit(tx, req.ctx, "supplier.update", "supplier", id, { fields: Object.keys(body) });
      return s;
    });
  });

  app.post<{ Params: { id: string } }>("/suppliers/:id/products", write, async (req, reply) => {
    const orgId = requireOrg(req);
    const id = parse(z.string().uuid(), req.params.id);
    const body = parse(ProductInput, req.body);
    const product = await withTenant(req.ctx, async (tx) => {
      const [s] = await tx.select({ id: suppliers.id }).from(suppliers).where(and(eq(suppliers.id, id), eq(suppliers.organizationId, orgId)));
      if (!s) throw notFound("Supplier");
      const [p] = await tx.insert(supplierProducts).values({ ...body, supplierId: id, organizationId: orgId }).returning();
      return p!;
    });
    reply.code(201);
    return product;
  });

  app.delete<{ Params: { id: string; productId: string } }>("/suppliers/:id/products/:productId", write, async (req, reply) => {
    const orgId = requireOrg(req);
    const productId = parse(z.string().uuid(), req.params.productId);
    await withTenant(req.ctx, async (tx) => {
      const deleted = await tx
        .delete(supplierProducts)
        .where(and(eq(supplierProducts.id, productId), eq(supplierProducts.organizationId, orgId)))
        .returning({ id: supplierProducts.id });
      if (!deleted.length) throw notFound("Product");
    });
    reply.code(204);
  });
}
