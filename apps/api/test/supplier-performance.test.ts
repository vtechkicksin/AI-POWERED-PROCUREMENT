import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db/pool.js';
import { computePerformance, type DeliveryCounts } from '../src/modules/suppliers/performance.js';
import { createTestDb } from './helpers/db.js';

// ---------------------------------------------------------------------------
// Pure maths: exact numbers, no database
// ---------------------------------------------------------------------------

const counts = (c: Partial<DeliveryCounts>): DeliveryCounts => ({
  total: 0,
  delivered: 0,
  onTime: 0,
  late: 0,
  totalDaysLate: 0,
  qualityIssues: 0,
  overdue: 0,
  ...c,
});

describe('computePerformance', () => {
  it('perfect record -> 100', () => {
    const p = computePerformance(counts({ total: 5, delivered: 5, onTime: 5 }), 12);
    expect(p).toMatchObject({
      onTimeRate: 1,
      qualityIssueRate: 0,
      avgDaysLate: 0,
      score: 100,
      sufficientData: true,
    });
  });

  it('everything late, no quality issues -> only the quality part (30)', () => {
    const p = computePerformance(
      counts({ total: 4, delivered: 4, late: 4, totalDaysLate: 10 }),
      12,
    );
    expect(p).toMatchObject({ onTimeRate: 0, avgDaysLate: 2.5, score: 30 });
  });

  it('quality issues lower the score: 4 on time, 1 with an issue -> 92.5', () => {
    const p = computePerformance(
      counts({ total: 4, delivered: 4, onTime: 4, qualityIssues: 1 }),
      12,
    );
    expect(p).toMatchObject({ qualityIssueRate: 0.25, score: 92.5 });
  });

  it('an overdue delivery counts as late: 3 on time + 1 overdue -> 75% on time, 82.5', () => {
    const p = computePerformance(counts({ total: 4, delivered: 3, onTime: 3, overdue: 1 }), 12);
    expect(p).toMatchObject({ onTimeRate: 0.75, score: 82.5, overdue: 1, pending: 0 });
  });

  it('pending = not delivered and not yet due', () => {
    const p = computePerformance(counts({ total: 6, delivered: 3, onTime: 3, overdue: 1 }), 12);
    expect(p.pending).toBe(2);
  });

  it('fewer than 3 completed deliveries -> no score, but rates still shown', () => {
    const p = computePerformance(counts({ total: 2, delivered: 2, onTime: 2 }), 12);
    expect(p).toMatchObject({ onTimeRate: 1, score: null, sufficientData: false });
  });

  it('no deliveries at all -> nulls, never a division by zero', () => {
    const p = computePerformance(counts({}), 6);
    expect(p).toEqual({
      periodMonths: 6,
      deliveries: 0,
      delivered: 0,
      pending: 0,
      overdue: 0,
      onTimeRate: null,
      avgDaysLate: null,
      qualityIssueRate: null,
      score: null,
      sufficientData: false,
    });
  });

  it('rounds only the results: 2 of 3 on time -> 0.667 and 76.7', () => {
    const p = computePerformance(
      counts({ total: 3, delivered: 3, onTime: 2, late: 1, totalDaysLate: 1 }),
      12,
    );
    // 100 * (0.7 * 2/3 + 0.3) = 76.666… -> 76.7 (rates are rounded for display only)
    expect(p).toMatchObject({ onTimeRate: 0.667, avgDaysLate: 1, score: 76.7 });
  });
});

// ---------------------------------------------------------------------------
// API: counts come from the delivery history in the database
// ---------------------------------------------------------------------------

const t = createTestDb('supperf');
let app: FastifyInstance;
let pmA: string;
let employeeA: string;
let pmB: string;
let supplierId: string;
let emptySupplierId: string;

/** Days are relative to today, so the test never goes stale. null = not delivered. */
async function addDelivery(
  orgId: string,
  supplier: string,
  promisedInDays: number,
  deliveredInDays: number | null,
  qualityIssue = false,
) {
  await t.owner.query(
    `INSERT INTO supplier_deliveries (org_id, supplier_id, promised_date, delivered_date, quality_issue)
     VALUES ($1, $2, current_date + $3::int, current_date + $4::int, $5)`,
    [orgId, supplier, promisedInDays, deliveredInDays, qualityIssue],
  );
}

