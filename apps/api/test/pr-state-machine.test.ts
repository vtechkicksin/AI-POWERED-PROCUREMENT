import { ROLES, type Role } from '@procurement/shared';
import { describe, expect, it } from 'vitest';
import { PURCHASE_REQUEST_STATUSES, type PurchaseRequestStatus } from '../src/db/schema/index.js';
import {
  decideTransition,
  PR_ACTIONS,
  type Actor,
  type PrAction,
} from '../src/modules/purchase-requests/state-machine.js';

/** Pure unit tests: no database. */

const REQUESTER = 'requester-id';
const OTHER = 'other-user-id';

const user = (role: Role, userId = OTHER): Actor => ({ kind: 'user', userId, role });
const system: Actor = { kind: 'system' };
const pr = (status: PurchaseRequestStatus, itemCount = 1) => ({
  status,
  requesterId: REQUESTER,
  itemCount,
});

/**
 * The approved lifecycle, written out independently of PR_TRANSITIONS so a typo there
 * is caught here: action -> [allowed from-statuses, to-status].
 */
const EXPECTED: Record<PrAction, [PurchaseRequestStatus[], PurchaseRequestStatus]> = {
  submit: [['draft'], 'submitted'],
  cancel: [['draft', 'submitted'], 'cancelled'],
  start_review: [['submitted'], 'in_review'],
  request_changes: [['in_review'], 'draft'],
  approve: [['in_review'], 'approved'],
  reject: [['in_review'], 'rejected'],
  mark_ordered: [['approved'], 'ordered'],
};

/** Someone who is allowed to perform each action. */
const ALLOWED_ACTOR: Record<PrAction, Actor> = {
  submit: user('employee', REQUESTER),
  cancel: user('employee', REQUESTER),
  start_review: user('procurement_manager'),
  request_changes: user('procurement_manager'),
  approve: user('approver'),
  reject: user('approver'),
  mark_ordered: user('procurement_manager'),
};

const statusError = (fn: () => unknown) => {
  try {
    fn();
    return 200;
  } catch (err) {
    return (err as { statusCode: number }).statusCode;
  }
};

describe('every action from every status (allowed actor, valid input)', () => {
  const cases = PR_ACTIONS.flatMap((action) =>
    PURCHASE_REQUEST_STATUSES.map((status) => [action, status] as const),
  );

  it.each(cases)('%s from %s', (action, status) => {
    const [allowedFrom, to] = EXPECTED[action];
    const decide = () => decideTransition(pr(status), action, ALLOWED_ACTOR[action], 'a reason');
    if (allowedFrom.includes(status)) {
      expect(decide()).toMatchObject({ from: status, to });
    } else {
      expect(statusError(decide)).toBe(409);
    }
  });

  it('final statuses have no way out (except approved -> ordered)', () => {
    for (const status of ['rejected', 'cancelled', 'ordered'] as const) {
      for (const action of PR_ACTIONS) {
        expect(
          statusError(() => decideTransition(pr(status), action, ALLOWED_ACTOR[action], 'x')),
        ).toBe(409);
      }
    }
  });
});

describe('who may do what (each role, from a valid status)', () => {
  /** Roles allowed for each permission-based action (independent of the permission map). */
  const ALLOWED_ROLES: Partial<Record<PrAction, Role[]>> = {
    start_review: ['procurement_manager'],
    request_changes: ['procurement_manager'],
    approve: ['approver'],
    reject: ['approver'],
    mark_ordered: ['procurement_manager'],
  };
  const cases = Object.entries(ALLOWED_ROLES).flatMap(([action, roles]) =>
    ROLES.map((role) => [action as PrAction, role, roles.includes(role)] as const),
  );

  it.each(cases)('%s by %s -> allowed: %s', (action, role, allowed) => {
    const from = EXPECTED[action][0][0]!;
    const code = statusError(() => decideTransition(pr(from), action, user(role), 'a reason'));
    expect(code).toBe(allowed ? 200 : 403);
  });

  it.each([['submit'], ['cancel']] as const)(
    'only the requester can %s, not even an org admin or manager',
    (action) => {
      for (const role of ['org_admin', 'procurement_manager', 'employee'] as const) {
        expect(statusError(() => decideTransition(pr('draft'), action, user(role)))).toBe(403);
      }
      expect(
        statusError(() => decideTransition(pr('draft'), action, user('employee', REQUESTER))),
      ).toBe(200);
    },
  );

  it('a missing right wins over a wrong status (403, not 409): reveals nothing', () => {
    expect(statusError(() => decideTransition(pr('draft'), 'approve', user('employee')))).toBe(403);
  });
});

describe('the system (no person) may only start reviews and mark orders', () => {
  it.each(PR_ACTIONS.map((a) => [a] as const))('%s', (action) => {
    const from = EXPECTED[action][0][0]!;
    const code = statusError(() => decideTransition(pr(from), action, system, 'a reason'));
    expect(code).toBe(['start_review', 'mark_ordered'].includes(action) ? 200 : 403);
  });
});

describe('separation of duties', () => {
  // E.g. an employee who filed a request and was later promoted to approver.
  const selfApprover = user('approver', REQUESTER);

  it.each([['approve'], ['reject']] as const)('nobody can %s their own request', (action) => {
    expect(() => decideTransition(pr('in_review'), action, selfApprover, 'x')).toThrow(
      `your own request`,
    );
    expect(statusError(() => decideTransition(pr('in_review'), action, selfApprover, 'x'))).toBe(
      403,
    );
  });
});

describe('required input', () => {
  it.each([
    ['request_changes', undefined],
    ['request_changes', '   '],
    ['reject', undefined],
    ['reject', ''],
  ] as const)('%s needs a comment (got %j) -> 400', (action, comment) => {
    const code = statusError(() =>
      decideTransition(pr('in_review'), action, ALLOWED_ACTOR[action], comment),
    );
    expect(code).toBe(400);
  });

  it('approve needs no comment', () => {
    expect(decideTransition(pr('in_review'), 'approve', user('approver')).to).toBe('approved');
  });

  it('a request with no items cannot be submitted -> 400', () => {
    expect(
      statusError(() => decideTransition(pr('draft', 0), 'submit', user('employee', REQUESTER))),
    ).toBe(400);
  });
});

describe('timestamps to set', () => {
  it.each([
    ['submit', 'draft', 'submittedAt'],
    ['approve', 'in_review', 'decidedAt'],
    ['reject', 'in_review', 'decidedAt'],
    ['cancel', 'draft', undefined],
  ] as const)('%s -> %s', (action, from, stamps) => {
    expect(decideTransition(pr(from), action, ALLOWED_ACTOR[action], 'x').stamps).toBe(stamps);
  });
});
