import { SavedConnection } from './connection';
import {
  DailyOverview,
  MiStatusResponse,
  TrendsResponse,
  UserProfileSettings,
} from './types';

export class ApiAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ApiAuthError';
  }
}

export interface PingResult {
  ok: boolean;
  service: string;
  authRequired: boolean;
  hasPasswordAuth: boolean;
  authenticated: boolean;
}

export async function pingServer(serverUrl: string, token = ''): Promise<PingResult> {
  const base = serverUrl.replace(/\/+$/, '');
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(`${base}/api/auth/ping`, { headers });
  if (!res.ok) {
    throw new Error(`Server responded with HTTP ${res.status}`);
  }
  const data = (await res.json()) as PingResult;
  if (data.service !== 'miband-pulse') {
    throw new Error('Target URL is not a MiBand Pulse backend.');
  }
  return data;
}

export async function loginToServer(
  serverUrl: string,
  credentials: { password?: string; token?: string },
): Promise<{ token: string; expiresAt: number | null }> {
  const base = serverUrl.replace(/\/+$/, '');
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(credentials),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    token?: string;
    expiresAt?: number | null;
    error?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `Login failed (HTTP ${res.status})`);
  }
  return { token: data.token ?? '', expiresAt: data.expiresAt ?? null };
}

export class PulseApiClient {
  private readonly base: string;
  private readonly token: string;

  constructor(conn: SavedConnection) {
    this.base = conn.serverUrl.replace(/\/+$/, '');
    this.token = conn.token;
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    if (!headers.has('Content-Type') && init.body) {
      headers.set('Content-Type', 'application/json');
    }
    if (this.token) {
      headers.set('Authorization', `Bearer ${this.token}`);
    }
    const res = await fetch(`${this.base}${path}`, { ...init, headers });
    if (res.status === 401) {
      throw new ApiAuthError('Session expired or unauthorized.');
    }
    const data = (await res.json().catch(() => ({}))) as T & { error?: string };
    if (!res.ok && res.status !== 202) {
      throw new Error(data.error || `Request failed (HTTP ${res.status})`);
    }
    return data;
  }

  getToday(): Promise<DailyOverview> {
    return this.request('/api/dashboard/today');
  }

  getDay(date: string): Promise<DailyOverview> {
    return this.request(`/api/dashboard/day/${date}`);
  }

  getTrends(days = 30): Promise<TrendsResponse> {
    return this.request(`/api/dashboard/trends?days=${days}`);
  }

  getMiStatus(): Promise<MiStatusResponse> {
    return this.request('/api/mi/status');
  }

  loginMiCallback(callbackUrl: string): Promise<{ ok: boolean; userId: string; region: string }> {
    return this.request('/api/mi/login/callback', {
      method: 'POST',
      body: JSON.stringify({ callbackUrl }),
    });
  }

  loginMiPassword(payload: {
    email?: string;
    password?: string;
    challengeId?: string;
    captchaCode?: string;
  }): Promise<{
    ok: boolean;
    userId?: string;
    region?: string;
    challenge?: {
      type: 'otp' | 'captcha';
      challengeId: string;
      message: string;
      maskedTarget?: string;
      notificationUrl?: string;
      captchaImageBase64?: string;
    };
  }> {
    return this.request('/api/mi/login/password', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  verifyMiOtp(
    challengeId: string,
    code: string,
  ): Promise<{ ok: boolean; userId: string; region: string }> {
    return this.request('/api/mi/login/otp', {
      method: 'POST',
      body: JSON.stringify({ challengeId, code }),
    });
  }

  resendMiOtp(challengeId: string): Promise<{ ok: boolean; maskedTarget: string }> {
    return this.request('/api/mi/login/otp/resend', {
      method: 'POST',
      body: JSON.stringify({ challengeId }),
    });
  }

  logoutMi(): Promise<{ ok: boolean }> {
    return this.request('/api/mi/logout', { method: 'POST' });
  }

  syncNow(days = 7): Promise<{ ok: boolean; result: Record<string, number> }> {
    return this.request('/api/sync/now', {
      method: 'POST',
      body: JSON.stringify({ days }),
    });
  }

  getSettings(): Promise<{ profile: UserProfileSettings; timeZone: string }> {
    return this.request('/api/settings');
  }

  updateSettings(profile: Partial<UserProfileSettings>): Promise<{ profile: UserProfileSettings }> {
    return this.request('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(profile),
    });
  }
}
