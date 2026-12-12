import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db/pool.js';
import { withTenant, type TenantContext } from '../src/db/tenant.js';
import type { Actor, PrAction } from '../src/modules/purchase-requests/state-machine.js';
import { applyTransition } from '../src/modules/purchase-requests/transitions.service.js';
import { createTestDb } from './helpers/db.js';

/** applyTransition against the database: status, event rows, audit, and races. */
const t = createTestDb('prtrans');
let orgA: string;
let orgB: string;
let employee: Actor & { kind: 'user' };
let manager: Actor & { kind: 'user' };
let approver1: Actor & { kind: 'user' };
let approver2: Actor & { kind: 'user' };
let n = 0;

const ctx = (orgId: string): TenantContext => ({ orgId, isSuperAdmin: false });

/** A request in org A, owned by `employee`, starting at `status`, with `items` lines. */
async function createPr(status = 'draft', items = 1, orgId = orgA, requester?: string) {
  const { rows } = await t.owner.query<{ id: string }>(
    `INSERT INTO purchase_requests (org_id, number, requester_id, title, status)
     VALUES ($1, $2, $3, 'Test request', $4) RETURNING id`,
    [orgId, `PR-2026-${String(++n).padStart(4, '0')}`, requester ?? employee.userId, status],
  );
  const id = rows[0]!.id;
  for (let line = 1; line <= items; line++) {
    await t.owner.query(
      `INSERT INTO purchase_request_items (org_id, purchase_request_id, line_no, description, quantity, estimated_unit_price)
       VALUES ($1, $2, $3, 'Item', 1, 10)`,
      [orgId, id, line],
    );
  }
  return id;
}

const apply = (prId: string, action: PrAction, actor: Actor, comment?: string, orgId = orgA) =>
  withTenant(ctx(orgId), (tx) => applyTransition(tx, prId, action, actor, comment));

const statusOf = async (prId: string) =>
  (
    await t.owner.query(
      'SELECT status, submitted_at, decided_at FROM purchase_requests WHERE id = $1',
      [prId],
    )
  ).rows[0];

const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 200,
    (err: { statusCode?: number }) => err.statusCode ?? 500,
  );

beforeAll(async () => {
  await t.connect();
  orgA = await t.createOrg('a');
  orgB = await t.createOrg('b');
  const mk = async (localPart: string, role: 'employee' | 'procurement_manager' | 'approver') => ({
    kind: 'user' as const,
    role,
    userId: await t.createUser({ orgId: orgA, localPart, role }),
  });
  employee = await mk('emp', 'employee');
  manager = await mk('pm', 'procurement_manager');
  approver1 = await mk('appr1', 'approver');
  approver2 = await mk('appr2', 'approver');
});

afterAll(async () => {
  await t.cleanup();
  await t.end();
  await pool.end();
});

