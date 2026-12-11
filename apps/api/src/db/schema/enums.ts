import { ROLES } from '@procurement/shared';
import { pgEnum } from 'drizzle-orm/pg-core';

/**
 * Postgres enum built from the shared ROLES list, so the database, the API and the
 * frontend can never disagree on role names. Adding a role = edit ROLES + new migration.
 */
export const userRoleEnum = pgEnum('user_role', ROLES);
