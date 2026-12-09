import type { FastifyInstance } from "fastify";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { ROLES } from "@procureiq/shared";
import { users } from "../../db/schema.js";
import { withTenant } from "../../db/tenant.js";
import { requireOrg, requirePermission } from "../../core/auth.js";
import { conflict, forbidden, notFound, parse } from "../../core/errors.js";
import { hashPassword } from "../../core/password.js";
import { audit } from "../../core/audit.js";

const publicUser = {
  id: users.id,
  email: users.email,
  name: users.name,
  role: users.role,
  department: users.department,
  isActive: users.isActive,
  organizationId: users.organizationId,
  lastLoginAt: users.lastLoginAt,
  createdAt: users.createdAt,
};

// SUPER_ADMIN accounts are platform-level and can't be created through tenant APIs.
const TenantRole = z.enum(ROLES).exclude(["SUPER_ADMIN"]);

const CreateUser = z.object({
  email: z.string().email().max(200),
  name: z.string().min(1).max(120),
  password: z.string().min(8).max(200),
  role: TenantRole,
  department: z.string().max(80).optional(),
});

const UpdateUser = z.object({
  name: z.string().min(1).max(120).optional(),
  role: TenantRole.optional(),
  department: z.string().max(80).nullable().optional(),
  isActive: z.boolean().optional(),
});

export async function userRoutes(app: FastifyInstance) {
  const guard = { preHandler: [app.authenticate, requirePermission("user:manage")] };

  app.get("/users", guard, async (req) =>
    withTenant(req.ctx, (tx) => {
      const q = tx.select(publicUser).from(users);
      return req.ctx.orgId
        ? q.where(eq(users.organizationId, req.ctx.orgId)).orderBy(asc(users.name))
        : q.orderBy(asc(users.name));
    }),
  );

  app.post("/users", guard, async (req, reply) => {
    const orgId = requireOrg(req);
    const body = parse(CreateUser, req.body);
    const passwordHash = await hashPassword(body.password);
    const created = await withTenant(req.ctx, async (tx) => {
      try {
        const [u] = await tx
          .insert(users)
          .values({ organizationId: orgId, email: body.email.toLowerCase(), name: body.name, role: body.role, department: body.department, passwordHash })
          .returning(publicUser);
        await audit(tx, req.ctx, "user.create", "user", u!.id, { role: body.role });
        return u!;
      } catch (e) {
        if ((e as { cause?: { code?: string } }).cause?.code === "23505") throw conflict("Email already in use");
        throw e;
      }
    });
    reply.code(201);
    return created;
  });

  app.patch<{ Params: { id: string } }>("/users/:id", guard, async (req) => {
    const orgId = requireOrg(req);
    const body = parse(UpdateUser, req.body);
    if (req.params.id === req.ctx.userId && (body.role || body.isActive === false)) {
      throw forbidden("You cannot change your own role or deactivate yourself");
    }
    return withTenant(req.ctx, async (tx) => {
      const [u] = await tx
        .update(users)
        .set(body)
        .where(and(eq(users.id, req.params.id), eq(users.organizationId, orgId)))
        .returning(publicUser);
      if (!u) throw notFound("User");
      await audit(tx, req.ctx, "user.update", "user", u.id, { fields: Object.keys(body) });
      return u;
    });
  });
}
