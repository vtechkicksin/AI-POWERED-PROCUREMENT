import {
  hasPermission,
  PERMISSIONS,
  ROLE_PERMISSIONS,
  ROLES,
  type Permission,
  type Role,
} from '@procurement/shared';
import { describe, expect, it } from 'vitest';

/**
 * The approved matrix, written out independently of ROLE_PERMISSIONS.
 * If someone edits the map, this test fails until the change is made here too —
 * permission changes must be deliberate.
 */
const S = 'super_admin',
  O = 'org_admin',
  M = 'procurement_manager',
  E = 'employee',
  A = 'approver';

const APPROVED: Record<Permission, Role[]> = {
  'org.manage': [S],
  'org.settings.manage': [O],
  'user.manage': [S, O],
  'audit.read': [S, O],
  'ai_usage.view': [S, O],
  'dashboard.view': [O, M, A],
  'supplier.read': [O, M, E, A],
  'supplier.manage': [M],
  'pr.create': [M, E],
  'pr.read_all': [O, M, A],
  'pr.review': [M],
  'pr.approve': [A],
  'document.upload': [M, E],
  'kb.manage': [O, M],
  'kb.query': [O, M, E, A],
  'workflow.run': [M],
  'workflow.view': [O, M, A],
  'recommendation.approve': [A],
  'po.generate': [M],
  'po.read': [O, M, A],
};

describe('permission matrix', () => {
  it.each(PERMISSIONS.flatMap((p) => ROLES.map((r) => [p, r] as const)))(
    '%s for %s matches the approved matrix',
    (permission, role) => {
      expect(hasPermission(role, permission)).toBe(APPROVED[permission].includes(role));
    },
  );

  it('every role only lists known permissions, without duplicates', () => {
    for (const role of ROLES) {
      const perms = ROLE_PERMISSIONS[role];
      expect(perms.every((p) => (PERMISSIONS as readonly string[]).includes(p))).toBe(true);
      expect(new Set(perms).size).toBe(perms.length);
    }
  });

  it('every permission is granted to at least one role (no dead permissions)', () => {
    for (const p of PERMISSIONS) {
      expect(ROLES.some((r) => hasPermission(r, p))).toBe(true);
    }
  });
});

describe('separation of duties', () => {
  it.each([
    ['pr.create', 'pr.approve'],
    ['workflow.run', 'recommendation.approve'],
    ['po.generate', 'pr.approve'],
  ] as const)('no role has both %s and %s', (a, b) => {
    for (const role of ROLES) {
      expect(hasPermission(role, a) && hasPermission(role, b)).toBe(false);
    }
  });

  it('super_admin has no access to tenant procurement data', () => {
    const tenantData: Permission[] = [
      'supplier.read',
      'pr.read_all',
      'po.read',
      'workflow.view',
      'kb.query',
      'dashboard.view',
    ];
    for (const p of tenantData) expect(hasPermission('super_admin', p)).toBe(false);
  });
});
