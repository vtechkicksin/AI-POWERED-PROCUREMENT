import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';

/**
 * Password hashing with Node's built-in scrypt: deliberately slow AND memory-hard,
 * so guessing passwords from a stolen hash is expensive (also on GPUs).
 *
 * Stored format:  scrypt$<N>$<r>$<p>$<salt base64>$<hash base64>
 * The cost parameters are stored with each hash, so they can be raised later without
 * breaking existing passwords.
 */
const N = 2 ** 15; // CPU/memory cost (~32 MB per hash)
const R = 8; // block size
const P = 1; // parallelism
const KEY_LENGTH = 64;
const SALT_BYTES = 16;
// Upper bound for N read from a stored hash, so a tampered hash can't make us burn GBs of RAM.
const MAX_N = 2 ** 20;

function deriveKey(password: string, salt: Buffer, n: number, r: number, p: number) {
  const options: ScryptOptions = { N: n, r, p, maxmem: 256 * n * r };
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password.normalize('NFKC'), salt, KEY_LENGTH, options, (err, key) =>
      err ? reject(err) : resolve(key),
    );
  });
}

export async function hashPassword(password: string): Promise<string> {
  // A fresh random salt per password: identical passwords get different hashes.
  const salt = randomBytes(SALT_BYTES);
  const key = await deriveKey(password, salt, N, R, P);
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

/** Returns false (never throws) for a wrong password OR a malformed stored hash. */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;

  const [n, r, p] = parts.slice(1, 4).map(Number) as [number, number, number];
  const valid = (x: number, max: number) => Number.isInteger(x) && x > 0 && x <= max;
  if (!valid(n, MAX_N) || !valid(r, 32) || !valid(p, 16)) return false;

  const salt = Buffer.from(parts[4]!, 'base64');
  const expected = Buffer.from(parts[5]!, 'base64');
  if (salt.length === 0 || expected.length !== KEY_LENGTH) return false;

  try {
    const actual = await deriveKey(password, salt, n, r, p);
    // Constant-time comparison: the time taken doesn't reveal how many bytes matched.
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

let dummyHash: Promise<string> | undefined;

/**
 * A real hash of a random password, created once. Login verifies against it when the
 * email doesn't exist, so "unknown email" takes as long as "wrong password" and response
 * time can't be used to discover which emails have accounts.
 */
export function getDummyHash(): Promise<string> {
  dummyHash ??= hashPassword(randomBytes(32).toString('hex'));
  return dummyHash;
}
