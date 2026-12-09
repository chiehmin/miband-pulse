import crypto from 'node:crypto';

const SCRYPT_KEY_LEN = 64;
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 };

/**
 * Hashes a plaintext password using scrypt with a random 16-byte salt.
 */
export function hashPassword(plain: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(plain, salt, SCRYPT_KEY_LEN, SCRYPT_PARAMS);
  return `scrypt$${salt}$${derived.toString('hex')}`;
}

/**
 * Verifies a plaintext password against a stored `scrypt$salt$hash` string in constant time.
 */
export function verifyPasswordHash(plain: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  try {
    const expected = Buffer.from(expectedHex, 'hex');
    const actual = crypto.scryptSync(plain, salt, expected.length, SCRYPT_PARAMS);
    if (actual.length !== expected.length) return false;
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/**
 * Computes a short revision fingerprint of a user's password hash so changing a password
 * immediately invalidates previously issued session Bearer tokens.
 */
export function passwordRevision(passwordHash: string | null): string {
  return crypto
    .createHash('sha256')
    .update(passwordHash ?? '')
    .digest('hex')
    .slice(0, 12);
}
