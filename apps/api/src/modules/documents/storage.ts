import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "../../config.js";

/**
 * Local-disk blob storage, partitioned by tenant. Paths are built only from
 * server-generated values (org id + content hash), never from the uploaded
 * filename, so path traversal is impossible.
 */
const root = () => path.resolve(config.STORAGE_DIR);

export async function saveBlob(orgId: string, sha256: string, ext: string, bytes: Buffer): Promise<string> {
  const rel = path.join(orgId, `${sha256}.${ext}`);
  const abs = path.join(root(), rel);
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, bytes, { flag: "w" });
  return rel;
}

export async function readBlob(storagePath: string): Promise<Buffer> {
  const abs = path.resolve(root(), storagePath);
  if (!abs.startsWith(root() + path.sep)) throw new Error("Invalid storage path");
  return readFile(abs);
}
