import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db/pool.js';
import { createTestDb } from './helpers/db.js';

/**
 * GET /suppliers search, filters, sorting and paging, against a small fixed dataset.
 * Sorted by name, org A's suppliers are: Alpha, Beta, Delta_Tools, Epsilon, Gamma.
 */
const t = createTestDb('supsearch');
let app: FastifyInstance;
let pmA: string;
let employeeA: string;
let pmB: string;

type SupplierRow = readonly [
  name: string,
  legalName: string | null,
  email: string | null,
  city: string,
  country: string,
  categories: readonly string[],
  rating: number | null,
  status: 'active' | 'inactive' | 'blocked',
  createdAt: string,
];

const SUPPLIERS_A: readonly SupplierRow[] = [
  // name, legal name, email, city, country, categories, rating, status, created
  [
    'Alpha Metals',
    null,
    'alpha@example.test',
    'Berlin',
    'Germany',
    ['steel'],
    5,
    'active',
    '2026-01-01',
  ],
  ['Beta Plastics', null, null, 'Munich', 'Germany', ['plastics'], 3, 'active', '2026-01-02'],
  [
    'Gamma Steel Works',
    'Gamma 50% Holdings',
    null,
    'Pune',
    'India',
    ['steel', 'fasteners'],
    null,
    'inactive',
    '2026-01-03',
  ],
  ['Delta_Tools', null, null, 'Chennai', 'India', ['tools'], 4, 'blocked', '2026-01-04'],
  [
    'Epsilon Supplies',
    null,
    'contact@epsilon-steel.test',
    'Austin',
    'USA',
    [],
    2,
    'active',
    '2026-01-05',
  ],
];

