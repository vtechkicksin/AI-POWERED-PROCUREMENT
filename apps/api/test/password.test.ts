import { describe, expect, it } from 'vitest';
import { getDummyHash, hashPassword, verifyPassword } from '../src/auth/password.js';

describe('password hashing (scrypt)', () => {
  it('verifies the correct password', async () => {
    const hash = await hashPassword('correct horse battery staple');
    expect(await verifyPassword('correct horse battery staple', hash)).toBe(true);
  });

  it('rejects a wrong password', async () => {
    const hash = await hashPassword('correct horse battery staple');
    expect(await verifyPassword('Correct horse battery staple', hash)).toBe(false);
  });

  it('produces different hashes for the same password (random salt)', async () => {
    const [a, b] = [await hashPassword('same'), await hashPassword('same')];
    expect(a).not.toBe(b);
  });

  it('stores algorithm and cost parameters with the hash, never the password', async () => {
    const hash = await hashPassword('hunter2');
    expect(hash).toMatch(/^scrypt\$32768\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
    expect(hash).not.toContain('hunter2');
  });

  it.each([
    ['empty string', ''],
    ['wrong algorithm', 'bcrypt$12$abc'],
    ['missing parts', 'scrypt$32768$8$1$c2FsdA=='],
    ['non-numeric cost', 'scrypt$abc$8$1$c2FsdA==$aGFzaA=='],
    ['absurd cost (DoS attempt)', `scrypt$${2 ** 30}$8$1$c2FsdA==$aGFzaA==`],
    ['wrong hash length', 'scrypt$32768$8$1$c2FsdA==$aGFzaA=='],
  ])('returns false (no crash) for a malformed stored hash: %s', async (_label, stored) => {
    expect(await verifyPassword('anything', stored)).toBe(false);
  });

  it('dummy hash is a valid hash and is created only once', async () => {
    const [a, b] = [await getDummyHash(), await getDummyHash()];
    expect(a).toBe(b);
    expect(a.startsWith('scrypt$')).toBe(true);
  });
});
