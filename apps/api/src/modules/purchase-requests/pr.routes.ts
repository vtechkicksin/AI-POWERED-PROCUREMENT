import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { withTenant } from "../../db/tenant.js";
import { requireOrg, requirePermission } from "../../core/auth.js";
import { parse } from "../../core/errors.js";
import {
  createPurchaseRequest,
  getPurchaseRequest,
  listPurchaseRequests,
  PrFilter,
  PrInput,
  PrPatch,
  transitionPurchaseRequest,
  TransitionInput,
  updateDraft,
} from "./pr.service.js";

const Id = z.string().uuid();

export async function purchaseRequestRoutes(app: FastifyInstance) {
  // Any authenticated tenant member can read; visibility (own vs all) is applied in the service.
  const read = { preHandler: [app.authenticate, requirePermission("pr:read:own", "pr:read:all")] };

  app.get("/purchase-requests", read, async (req) => {
    const f = parse(PrFilter, req.query);
    return withTenant(req.ctx, (tx) => listPurchaseRequests(tx, req.ctx, f));
  });

  app.get<{ Params: { id: string } }>("/purchase-requests/:id", read, async (req) => {
    const id = parse(Id, req.params.id);
    return withTenant(req.ctx, (tx) => getPurchaseRequest(tx, req.ctx, id));
  });

  app.post("/purchase-requests", { preHandler: [app.authenticate, requirePermission("pr:create")] }, async (req, reply) => {
    const orgId = requireOrg(req);
    const body = parse(PrInput, req.body);
    const pr = await withTenant(req.ctx, (tx) => createPurchaseRequest(tx, req.ctx, orgId, body));
    reply.code(201);
    return pr;
  });

  app.patch<{ Params: { id: string } }>(
    "/purchase-requests/:id",
    { preHandler: [app.authenticate, requirePermission("pr:create")] },
    async (req) => {
      const id = parse(Id, req.params.id);
      const body = parse(PrPatch, req.body);
      return withTenant(req.ctx, async (tx) => {
        await updateDraft(tx, req.ctx, id, body);
        return getPurchaseRequest(tx, req.ctx, id);
      });
    },
  );

  // State changes go through one endpoint so every rule lives in the state machine.
  app.post<{ Params: { id: string } }>("/purchase-requests/:id/transitions", read, async (req) => {
    const id = parse(Id, req.params.id);
    const body = parse(TransitionInput, req.body);
    return withTenant(req.ctx, (tx) => transitionPurchaseRequest(tx, req.ctx, id, body));
  });
}
