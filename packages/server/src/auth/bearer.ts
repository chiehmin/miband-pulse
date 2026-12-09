import crypto from 'node:crypto';

export interface AuthManagerOptions {
  password: string;
  staticAccessToken: string;
  signingKey: Buffer;
  sessionTtlSec?: number;
}

const DEFAULT_SESSION_TTL_SEC = 30 * 24 * 3600; // 30 days

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    // Compare against dummy buffer to avoid timing leak on length
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Stateless HMAC-SHA256 Bearer token authentication + static access token support.
 * Designed for decoupled PWAs on iOS Safari where cross-site cookies are blocked by ITP.
 */
export class BearerAuthManager {
  private readonly password: string;
  private readonly staticAccessToken: string;
  private readonly signingKey: Buffer;
  private readonly sessionTtlSec: number;
  private readonly loginAttempts = new Map<string, { count: number; resetAt: number }>();

  constructor(options: AuthManagerOptions) {
    this.password = options.password;
    this.staticAccessToken = options.staticAccessToken;
    this.signingKey = options.signingKey;
    this.sessionTtlSec = options.sessionTtlSec ?? DEFAULT_SESSION_TTL_SEC;
  }

  isAuthRequired(): boolean {
    return this.password.length > 0 || this.staticAccessToken.length > 0;
  }

  hasPasswordAuth(): boolean {
    return this.password.length > 0;
  }

  checkRateLimit(clientKey: string): { allowed: boolean; retryAfterSec: number } {
    const now = Date.now();
    const entry = this.loginAttempts.get(clientKey);
    if (!entry || entry.resetAt <= now) {
      return { allowed: true, retryAfterSec: 0 };
    }
    if (entry.count >= 10) {
      return { allowed: false, retryAfterSec: Math.ceil((entry.resetAt - now) / 1000) };
    }
    return { allowed: true, retryAfterSec: 0 };
  }

  recordFailedAttempt(clientKey: string): void {
    const now = Date.now();
    const entry = this.loginAttempts.get(clientKey);
    if (!entry || entry.resetAt <= now) {
      this.loginAttempts.set(clientKey, { count: 1, resetAt: now + 15 * 60 * 1000 });
    } else {
      entry.count += 1;
    }
  }

  clearAttempts(clientKey: string): void {
    this.loginAttempts.delete(clientKey);
  }

  verifyPassword(candidate: string): boolean {
    if (!this.password) return false;
    return safeEqual(candidate, this.password);
  }

  issueSessionToken(nowSec = Math.floor(Date.now() / 1000)): {
    token: string;
    expiresAt: number;
  } {
    const exp = nowSec + this.sessionTtlSec;
    const payload = Buffer.from(
      JSON.stringify({ v: 1, iat: nowSec, exp, nonce: crypto.randomBytes(8).toString('hex') }),
      'utf8',
    ).toString('base64url');
    const sig = crypto
      .createHmac('sha256', this.signingKey)
      .update(payload)
      .digest('base64url');
    return { token: `mp_${payload}.${sig}`, expiresAt: exp };
  }

  verifyBearerToken(token: string | undefined | null, nowSec = Math.floor(Date.now() / 1000)): boolean {
    if (!this.isAuthRequired()) return true;
    if (!token) return false;

    const trimmed = token.trim();
    if (!trimmed) return false;

    // 1. Check static API_ACCESS_TOKEN
    if (this.staticAccessToken && safeEqual(trimmed, this.staticAccessToken)) {
      return true;
    }

    // 2. Check signed session token
    if (!trimmed.startsWith('mp_')) return false;
    const body = trimmed.slice(3);
    const dot = body.indexOf('.');
    if (dot <= 0) return false;

    const payload = body.slice(0, dot);
    const sig = body.slice(dot + 1);
    const expectedSig = crypto
      .createHmac('sha256', this.signingKey)
      .update(payload)
      .digest('base64url');

    if (!safeEqual(sig, expectedSig)) return false;

    try {
      const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
        exp?: number;
      };
      return typeof parsed.exp === 'number' && parsed.exp > nowSec;
    } catch {
      return false;
    }
  }
}

export function extractBearerFromHeader(authHeader?: string | null): string | null {
  if (!authHeader) return null;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}
