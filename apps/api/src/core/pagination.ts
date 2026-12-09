import { z } from "zod";

export const PageQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export type Page<T> = { items: T[]; total: number; page: number; pageSize: number };

export const offsetOf = (p: { page: number; pageSize: number }) => (p.page - 1) * p.pageSize;
