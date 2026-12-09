import type { Role } from "./enums.js";

/**
 * Permission matrix. The API enforces these on every route (see core/rbac.ts);
 * the web app only uses them to hide buttons — it is never the security boundary.
 */
export const PERMISSIONS = {
  "org:manage": ["SUPER_ADMIN"],
  "user:manage": ["SUPER_ADMIN", "ORG_ADMIN"],
  "settings:manage": ["SUPER_ADMIN", "ORG_ADMIN"],

  "supplier:read": ["SUPER_ADMIN", "ORG_ADMIN", "PROCUREMENT_MANAGER", "APPROVER", "EMPLOYEE"],
  "supplier:write": ["ORG_ADMIN", "PROCUREMENT_MANAGER"],

  "pr:create": ["ORG_ADMIN", "PROCUREMENT_MANAGER", "EMPLOYEE"],
  "pr:read:own": ["ORG_ADMIN", "PROCUREMENT_MANAGER", "APPROVER", "EMPLOYEE"],
  "pr:read:all": ["SUPER_ADMIN", "ORG_ADMIN", "PROCUREMENT_MANAGER", "APPROVER"],
  "pr:review": ["ORG_ADMIN", "PROCUREMENT_MANAGER"],
  "pr:approve": ["ORG_ADMIN", "APPROVER"],

  "document:upload": ["ORG_ADMIN", "PROCUREMENT_MANAGER"],
  "document:read": ["SUPER_ADMIN", "ORG_ADMIN", "PROCUREMENT_MANAGER", "APPROVER"],
  "knowledge:manage": ["ORG_ADMIN", "PROCUREMENT_MANAGER"],
  "knowledge:query": ["ORG_ADMIN", "PROCUREMENT_MANAGER", "APPROVER", "EMPLOYEE"],

  "quotation:correct": ["ORG_ADMIN", "PROCUREMENT_MANAGER"],
  "workflow:run": ["ORG_ADMIN", "PROCUREMENT_MANAGER"],
  "workflow:read": ["SUPER_ADMIN", "ORG_ADMIN", "PROCUREMENT_MANAGER", "APPROVER"],

  "recommendation:approve": ["ORG_ADMIN", "APPROVER"],
  "po:create": ["ORG_ADMIN", "PROCUREMENT_MANAGER"],
  "po:approve": ["ORG_ADMIN", "APPROVER"],
  "po:read": ["SUPER_ADMIN", "ORG_ADMIN", "PROCUREMENT_MANAGER", "APPROVER"],

  "copilot:use": ["ORG_ADMIN", "PROCUREMENT_MANAGER", "APPROVER", "EMPLOYEE"],
  "observability:read": ["SUPER_ADMIN", "ORG_ADMIN", "PROCUREMENT_MANAGER"],
  "dashboard:read": ["SUPER_ADMIN", "ORG_ADMIN", "PROCUREMENT_MANAGER", "APPROVER", "EMPLOYEE"],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export function hasPermission(role: Role, permission: Permission): boolean {
  return (PERMISSIONS[permission] as readonly Role[]).includes(role);
}
