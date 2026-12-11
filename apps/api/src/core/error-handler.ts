import type { FastifyError, FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { AppError } from './errors.js';

/** Shape of a Postgres error from the `pg` driver (only the fields we use). */
interface PgErrorLike {
  code?: string; // e.g. "23505" unique violation, "42501" insufficient privilege
  message?: string; // e.g. 'new row violates row-level security policy for table "users"'
  constraint?: string;
}

/**
 * A safe-to-log summary of an unexpected error.
 *
 * Drizzle wraps driver errors as "Failed query: <SQL> params: <values>" — the values can be
 * emails, prices, document text. So for database errors we log only the Postgres error
 * code, its message and the constraint name (none of which contain row values; pg puts
 * values in the separate `detail` field, which we deliberately skip). Never the query or params.
 */
function describeForLog(err: Error): Record<string, unknown> {
  const isDrizzleQueryError = 'query' in err && 'params' in err;
  if (isDrizzleQueryError) {
    const cause = (err.cause ?? {}) as PgErrorLike;
    return {
      kind: 'database',
      pgCode: cause.code,
      pgMessage: cause.message,
      constraint: cause.constraint,
    };
  }
  return { kind: err.name, message: err.message, stack: err.stack };
}

export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((err: FastifyError | Error, request, reply) => {
    // 1. Errors we threw on purpose: their message is meant for the caller.
    if (err instanceof AppError) {
      return reply.code(err.statusCode).send({
        error: {
          code: err.code,
          message: err.message,
          ...(err.details !== undefined && { details: err.details }),
        },
      });
    }

    // 2. Input validation: report WHICH fields are wrong, never echo the submitted values.
    if (err instanceof ZodError) {
      return reply.code(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid request',
          details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        },
      });
    }

    // 3. Fastify's own client errors (malformed JSON, body too large, wrong content type...).
    const status = (err as FastifyError).statusCode;
    if (typeof status === 'number' && status >= 400 && status < 500) {
      return reply.code(status).send({
        error: { code: (err as FastifyError).code ?? 'BAD_REQUEST', message: err.message },
      });
    }

    // 4. Anything else is a bug or an outage: log a safe summary, return a generic 500.
    request.log.error({ err: describeForLog(err) }, 'unhandled error');
    return reply.code(500).send({
      error: { code: 'INTERNAL_ERROR', message: 'Something went wrong' },
    });
  });

  app.setNotFoundHandler((_request, reply) => {
    return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
  });
}
