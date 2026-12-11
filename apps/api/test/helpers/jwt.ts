import { createHmac } from 'node:crypto';

const b64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

/**
 * Builds a JWT by hand so tests can create tokens the app itself would never issue:
 * signed with the wrong secret, already expired, or with "alg": "none" (unsigned).
 */
export function makeJwt(
  payload: Record<string, unknown>,
  opts: { secret?: string; alg?: 'HS256' | 'none' } = {},
): string {
  const alg = opts.alg ?? 'HS256';
  const unsigned = `${b64url({ alg, typ: 'JWT' })}.${b64url(payload)}`;
  if (alg === 'none') return `${unsigned}.`;
  const signature = createHmac('sha256', opts.secret ?? '')
    .update(unsigned)
    .digest('base64url');
  return `${unsigned}.${signature}`;
}
