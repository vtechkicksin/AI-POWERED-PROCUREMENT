import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { ForbiddenError } from '../src/core/errors.js';
import { pool } from '../src/db/pool.js';

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  // Test-only routes, added before the app is ready.
  app.get('/test/forbidden', async () => {
    throw new ForbiddenError();
  });
  app.get('/test/db-crash', async () => {
    // Shaped like Drizzle's wrapped error: the message contains SQL and parameter values.
    const err = new Error(
      'Failed query: select * from users where email = $1\nparams: secret.person@acme.test',
    );
    Object.assign(err, {
      query: 'select ...',
      params: ['secret.person@acme.test'],
      cause: { code: '42501', message: 'permission denied' },
    });
    throw err;
  });
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

describe('central error handler', () => {
  it('turns an AppError into its status and a consistent body', async () => {
    const res = await app.inject({ method: 'GET', url: '/test/forbidden' });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({
      error: { code: 'FORBIDDEN', message: 'You do not have permission to do this' },
    });
  });

  it('hides unexpected errors behind a generic 500 (no SQL, no values)', async () => {
    const res = await app.inject({ method: 'GET', url: '/test/db-crash' });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({
      error: { code: 'INTERNAL_ERROR', message: 'Something went wrong' },
    });
    expect(res.body).not.toMatch(/secret\.person|select|Failed query/i);
  });

  it('answers unknown routes with a JSON 404', async () => {
    const res = await app.inject({ method: 'GET', url: '/does-not-exist' });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('NOT_FOUND');
  });
});
