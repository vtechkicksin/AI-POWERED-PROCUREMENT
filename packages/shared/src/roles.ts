import { z } from 'zod';

/**
 * The five platform roles. Stored as these exact strings in the database and in JWTs.
 *
 * - super_admin:          platform operator; manages organizations (not tied to one org's data)
 * - org_admin:            manages users and settings inside one organization
 * - procurement_manager:  manages suppliers, quotations, comparisons, purchase orders
 * - employee:             creates and submits purchase requests
 * - approver:             approves/rejects purchase requests and AI recommendations
 */
export const ROLES = [
  'super_admin',
  'org_admin',
  'procurement_manager',
  'employee',
  'approver',
] as const;

export type Role = (typeof ROLES)[number];

/** Validates an unknown value is one of the five roles. */
export const roleSchema = z.enum(ROLES);

/** Human-readable names for the UI. */
export const ROLE_LABELS: Record<Role, string> = {
  super_admin: 'Super Admin',
  org_admin: 'Organization Admin',
  procurement_manager: 'Procurement Manager',
  employee: 'Employee',
  approver: 'Approver',
};
