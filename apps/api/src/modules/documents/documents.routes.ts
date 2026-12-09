import type { FastifyInstance } from "fastify";
import multipart from "@fastify/multipart";
import { z } from "zod";
import { config } from "../../config.js";
import { withTenant } from "../../db/tenant.js";
import { requireOrg, requirePermission } from "../../core/auth.js";
import { badRequest, parse } from "../../core/errors.js";
import { readBlob } from "./storage.js";
import { DocumentFilter, getDocument, listDocuments, UploadFields, uploadDocument } from "./documents.service.js";

const Id = z.string().uuid();

export async function documentRoutes(app: FastifyInstance) {
  await app.register(multipart, {
    limits: { fileSize: config.MAX_UPLOAD_MB * 1024 * 1024, files: 1, fields: 10, fieldSize: 1024 },
  });

  const read = { preHandler: [app.authenticate, requirePermission("document:read")] };

  app.post("/documents", { preHandler: [app.authenticate, requirePermission("document:upload", "knowledge:manage")] }, async (req, reply) => {
    const orgId = requireOrg(req);
    const part = await req.file();
    if (!part) throw badRequest("Missing file");
    const bytes = await part.toBuffer().catch(() => {
      throw badRequest(`File exceeds ${config.MAX_UPLOAD_MB} MB`);
    });
    const raw: Record<string, string> = {};
    for (const [k, v] of Object.entries(part.fields)) {
      const field = Array.isArray(v) ? v[0] : v;
      if (field && field.type === "field") raw[k] = String(field.value);
    }
    const fields = parse(UploadFields, raw);
    const doc = await withTenant(req.ctx, (tx) => uploadDocument(tx, req.ctx, orgId, { filename: part.filename, bytes, fields }));
    reply.code(201);
    return doc;
  });

  app.get("/documents", read, async (req) => {
    const f = parse(DocumentFilter, req.query);
    return withTenant(req.ctx, (tx) => listDocuments(tx, req.ctx, f));
  });

  app.get<{ Params: { id: string }; Querystring: { includeText?: string } }>("/documents/:id", read, async (req) => {
    const id = parse(Id, req.params.id);
    const doc = await withTenant(req.ctx, (tx) => getDocument(tx, req.ctx, id, { includeText: req.query.includeText === "true" }));
    const { storagePath: _omit, ...publicDoc } = doc;
    return publicDoc;
  });

  app.get<{ Params: { id: string } }>("/documents/:id/download", read, async (req, reply) => {
    const id = parse(Id, req.params.id);
    const doc = await withTenant(req.ctx, (tx) => getDocument(tx, req.ctx, id, { includeText: false }));
    const bytes = await readBlob(doc.storagePath);
    reply
      .header("Content-Type", doc.mimeType)
      .header("Content-Disposition", `attachment; filename="${doc.filename.replace(/"/g, "")}"`)
      .header("X-Content-Type-Options", "nosniff");
    return reply.send(bytes);
  });
}
