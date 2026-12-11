import type { Role } from './roles.js';

/**
 * Every action the platform protects. Routes declare the permission they need;
 * roles are mapped to permissions in ONE place (ROLE_PERMISSIONS below), shared by the
 * API (enforcement) and the frontend (hiding buttons a user can't use).
 *
 * Permissions answer "may this ROLE use this action at all?". Data-level rules such as
 * "an employee sees only their OWN purchase requests" live in the services.
 */
export const PERMISSIONS = [
  'org.manage', // create / disable organizations (platform)
  'org.settings.manage', // recommendation weights, policy thresholds
  'user.manage',
  'audit.read',
  'ai_usage.view', // AI requests, tokens, estimated cost
  'dashboard.view',
  'supplier.read',
  'supplier.manage',
  'pr.create', // create and edit one's OWN purchase requests
  'pr.read_all', // read every purchase request in the organization
  'pr.review', // move to review, send back for changes
  'pr.approve', // approve / reject a purchase request
  'document.upload', // quotations, contracts, supporting documents
  'kb.manage', // upload procurement policies / guidelines
  'kb.query', // ask the policy assistant
  'workflow.run', // start AI processing / supplier comparison
  'workflow.view',
  'recommendation.approve', // accept the AI's supplier recommendation
  'po.generate',
  'po.read',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

/**
 * Design rules baked into this table:
 * - super_admin runs the PLATFORM (organizations, users, audit, AI usage) and gets no
 *   access to tenants' procurement data (suppliers, requests, orders): least privilege.
 * - Separation of duties: whoever prepares a purchase (procurement_manager) cannot approve
 *   it (approver), and whoever starts the AI comparison cannot accept its recommendation.
 */
export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  super_admin: ['org.manage', 'user.manage', 'audit.read', 'ai_usage.view'],
  org_admin: [
    'org.settings.manage',
    'user.manage',
    'audit.read',
    'ai_usage.view',
    'dashboard.view',
    'supplier.read',
    'pr.read_all',
    'kb.manage',
    'kb.query',
    'workflow.view',
    'po.read',
  ],
  procurement_manager: [
    'dashboard.view',
    'supplier.read',
    'supplier.manage',
    'pr.create',
    'pr.read_all',
    'pr.review',
    'document.upload',
    'kb.manage',
    'kb.query',
    'workflow.run',
    'workflow.view',
    'po.generate',
    'po.read',
  ],
  employee: ['supplier.read', 'pr.create', 'document.upload', 'kb.query'],
  approver: [
    'dashboard.view',
    'supplier.read',
    'pr.read_all',
    'pr.approve',
    'kb.query',
    'workflow.view',
    'recommendation.approve',
    'po.read',
  ],
};

export function hasPermission(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}