describe('a full lifecycle, including a round of "request changes"', () => {
  it('draft -> submitted -> in_review -> draft -> submitted -> in_review -> approved -> ordered', async () => {
    const id = await createPr();
    const steps: [PrAction, Actor, string?][] = [
      ['submit', employee],
      ['start_review', manager],
      ['request_changes', manager, 'Please add a cheaper option'],
      ['submit', employee],
      ['start_review', { kind: 'system' }],
      ['approve', approver1],
      ['mark_ordered', manager],
    ];
    const statuses = [];
    for (const [action, actor, comment] of steps) {
      statuses.push((await apply(id, action, actor, comment)).status);
    }
    expect(statuses).toEqual([
      'submitted',
      'in_review',
      'draft',
      'submitted',
      'in_review',
      'approved',
      'ordered',
    ]);

    const row = await statusOf(id);
    expect(row.submitted_at).not.toBeNull();
    expect(row.decided_at).not.toBeNull();

    // One event per change, in order, with who did it and the comment.
    const { rows: events } = await t.owner.query(
      `SELECT from_status, to_status, actor_user_id, comment FROM purchase_request_events
       WHERE purchase_request_id = $1 ORDER BY created_at, id`,
      [id],
    );
    expect(events.map((e) => `${e.from_status}->${e.to_status}`)).toEqual([
      'draft->submitted',
      'submitted->in_review',
      'in_review->draft',
      'draft->submitted',
      'submitted->in_review',
      'in_review->approved',
      'approved->ordered',
    ]);
    expect(events[2]).toMatchObject({
      actor_user_id: manager.userId,
      comment: 'Please add a cheaper option',
    });
    expect(events[4]!.actor_user_id).toBeNull(); // done by the system

    // Audit: action names, no comment text.
    const { rows: audit } = await t.owner.query(
      `SELECT action, metadata FROM audit_log WHERE entity_id = $1 ORDER BY created_at, id`,
      [id],
    );
    expect(audit.map((a) => a.action)).toEqual([
      'purchase_request.submit',
      'purchase_request.start_review',
      'purchase_request.request_changes',
      'purchase_request.submit',
      'purchase_request.start_review',
      'purchase_request.approve',
      'purchase_request.mark_ordered',
    ]);
    expect(audit[5]!.metadata).toEqual({ from: 'in_review', to: 'approved', byActor: 'user' });
    expect(JSON.stringify(audit)).not.toContain('cheaper option');
  });

  it('reject stores the reason and stamps decidedAt', async () => {
    const id = await createPr('in_review');
    await apply(id, 'reject', approver1, '  Over budget  ');
    expect((await statusOf(id)).status).toBe('rejected');
    const { rows } = await t.owner.query(
      'SELECT comment FROM purchase_request_events WHERE purchase_request_id = $1',
      [id],
    );
    expect(rows[0]!.comment).toBe('Over budget'); // trimmed
  });
});

describe('refusals change nothing', () => {
  it.each([
    ['submitting without items', 'draft', 0, 'submit', () => employee, 400],
    ['an employee approving', 'in_review', 1, 'approve', () => employee, 403],
    ['approving a draft', 'draft', 1, 'approve', () => approver1, 409],
    ['rejecting without a reason', 'in_review', 1, 'reject', () => approver1, 400],
  ] as const)(
    '%s -> %s, status unchanged, no event',
    async (_c, status, items, action, actor, code) => {
      const id = await createPr(status, items);
      expect(await codeOf(apply(id, action, actor()))).toBe(code);
      expect((await statusOf(id)).status).toBe(status);
      const { rows } = await t.owner.query(
        'SELECT count(*)::int AS n FROM purchase_request_events WHERE purchase_request_id = $1',
        [id],
      );
      expect(rows[0]!.n).toBe(0);
    },
  );

  it('an approver cannot approve a request they filed earlier as an employee', async () => {
    const id = await createPr('in_review', 1, orgA, approver1.userId);
    expect(await codeOf(apply(id, 'approve', approver1))).toBe(403);
    expect(await codeOf(apply(id, 'approve', approver2))).toBe(200);
  });

  it("another organization's request is simply not found (RLS) -> 404", async () => {
    const bUser = await t.createUser({ orgId: orgB, localPart: 'emp-b', role: 'employee' });
    const id = await createPr('in_review', 1, orgB, bUser);
    expect(await codeOf(apply(id, 'approve', approver1))).toBe(404);
    expect((await statusOf(id)).status).toBe('in_review');
  });
});

describe('races: two people acting at the same moment', () => {
  it('two approvers approve at once: one wins, the other gets 409; one event', async () => {
    for (let round = 0; round < 5; round++) {
      const id = await createPr('in_review');
      const codes = await Promise.all([
        codeOf(apply(id, 'approve', approver1)),
        codeOf(apply(id, 'approve', approver2)),
      ]);
      expect([...codes].sort()).toEqual([200, 409]);
      const { rows } = await t.owner.query(
        `SELECT count(*)::int AS n FROM purchase_request_events WHERE purchase_request_id = $1`,
        [id],
      );
      expect(rows[0]!.n).toBe(1);
    }
  });

  it('approve and reject at once: exactly one decision sticks', async () => {
    for (let round = 0; round < 5; round++) {
      const id = await createPr('in_review');
      const codes = await Promise.all([
        codeOf(apply(id, 'approve', approver1)),
        codeOf(apply(id, 'reject', approver2, 'No')),
      ]);
      expect([...codes].sort()).toEqual([200, 409]);
      const { status } = await statusOf(id);
      expect(status).toBe(codes[0] === 200 ? 'approved' : 'rejected');
    }
  });
});
