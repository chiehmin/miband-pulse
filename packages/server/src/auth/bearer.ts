import crypto from 'node:crypto';
import { DEFAULT_USER_ID, PulseDatabase, StoredUserRow, UserRole } from '../storage/db.js';
import { passwordRevision, verifyPasswordHash } from './password.js';

export interface AuthManagerOptions {
  password: string;
  staticAccessToken: string;
  signingKey: Buffer;
  sessionTtlSec?: number;
  db?: PulseDatabase;
}

export type AuthMethod = 'session' | 'static' | 'personal_token' | 'open';

export interface ResolvedAuth {
  userId: string;
  role: UserRole;
  authMethod: AuthMethod;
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
 * Stateless HMAC-SHA256 Bearer token authentication with multi-user accounts,
 * scrypt user passwords, per-user personal API tokens, and static/env fallback.
 */
export class BearerAuthManager {
  private readonly password: string;
  private readonly staticAccessToken: string;
  private readonly signingKey: Buffer;
  private readonly sessionTtlSec: number;
  private readonly db?: PulseDatabase;
  private readonly loginAttempts = new Map<string, { count: number; resetAt: number }>();

  constructor(options: AuthManagerOptions) {
    this.password = options.password;
    this.staticAccessToken = options.staticAccessToken;
    this.signingKey = options.signingKey;
    this.sessionTtlSec = options.sessionTtlSec ?? DEFAULT_SESSION_TTL_SEC;
    this.db = options.db;
  }

  isAuthRequired(): boolean {
    return (
      this.password.length > 0 ||
      this.staticAccessToken.length > 0 ||
      Boolean(this.db?.hasAnyUserPassword())
    );
  }

  hasPasswordAuth(): boolean {
    return this.password.length > 0 || Boolean(this.db?.hasAnyUserPassword());
  }

  hasEnvPassword(): boolean {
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
    return this.authenticateUser(undefined, candidate) !== null;
  }

  verifyCurrentPasswordForUser(user: StoredUserRow, candidate: string): boolean {
    if (user.passwordHash) {
      return verifyPasswordHash(candidate, user.passwordHash);
    }
    if (user.id === DEFAULT_USER_ID && this.password) {
      return safeEqual(candidate, this.password);
    }
    return true;
  }

  authenticateUser(username: string | undefined, password: string): StoredUserRow | null {
    const fallbackAdmin: StoredUserRow = {
      id: DEFAULT_USER_ID,
      username: 'admin',
      displayName: 'Admin',
      role: 'admin',
      createdAt: 0,
      hasPassword: Boolean(this.password),
      passwordHash: null,
    };

    const trimmedUser = username?.trim();
    if (trimmedUser) {
      const user =
        this.db?.getUserByUsername(trimmedUser) ??
        (trimmedUser.toLowerCase() === 'admin' && !this.db ? fallbackAdmin : null);
      if (!user) return null;
      if (user.passwordHash) {
        return verifyPasswordHash(password, user.passwordHash) ? user : null;
      }
      if (user.id === DEFAULT_USER_ID && this.password) {
        return safeEqual(password, this.password) ? user : null;
      }
      return null;
    }

    const def = this.db?.getUserById(DEFAULT_USER_ID) ?? fallbackAdmin;
    if (def.passwordHash) {
      return verifyPasswordHash(password, def.passwordHash) ? def : null;
    }
    if (this.password && safeEqual(password, this.password)) {
      return def;
    }
    return null;
  }

  issueSessionToken(
    user?: { id: string; role: UserRole; passwordHash?: string | null },
    nowSec = Math.floor(Date.now() / 1000),
  ): {
    token: string;
    expiresAt: number;
  } {
    const exp = nowSec + this.sessionTtlSec;
    const uid = user?.id ?? DEFAULT_USER_ID;
    const role: UserRole = user?.role ?? 'admin';
    const pr = passwordRevision(user?.passwordHash ?? null);
    const payload = Buffer.from(
      JSON.stringify({
        v: 2,
        uid,
        role,
        pr,
        iat: nowSec,
        exp,
        nonce: crypto.randomBytes(8).toString('hex'),
      }),
      'utf8',
    ).toString('base64url');
    const sig = crypto
      .createHmac('sha256', this.signingKey)
      .update(payload)
      .digest('base64url');
    return { token: `mp_${payload}.${sig}`, expiresAt: exp };
  }

  resolveToken(
    token: string | undefined | null,
    nowSec = Math.floor(Date.now() / 1000),
  ): ResolvedAuth | null {
    const trimmed = token?.trim() ?? '';

    if (trimmed) {
      // 1. Static env access token (maps to default admin)
      if (this.staticAccessToken && safeEqual(trimmed, this.staticAccessToken)) {
        return { userId: DEFAULT_USER_ID, role: 'admin', authMethod: 'static' };
      }

      // 2. Signed session token (v1 or v2)
      if (trimmed.startsWith('mp_')) {
        const body = trimmed.slice(3);
        const dot = body.indexOf('.');
        if (dot <= 0) return null;

        const payload = body.slice(0, dot);
        const sig = body.slice(dot + 1);
        const expectedSig = crypto
          .createHmac('sha256', this.signingKey)
          .update(payload)
          .digest('base64url');

        if (!safeEqual(sig, expectedSig)) return null;

        try {
          const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
            v?: number;
            uid?: string;
            role?: string;
            pr?: string;
            exp?: number;
          };
          if (typeof parsed.exp !== 'number' || parsed.exp <= nowSec) return null;

          const targetUid =
            parsed.v === 2 && typeof parsed.uid === 'string' ? parsed.uid : DEFAULT_USER_ID;
          if (this.db) {
            const user = this.db.getUserById(targetUid);
            if (!user) return null;
            if (parsed.v === 2 && parsed.pr !== passwordRevision(user.passwordHash)) {
              return null;
            }
            return { userId: user.id, role: user.role, authMethod: 'session' };
          }
          return {
            userId: targetUid,
            role: parsed.role === 'member' ? 'member' : 'admin',
            authMethod: 'session',
          };
        } catch {
          return null;
        }
      }

      // 3. Per-user personal API token (e.g., iOS Shortcuts HRV export)
      if (this.db) {
        const personalUid = this.db.findUserIdByPersonalApiToken(trimmed);
        if (personalUid) {
          const user = this.db.getUserById(personalUid);
          if (user) {
            return { userId: user.id, role: user.role, authMethod: 'personal_token' };
          }
        }
      }
    }

    if (!this.isAuthRequired() && (!trimmed || !trimmed.startsWith('mp_'))) {
      return { userId: DEFAULT_USER_ID, role: 'admin', authMethod: 'open' };
    }

    return null;
  }

  verifyBearerToken(token: string | undefined | null, nowSec = Math.floor(Date.now() / 1000)): boolean {
    return this.resolveToken(token, nowSec) !== null;
  }
}

export function extractBearerFromHeader(authHeader?: string | null): string | null {
  if (!authHeader) return null;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}
