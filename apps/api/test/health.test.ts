import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db/pool.js';

describe('GET /health', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('returns ok when the database is reachable', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', db: 'up' });
  });

  it('is connected to the TEST database as the restricted app_user role', async () => {
    const { rows } = await pool.query<{ db: string; usr: string }>(
      'SELECT current_database() AS db, current_user AS usr',
    );

    expect(rows[0]).toEqual({ db: 'procurement_test', usr: 'app_user' });
  });
});
