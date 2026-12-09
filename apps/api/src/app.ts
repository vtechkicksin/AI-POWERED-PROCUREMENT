import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import { ZodError } from "zod";
import { config } from "./config.js";
import { authPlugin } from "./core/auth.js";
import { AppError, formatZodIssues } from "./core/errors.js";
import { authRoutes } from "./modules/auth/auth.routes.js";
import { userRoutes } from "./modules/users/users.routes.js";
import { organizationRoutes } from "./modules/organizations/organizations.routes.js";
import { supplierRoutes } from "./modules/suppliers/suppliers.routes.js";
import { purchaseRequestRoutes } from "./modules/purchase-requests/pr.routes.js";
import { documentRoutes } from "./modules/documents/documents.routes.js";

export async function buildApp(opts: { logger?: boolean } = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts.logger === false ? false : {
      level: config.NODE_ENV === "production" ? "info" : "debug",
      // Never log bodies (they may contain document text) or auth headers.
      redact: ["req.headers.authorization", "req.body", "res.body"],
    },
    bodyLimit: 1024 * 1024,
  });

  await app.register(cors, { origin: config.WEB_ORIGIN.split(","), credentials: true });
  await app.register(rateLimit, { global: false });
  await app.register(authPlugin);

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof AppError) {
      return reply.code(err.statusCode).send({ error: { code: err.code, message: err.message, details: err.details } });
    }
    if (err instanceof ZodError) {
      return reply.code(400).send({ error: { code: "BAD_REQUEST", message: "Validation failed", details: formatZodIssues(err) } });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) {
      return reply.code(status).send({ error: { code: "REQUEST_ERROR", message: (err as Error).message } });
    }
    req.log.error({ err }, "unhandled error");
    return reply.code(500).send({ error: { code: "INTERNAL", message: "Something went wrong" } });
  });

  app.get("/health", async () => ({ status: "ok" }));

  await app.register(
    async (api) => {
      await api.register(authRoutes);
      await api.register(userRoutes);
      await api.register(organizationRoutes);
      await api.register(supplierRoutes);
      await api.register(purchaseRequestRoutes);
      await api.register(documentRoutes);
    },
    { prefix: "/api" },
  );

  return app;
}
