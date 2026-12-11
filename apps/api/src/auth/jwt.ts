import type { Role } from '@procurement/shared';

/**
 * What our login token (JWT) carries. Kept minimal: no email, name or other personal data —
 * a JWT is only signed, not encrypted, so anyone holding it can read these fields.
 */
export interface JwtPayload {
  sub: string; // user id
  orgId: string | null; // null only for super_admin
  role: Role;
}

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: JwtPayload;
    user: JwtPayload & { iat: number; exp: number };
  }
}
