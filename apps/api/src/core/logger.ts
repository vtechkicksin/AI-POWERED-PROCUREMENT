import pino from "pino";

/**
 * Process logger for non-HTTP code (worker, agents, gateway).
 *
 * Policy: log identifiers, counts, durations and error codes — never document
 * text, prompts, model outputs or extracted commercial values. The redact list
 * is a safety net for accidental inclusion, not a licence to log payloads.
 */
export const logger = pino({
  level: process.env.LOG_LEVEL ?? (process.env.NODE_ENV === "test" ? "silent" : "info"),
  redact: {
    paths: ["prompt", "system", "messages", "content", "text", "textContent", "document", "*.prompt", "*.content", "*.text", "authorization", "password", "passwordHash"],
    censor: "[redacted]",
  },
});
