import type { FastifyInstance } from "fastify";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { organizations, type OrgSettings } from "../../db/schema.js";
import { withTenant } from "../../db/tenant.js";
import { requireOrg, requirePermission } from "../../core/auth.js";
import { notFound, parse } from "../../core/errors.js";
import { audit } from "../../core/audit.js";

export const DEFAULT_ORG_SETTINGS: OrgSettings = {
  scoringWeights: { cost: 0.4, delivery: 0.2, paymentTerms: 0.1, performance: 0.2, risk: 0.1 },
  approvalThreshold: 25_000,
  currency: "USD",
  minExtractionConfidence: 0.7,
};

const Weights = z.object({
  cost: z.number().min(0).max(1),
  delivery: z.number().min(0).max(1),
  paymentTerms: z.number().min(0).max(1),
  performance: z.number().min(0).max(1),
  risk: z.number().min(0).max(1),
});

const SettingsPatch = z.object({
  scoringWeights: Weights.refine((w) => Object.values(w).some((v) => v > 0), "At least one weight must be > 0").optional(),
  approvalThreshold: z.number().min(0).optional(),
  currency: z.string().length(3).optional(),
  minExtractionConfidence: z.number().min(0).max(1).optional(),
});

const CreateOrg = z.object({
  name: z.string().min(2).max(120),
  slug: z.string().regex(/^[a-z0-9-]{2,40}$/),
});

export async function organizationRoutes(app: FastifyInstance) {
  app.get("/organizations", { preHandler: [app.authenticate, requirePermission("org:manage")] }, async (req) =>
    withTenant(req.ctx, (tx) => tx.select().from(organizations).orderBy(asc(organizations.name))),
  );

  app.post("/organizations", { preHandler: [app.authenticate, requirePermission("org:manage")] }, async (req, reply) => {
    const body = parse(CreateOrg, req.body);
    const org = await withTenant(req.ctx, async (tx) => {
      const [o] = await tx.insert(organizations).values({ ...body, settings: DEFAULT_ORG_SETTINGS }).returning();
      await audit(tx, { ...req.ctx, orgId: o!.id }, "org.create", "organization", o!.id);
      return o!;
    });
    reply.code(201);
    return org;
  });

  app.get("/organization/settings", { preHandler: [app.authenticate] }, async (req) => {
    const orgId = requireOrg(req);
    const [o] = await withTenant(req.ctx, (tx) => tx.select().from(organizations).where(eq(organizations.id, orgId)));
    if (!o) throw notFound("Organization");
    return o.settings;
  });

  app.patch(
    "/organization/settings",
    { preHandler: [app.authenticate, requirePermission("settings:manage")] },
    async (req) => {
      const orgId = requireOrg(req);
      const patch = parse(SettingsPatch, req.body);
      return withTenant(req.ctx, async (tx) => {
        const [o] = await tx.select().from(organizations).where(eq(organizations.id, orgId));
        if (!o) throw notFound("Organization");
        const settings: OrgSettings = { ...o.settings, ...patch } as OrgSettings;
        await tx.update(organizations).set({ settings }).where(eq(organizations.id, orgId));
        await audit(tx, req.ctx, "org.settings.update", "organization", orgId, { fields: Object.keys(patch) });
        return settings;
      });
    },
  );
}