async function insertSupplier(orgId: string, s: SupplierRow) {
  const [name, legalName, email, city, country, categories, rating, status, created] = s;
  await t.owner.query(
    `INSERT INTO suppliers (org_id, name, legal_name, email, city, country, categories,
                            internal_rating, status, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [orgId, name, legalName, email, city, country, categories, rating, status, created],
  );
}

const list = async (query: string, token = pmA) => {
  const res = await app.inject({
    method: 'GET',
    url: `/suppliers?${query}`,
    headers: { authorization: `Bearer ${token}` },
  });
  return res;
};
const names = async (query: string, token = pmA) =>
  (await list(query, token)).json().items.map((s: { name: string }) => s.name) as string[];

beforeAll(async () => {
  await t.connect();
  app = await buildApp();
  const orgA = await t.createOrg('a');
  const orgB = await t.createOrg('b');
  for (const s of SUPPLIERS_A) await insertSupplier(orgA, s);
  await insertSupplier(orgB, [
    'Alpha Metals B',
    null,
    null,
    'Berlin',
    'Germany',
    ['steel'],
    5,
    'active',
    '2026-01-01',
  ]);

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

describe('no filters', () => {
  it('lists every status, sorted by name, with the total', async () => {
    const res = await list('');
    expect(res.statusCode).toBe(200);
    expect(res.json().total).toBe(5);
    expect(await names('')).toEqual([
      'Alpha Metals',
      'Beta Plastics',
      'Delta_Tools',
      'Epsilon Supplies',
      'Gamma Steel Works',
    ]);
  });
});

describe('search', () => {
  it.each([
    ['steel', ['Epsilon Supplies', 'Gamma Steel Works']], // email, name
    ['BERLIN', ['Alpha Metals']], // city, any case
    ['holdings', ['Gamma Steel Works']], // legal name
    ['50%', ['Gamma Steel Works']],
    ['%', ['Gamma Steel Works']], // "%" is a literal character, not "match everything"
    ['_', ['Delta_Tools']], // "_" is literal, not "any one character"
    ['nothing-matches', []],
  ])('"%s"', async (search, expected) => {
    expect(await names(`search=${encodeURIComponent(search)}`)).toEqual(expected);
  });
});

describe('filters', () => {
  it.each([
    ['status=inactive', ['Gamma Steel Works']],
    ['status=blocked', ['Delta_Tools']],
    ['category=steel', ['Alpha Metals', 'Gamma Steel Works']],
    ['category=STEEL', ['Alpha Metals', 'Gamma Steel Works']],
    ['country=GERMANY', ['Alpha Metals', 'Beta Plastics']],
    ['minRating=4', ['Alpha Metals', 'Delta_Tools']], // unrated (NULL) never matches
    ['category=steel&status=active', ['Alpha Metals']],
    ['country=india&search=tools', ['Delta_Tools']],
  ])('%s', async (query, expected) => {
    expect(await names(query)).toEqual(expected);
  });

  it.each([['status=deleted'], ['minRating=9'], ['sort=price'], ['pageSize=500']])(
    'rejects %s with 400',
    async (query) => {
      expect((await list(query)).statusCode).toBe(400);
    },
  );
});

describe('paging', () => {
  it('pages through results; total stays the full count', async () => {
    const page2 = (await list('pageSize=2&page=2')).json();
    expect(page2.items.map((s: { name: string }) => s.name)).toEqual([
      'Delta_Tools',
      'Epsilon Supplies',
    ]);
    expect(page2.total).toBe(5);
    expect(await names('pageSize=2&page=3')).toEqual(['Gamma Steel Works']);
  });

  it('total uses the same filters as the items', async () => {
    const res = (await list('country=india&pageSize=1&page=2')).json();
    expect(res.total).toBe(2);
    expect(res.items.map((s: { name: string }) => s.name)).toEqual(['Gamma Steel Works']);
  });

  it('walking one row per page visits every supplier exactly once', async () => {
    const seen: string[] = [];
    for (let page = 1; page <= 5; page++)
      seen.push(...(await names(`sort=-rating&pageSize=1&page=${page}`)));
    expect(new Set(seen).size).toBe(5);
  });
});

describe('sorting', () => {
  it.each([
    [
      '-name',
      ['Gamma Steel Works', 'Epsilon Supplies', 'Delta_Tools', 'Beta Plastics', 'Alpha Metals'],
    ],
    [
      'createdAt',
      ['Alpha Metals', 'Beta Plastics', 'Gamma Steel Works', 'Delta_Tools', 'Epsilon Supplies'],
    ],
    [
      '-createdAt',
      ['Epsilon Supplies', 'Delta_Tools', 'Gamma Steel Works', 'Beta Plastics', 'Alpha Metals'],
    ],
    // Unrated (Gamma) goes last in both directions.
    [
      'rating',
      ['Epsilon Supplies', 'Beta Plastics', 'Delta_Tools', 'Alpha Metals', 'Gamma Steel Works'],
    ],
    [
      '-rating',
      ['Alpha Metals', 'Delta_Tools', 'Beta Plastics', 'Epsilon Supplies', 'Gamma Steel Works'],
    ],
  ])('sort=%s', async (sort, expected) => {
    expect(await names(`sort=${sort}`)).toEqual(expected);
  });
});

describe('hidden fields stay hidden for read-only roles', () => {
  it.each([['minRating=4'], ['sort=rating'], ['sort=-rating']])(
    'an employee using %s gets 400 (it would reveal ratings)',
    async (query) => {
      const res = await list(query, employeeA);
      expect(res.statusCode).toBe(400);
      expect(res.json().error.details[0].message).toBe('not available for your role');
    },
  );

  it('an employee can still search and filter, without seeing ratings', async () => {
    const res = (await list('category=steel', employeeA)).json();
    expect(res.items.map((s: { name: string }) => s.name)).toEqual([
      'Alpha Metals',
      'Gamma Steel Works',
    ]);
    for (const s of res.items) expect(s).not.toHaveProperty('internalRating');
  });
});

describe('tenant isolation', () => {
  it('the same search returns only each organization’s own suppliers', async () => {
    expect(await names('search=alpha', pmA)).toEqual(['Alpha Metals']);
    expect(await names('search=alpha', pmB)).toEqual(['Alpha Metals B']);
    expect((await list('', pmB)).json().total).toBe(1);
  });
});