const get = (url: string, token = pmA) =>
  app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });

beforeAll(async () => {
  await t.connect();
  app = await buildApp();
  const orgA = await t.createOrg('a');
  const orgB = await t.createOrg('b');
  const insert = async (name: string) =>
    (
      await t.owner.query<{ id: string }>(
        `INSERT INTO suppliers (org_id, name) VALUES ($1, $2) RETURNING id`,
        [orgA, name],
      )
    ).rows[0]!.id;
  supplierId = await insert('Tracked Supplier');
  emptySupplierId = await insert('New Supplier');

  await addDelivery(orgA, supplierId, -30, -31); // on time (a day early)
  await addDelivery(orgA, supplierId, -20, -20); // on time
  await addDelivery(orgA, supplierId, -10, -6, true); // 4 days late, quality issue
  await addDelivery(orgA, supplierId, -5, -3); // 2 days late
  await addDelivery(orgA, supplierId, -2, null); // overdue
  await addDelivery(orgA, supplierId, 5, null); // pending, not yet due
  await addDelivery(orgA, supplierId, -400, -390); // 10 days late, ~13 months ago

  const sign = async (orgId: string, local: string, role: 'procurement_manager' | 'employee') =>
    app.jwt.sign({ sub: await t.createUser({ orgId, localPart: local, role }), orgId, role });
  pmA = await sign(orgA, 'pm-a', 'procurement_manager');
  employeeA = await sign(orgA, 'emp-a', 'employee');
  pmB = await sign(orgB, 'pm-b', 'procurement_manager');
});

afterAll(async () => {
  await app.close();
  await t.cleanup();
  await t.end();
  await pool.end();
});

describe('GET /suppliers/:id/performance', () => {
  it('last 12 months by default (the delivery from ~13 months ago is excluded)', async () => {
    const res = await get(`/suppliers/${supplierId}/performance`);
    expect(res.statusCode).toBe(200);
    // due = 4 delivered + 1 overdue = 5; on time 2 -> 0.4; late 4+2 days -> avg 3;
    // 1 issue of 4 delivered -> 0.25; score = 100 * (0.7*0.4 + 0.3*0.75) = 50.5
    expect(res.json().performance).toEqual({
      periodMonths: 12,
      deliveries: 6,
      delivered: 4,
      pending: 1,
      overdue: 1,
      onTimeRate: 0.4,
      avgDaysLate: 3,
      qualityIssueRate: 0.25,
      score: 50.5,
      sufficientData: true,
    });
  });

  it('months=36 includes the older delivery', async () => {
    const p = (await get(`/suppliers/${supplierId}/performance?months=36`)).json().performance;
    // due 6, on time 2 -> 0.333; late 4+2+10 = 16 days over 3 -> 5.3; issues 1/5 -> 0.2
    // score = 100 * (0.7 * 1/3 + 0.3 * 0.8) = 47.3
    expect(p).toMatchObject({
      periodMonths: 36,
      deliveries: 7,
      delivered: 5,
      onTimeRate: 0.333,
      avgDaysLate: 5.3,
      qualityIssueRate: 0.2,
      score: 47.3,
    });
  });

  it('a supplier with no history has no score', async () => {
    const p = (await get(`/suppliers/${emptySupplierId}/performance`)).json().performance;
    expect(p).toMatchObject({
      deliveries: 0,
      onTimeRate: null,
      score: null,
      sufficientData: false,
    });
  });

  it('employees can read it (objective data, unlike the internal rating)', async () => {
    expect((await get(`/suppliers/${supplierId}/performance`, employeeA)).statusCode).toBe(200);
  });

  it("another organization gets 404 for org A's supplier", async () => {
    expect((await get(`/suppliers/${supplierId}/performance`, pmB)).statusCode).toBe(404);
  });

  it.each([['months=0'], ['months=37'], ['months=abc'], ['months=1.5']])(
    'rejects %s with 400',
    async (query) => {
      expect((await get(`/suppliers/${supplierId}/performance?${query}`)).statusCode).toBe(400);
    },
  );
});
