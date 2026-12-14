import crypto from 'node:crypto';
import { DEFAULT_USER_ID, PulseDatabase, StoredUserRow, UserRole } from '../storage/db.js';
import {
  dummyPasswordVerifyAsync,
  MAX_PASSWORD_LENGTH,
  verifyPasswordHashAsync,
} from './password.js';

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
  expiresAt?: number;
}

const DEFAULT_SESSION_TTL_SEC = 30 * 24 * 3600; // 30 days
const MAX_RATE_LIMIT_ENTRIES = 10_000;
const PROCESS_HMAC_KEY = crypto.randomBytes(32);

function safeEqual(a: string, b: string): boolean {
  // HMAC both inputs with a per-process random key so timing never leaks secret length.
  const digestA = crypto.createHmac('sha256', PROCESS_HMAC_KEY).update(a, 'utf8').digest();
  const digestB = crypto.createHmac('sha256', PROCESS_HMAC_KEY).update(b, 'utf8').digest();
  return crypto.timingSafeEqual(digestA, digestB);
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
  private readonly loginAttempts = new Map<
    string,
    { count: number; inFlight: number; resetAt: number }
  >();
  private readonly bearerAttempts = new Map<
    string,
    { count: number; inFlight: number; resetAt: number }
  >();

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

  hasStaticAccessToken(): boolean {
    return this.staticAccessToken.length > 0;
  }

  private userHasEffectivePassword(user: StoredUserRow): boolean {
    return Boolean(user.passwordHash) || (user.id === DEFAULT_USER_ID && this.password.length > 0);
  }

  private userCanUsePersonalToken(user: StoredUserRow): boolean {
    return (
      this.userHasEffectivePassword(user) ||
      (user.id === DEFAULT_USER_ID && this.staticAccessToken.length > 0)
    );
  }

  private pruneRateLimitMap(
    map: Map<string, { count: number; inFlight: number; resetAt: number }>,
    now: number,
  ): void {
    for (const [k, entry] of map.entries()) {
      if (entry.resetAt <= now && entry.inFlight === 0) {
        map.delete(k);
      }
    }
    if (map.size < MAX_RATE_LIMIT_ENTRIES) return;
    for (const [k, entry] of map.entries()) {
      if (map.size < MAX_RATE_LIMIT_ENTRIES) break;
      if (entry.inFlight === 0) {
        map.delete(k);
      }
    }
  }

  private checkBucket(
    map: Map<string, { count: number; inFlight: number; resetAt: number }>,
    clientKey: string,
    maxAttempts: number,
  ): { allowed: boolean; retryAfterSec: number } {
    const now = Date.now();
    const entry = map.get(clientKey);
    if (!entry) {
      return { allowed: true, retryAfterSec: 0 };
    }
    if (entry.resetAt <= now) {
      if (entry.inFlight === 0) {
        map.delete(clientKey);
        return { allowed: true, retryAfterSec: 0 };
      }
      entry.count = 0;
      entry.resetAt = now + 15 * 60 * 1000;
    }
    if (entry.count + entry.inFlight >= maxAttempts) {
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
      };
    }
    return { allowed: true, retryAfterSec: 0 };
  }

  private recordBucketFailure(
    map: Map<string, { count: number; inFlight: number; resetAt: number }>,
    clientKey: string,
  ): void {
    const now = Date.now();
    const entry = map.get(clientKey);
    if (!entry || entry.resetAt <= now) {
      if (entry && entry.inFlight > 0) {
        entry.count = 1;
        entry.resetAt = now + 15 * 60 * 1000;
        return;
      }
      if (map.size >= MAX_RATE_LIMIT_ENTRIES) {
        this.pruneRateLimitMap(map, now);
      }
      map.set(clientKey, { count: 1, inFlight: 0, resetAt: now + 15 * 60 * 1000 });
    } else {
      entry.count += 1;
    }
  }

  checkRateLimit(clientKey: string): { allowed: boolean; retryAfterSec: number } {
    return this.checkBucket(this.loginAttempts, clientKey, 10);
  }

  /**
   * Atomically checks and reserves one in-flight slot against the 10-attempt login/auth
   * rate-limit bucket BEFORE awaiting async scrypt or upstream network calls, preventing
   * concurrent requests from bypassing the limit via async TOCTOU.
   */
  reserveRateLimit(clientKey: string): { allowed: boolean; retryAfterSec: number } {
    const now = Date.now();
    let entry = this.loginAttempts.get(clientKey);
    if (entry && entry.resetAt <= now) {
      if (entry.inFlight === 0) {
        this.loginAttempts.delete(clientKey);
        entry = undefined;
      } else {
        entry.count = 0;
        entry.resetAt = now + 15 * 60 * 1000;
      }
    }
    if (entry && entry.count + entry.inFlight >= 10) {
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
      };
    }
    if (!entry) {
      if (this.loginAttempts.size >= MAX_RATE_LIMIT_ENTRIES) {
        this.pruneRateLimitMap(this.loginAttempts, now);
      }
      this.loginAttempts.set(clientKey, {
        count: 0,
        inFlight: 1,
        resetAt: now + 15 * 60 * 1000,
      });
    } else {
      entry.inFlight += 1;
    }
    return { allowed: true, retryAfterSec: 0 };
  }

  /**
   * Completes a slot previously acquired with `reserveRateLimit`:
   * - `'failed'`: converts the in-flight reservation into a recorded failure.
   * - `'released'`: releases the reservation without altering failure count (e.g. 202 challenge).
   * - `'cleared'`: releases the reservation and resets prior failures after a successful auth.
   */
  settleRateLimit(clientKey: string, outcome: 'failed' | 'released' | 'cleared'): void {
    const now = Date.now();
    const entry = this.loginAttempts.get(clientKey);
    if (!entry) {
      if (outcome === 'failed') {
        this.recordBucketFailure(this.loginAttempts, clientKey);
      }
      return;
    }
    entry.inFlight = Math.max(0, entry.inFlight - 1);
    if (outcome === 'failed') {
      if (entry.resetAt <= now) {
        entry.count = 1;
        entry.resetAt = now + 15 * 60 * 1000;
      } else {
        entry.count += 1;
      }
      return;
    }
    if (outcome === 'cleared') {
      entry.count = 0;
    }
    if (entry.count === 0 && entry.inFlight === 0) {
      this.loginAttempts.delete(clientKey);
    }
  }

  recordFailedAttempt(clientKey: string): void {
    this.recordBucketFailure(this.loginAttempts, clientKey);
  }

  clearAttempts(clientKey: string): void {
    const entry = this.loginAttempts.get(clientKey);
    if (!entry) return;
    entry.count = 0;
    if (entry.inFlight === 0) {
      this.loginAttempts.delete(clientKey);
    }
  }

  /**
   * Separate rate-limit bucket for invalid Bearer tokens on `/api/*` so parallel
   * requests with a stale/expired token never lock users out of `POST /api/auth/login`.
   */
  checkBearerRateLimit(clientKey: string): { allowed: boolean; retryAfterSec: number } {
    return this.checkBucket(this.bearerAttempts, clientKey, 30);
  }

  recordFailedBearerAttempt(clientKey: string): void {
    this.recordBucketFailure(this.bearerAttempts, clientKey);
  }

  clearBearerAttempts(clientKey: string): void {
    this.bearerAttempts.delete(clientKey);
  }

  async verifyCurrentPasswordForUserAsync(user: StoredUserRow, candidate: string): Promise<boolean> {
    if (user.passwordHash) {
      return verifyPasswordHashAsync(candidate, user.passwordHash);
    }
    if (user.id === DEFAULT_USER_ID && this.password) {
      return safeEqual(candidate, this.password);
    }
    return false;
  }

  async authenticateUserAsync(
    username: string | undefined,
    password: string,
  ): Promise<StoredUserRow | null> {
    if (password.length > MAX_PASSWORD_LENGTH) {
      return null;
    }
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
      if (!user) {
        await dummyPasswordVerifyAsync(password);
        return null;
      }
      if (user.passwordHash) {
        return (await verifyPasswordHashAsync(password, user.passwordHash)) ? user : null;
      }
      if (user.id === DEFAULT_USER_ID && this.password) {
        if (safeEqual(password, this.password)) return user;
        await dummyPasswordVerifyAsync(password);
        return null;
      }
      await dummyPasswordVerifyAsync(password);
      return null;
    }

    const def = this.db ? this.db.getUserById(DEFAULT_USER_ID) : fallbackAdmin;
    if (!def) {
      await dummyPasswordVerifyAsync(password);
      return null;
    }
    if (def.passwordHash) {
      return (await verifyPasswordHashAsync(password, def.passwordHash)) ? def : null;
    }
    if (this.password && safeEqual(password, this.password)) {
      return def;
    }
    await dummyPasswordVerifyAsync(password);
    return null;
  }

  private effectivePasswordRevision(uid: string, passwordHash: string | null | undefined): string {
    const material =
      passwordHash ?? (uid === DEFAULT_USER_ID && this.password ? `env:${this.password}` : null);
    if (!material) return 'none';
    // Key the revision fingerprint with the 256-bit signingKey so a decoded session token
    // payload never exposes an unsalted offline-crackable hash of API_AUTH_PASSWORD.
    return crypto
      .createHmac('sha256', this.signingKey)
      .update(material)
      .digest('hex')
      .slice(0, 16);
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
    const pr = this.effectivePasswordRevision(uid, user?.passwordHash ?? null);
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

  /**
   * Validates only a cryptographically signed `mp_*` session token (256-bit HMAC-SHA256).
   * Never compares against `staticAccessToken` or queries `mpk_*` personal tokens, making it
   * safe to invoke during IP bearer rate-limit lockouts so legitimate freshly signed-in users
   * are not blocked by prior stale-token retries.
   */
  resolveSignedSessionToken(
    token: string | undefined | null,
    nowSec = Math.floor(Date.now() / 1000),
  ): ResolvedAuth | null {
    const trimmed = token?.trim() ?? '';
    if (!trimmed.startsWith('mp_')) return null;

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
      // Reject legacy v1 tokens that lack password revision tracking
      if (parsed.v !== 2 || typeof parsed.uid !== 'string') return null;

      const targetUid = parsed.uid;
      if (this.db) {
        const user = this.db.getUserById(targetUid);
        if (!user) return null;
        // Reject pre-lockdown open-mode session tokens once authentication is enabled.
        if (this.isAuthRequired() && !this.userHasEffectivePassword(user)) {
          return null;
        }
        if (parsed.pr !== this.effectivePasswordRevision(user.id, user.passwordHash)) {
          return null;
        }
        return {
          userId: user.id,
          role: user.role,
          authMethod: 'session',
          expiresAt: parsed.exp,
        };
      }
      if (this.isAuthRequired() && !(targetUid === DEFAULT_USER_ID && this.password.length > 0)) {
        return null;
      }
      if (parsed.pr !== this.effectivePasswordRevision(targetUid, null)) {
        return null;
      }
      return {
        userId: targetUid,
        role: parsed.role === 'member' ? 'member' : 'admin',
        authMethod: 'session',
        expiresAt: parsed.exp,
      };
    } catch {
      return null;
    }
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

      // 2. Signed session token (v2)
      if (trimmed.startsWith('mp_')) {
        return this.resolveSignedSessionToken(trimmed, nowSec);
      }

      // 3. Per-user personal API token (strictly scoped to /api/export/* by middleware)
      if (this.db && trimmed.startsWith('mpk_')) {
        const personalUid = this.db.findUserIdByPersonalApiToken(trimmed);
        if (personalUid) {
          const user = this.db.getUserById(personalUid);
          if (user) {
            if (this.isAuthRequired() && !this.userCanUsePersonalToken(user)) {
              return null;
            }
            return { userId: user.id, role: user.role, authMethod: 'personal_token' };
          }
        }
      }

      // Any explicitly supplied unrecognized token (including rotated/revoked mpk_* or mp_*)
      // must be rejected with 401 rather than falling back to Admin in Open Mode.
      return null;
    }

    if (!this.isAuthRequired()) {
      const defaultRole = this.db?.getUserById(DEFAULT_USER_ID)?.role ?? 'admin';
      return { userId: DEFAULT_USER_ID, role: defaultRole, authMethod: 'open' };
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
