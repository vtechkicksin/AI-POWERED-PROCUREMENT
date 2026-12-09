import fp from "fastify-plugin";
import jwt from "@fastify/jwt";
import { eq } from "drizzle-orm";
import type { FastifyReply, FastifyRequest } from "fastify";
import { hasPermission, ROLES, type Permission, type Role } from "@procureiq/shared";
import { z } from "zod";
import { config } from "../config.js";
import { users } from "../db/schema.js";
import { withTenant, type TenantContext } from "../db/tenant.js";
import { forbidden, unauthorized } from "./errors.js";

const JwtPayload = z.object({
  sub: z.string().uuid(),
  org: z.string().uuid().nullable(),
  role: z.enum(ROLES),
});
export type JwtPayload = z.infer<typeof JwtPayload>;

export interface AuthUser {
  id: string;
  orgId: string | null;
  role: Role;
  name: string;
  email: string;
}

declare module "fastify" {
  interface FastifyRequest {
    user_?: AuthUser;
    /** Tenant context derived from the verified token. Always use this, never body fields. */
    ctx: TenantContext;
  }
  interface FastifyInstance {
    authenticate: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}

export const authPlugin = fp(async (app) => {
  await app.register(jwt, { secret: config.JWT_SECRET, sign: { expiresIn: config.JWT_EXPIRES_IN } });

  app.decorateRequest("ctx", null as unknown as TenantContext);

  app.decorate("authenticate", async (req: FastifyRequest) => {
    let payload: JwtPayload;
    try {
      payload = JwtPayload.parse(await req.jwtVerify());
    } catch {
      throw unauthorized("Invalid or expired token");
    }

    // A SUPER_ADMIN may act inside one tenant by sending X-Org-Id. Nobody else can switch tenant.
    let orgId = payload.org;
    const requestedOrg = req.headers["x-org-id"];
    if (payload.role === "SUPER_ADMIN" && typeof requestedOrg === "string" && requestedOrg.length > 0) {
      orgId = z.string().uuid().parse(requestedOrg);
    }

    const ctx: TenantContext = { orgId, userId: payload.sub, role: payload.role };

    // Re-check the account on every request so deactivation takes effect immediately.
    const [row] = await withTenant({ ...ctx, orgId: payload.org }, (tx) =>
      tx.select().from(users).where(eq(users.id, payload.sub)).limit(1),
    );
    if (!row || !row.isActive || row.role !== payload.role || row.organizationId !== payload.org) {
      throw unauthorized("Account is inactive or has changed; please sign in again");
    }

    req.ctx = ctx;
    req.user_ = { id: row.id, orgId: row.organizationId, role: row.role, name: row.name, email: row.email };
  });
});

/** Route guard: `preHandler: [app.authenticate, requirePermission("supplier:write")]` */
export function requirePermission(...perms: Permission[]) {
  return async (req: FastifyRequest) => {
    const role = req.ctx?.role;
    if (!role || role === "SYSTEM") throw unauthorized();
    if (!perms.some((p) => hasPermission(role, p))) throw forbidden();
  };
}

/** Most business routes need a concrete tenant (SUPER_ADMIN must pick one via X-Org-Id). */
export function requireOrg(req: FastifyRequest): string {
  if (!req.ctx.orgId) throw forbidden("This action requires an organization context (X-Org-Id)");
  return req.ctx.orgId;
}

export function currentUser(req: FastifyRequest): AuthUser {
  if (!req.user_) throw unauthorized();
  return req.user_;
}
