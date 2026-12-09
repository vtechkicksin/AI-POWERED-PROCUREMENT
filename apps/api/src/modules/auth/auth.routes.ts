import type { FastifyInstance } from "fastify";
import { sql, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "../../db/client.js";
import { organizations, users } from "../../db/schema.js";
import { withTenant } from "../../db/tenant.js";
import { parse, unauthorized } from "../../core/errors.js";
import { DUMMY_HASH, verifyPassword } from "../../core/password.js";
import { currentUser } from "../../core/auth.js";
import { audit } from "../../core/audit.js";
import type { Role } from "@procureiq/shared";

const LoginBody = z.object({
  email: z.string().email().max(200),
  password: z.string().min(1).max(200),
});

type AuthRow = {
  id: string;
  organization_id: string | null;
  email: string;
  name: string;
  role: Role;
  password_hash: string;
  is_active: boolean;
};

export async function authRoutes(app: FastifyInstance) {
  app.post(
    "/auth/login",
    { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (req) => {
      const body = parse(LoginBody, req.body);
      const result = await getDb().execute<AuthRow>(sql`SELECT * FROM auth_find_user_by_email(${body.email})`);
      const row = result.rows[0];

      // Always run bcrypt so response time doesn't reveal whether the email exists.
      const ok = await verifyPassword(body.password, row?.password_hash ?? DUMMY_HASH);
      if (!row || !ok || !row.is_active) throw unauthorized("Invalid email or password");

      const ctx = { orgId: row.organization_id, userId: row.id, role: row.role };
      const org = await withTenant(ctx, async (tx) => {
        await tx.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, row.id));
        await audit(tx, ctx, "auth.login", "user", row.id);
        if (!row.organization_id) return null;
        const [o] = await tx.select().from(organizations).where(eq(organizations.id, row.organization_id));
        return o ?? null;
      });

      const token = app.jwt.sign({ sub: row.id, org: row.organization_id, role: row.role });
      return {
        token,
        user: {
          id: row.id,
          name: row.name,
          email: row.email,
          role: row.role,
          organization: org ? { id: org.id, name: org.name, slug: org.slug } : null,
        },
      };
    },
  );

  app.get("/auth/me", { preHandler: [app.authenticate] }, async (req) => {
    const u = currentUser(req);
    const org = u.orgId
      ? await withTenant(req.ctx, async (tx) => {
          const [o] = await tx.select().from(organizations).where(eq(organizations.id, u.orgId!));
          return o ? { id: o.id, name: o.name, slug: o.slug, settings: o.settings } : null;
        })
      : null;
    return { user: { ...u, organization: org } };
  });
}
