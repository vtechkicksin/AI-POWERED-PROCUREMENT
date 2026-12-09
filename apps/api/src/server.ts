import Fastify from "fastify";
import { config } from "./config.js";

const app = Fastify({ logger: { level: config.NODE_ENV === "production" ? "info" : "debug" } });

app.get("/health", async () => ({ status: "ok" }));

app.listen({ port: config.API_PORT, host: "0.0.0.0" }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});
