import { buildApp } from "./app.js";
import { config } from "./config.js";
import { closeDb } from "./db/client.js";

const app = await buildApp();

const shutdown = async () => {
  await app.close();
  await closeDb();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

try {
  await app.listen({ port: config.API_PORT, host: "0.0.0.0" });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
