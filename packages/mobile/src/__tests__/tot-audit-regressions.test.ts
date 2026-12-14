import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  bytesToBase64,
  type DailyOverview,
  type MiHttpRequest,
  type MiHttpResponse,
  type MiHttpTransport,
  utf8ToBytes,
} from '@miband-pulse/core';

const appListeners = new Map<string, () => void>();
const bgFinishCalls: string[] = [];
const bgBeforeExitCallbacks: Array<{ cb: () => Promise<void>; resolveId: (id: string) => void }> = [];

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => true,
    getPlatform: () => 'ios',
    isPluginAvailable: () => false,
  },
  registerPlugin: () => ({}),
}));

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: vi.fn(async (event: string, cb: () => void) => {
      appListeners.set(event, cb);
      return {
        remove: async () => {
          appListeners.delete(event);
        },
      };
    }),
  },
}));

vi.mock('@capawesome/capacitor-background-task', () => ({
  BackgroundTask: {
    beforeExit: vi.fn((cb: () => Promise<void>) => {
      return new Promise<string>((resolve) => {
        bgBeforeExitCallbacks.push({ cb, resolveId: resolve });
      });
    }),
    finish: vi.fn(({ taskId }: { taskId: string }) => {
      bgFinishCalls.push(taskId);
    }),
  },
}));

import { createMobileBackendAdapter } from '../native/mobileBackend.js';
import { MobileSyncManager } from '../native/mobileSync.js';
import { InMemoryCredentialStore } from '../native/secureCredentials.js';
import { InMemoryHealthStore } from '../native/sqliteStore.js';

describe('ToT audit regressions — Mobile cache TZ, deviceId isolation & background task lock', () => {
  afterEach(() => {
    vi.useRealTimers();
    appListeners.clear();
    bgFinishCalls.length = 0;
    bgBeforeExitCallbacks.length = 0;
  });

  it('P1-5: invalidates today LRU cache on local hour rollover in half-hour timezone (Asia/Kolkata UTC+5:30)', async () => {
    vi.useFakeTimers();
    // 19:59 IST = 14:29 UTC (same UTC hour 14 as 20:01 IST = 14:31 UTC!)
    vi.setSystemTime(new Date('2026-12-14T14:29:00Z'));

    const store = new InMemoryHealthStore();
    const credentials = new InMemoryCredentialStore();
    const hrSpy = vi.spyOn(store, 'getHeartRateByDateRange');
    const noopTransport: MiHttpTransport = {
      async request(): Promise<MiHttpResponse> {
        return { status: 200, ok: true, headers: {}, setCookies: [], text: '{}' };
      },
    };

    const { adapter } = createMobileBackendAdapter({
      store,
      credentials,
      transport: noopTransport,
      getTimeZone: () => 'Asia/Kolkata',
      platform: 'ios',
    });

    await adapter.request<DailyOverview>('/api/dashboard/today');
    const callsAt1959 = hrSpy.mock.calls.length;
    expect(callsAt1959).toBeGreaterThan(0);

    // Advance 2 minutes across 20:00 IST (14:31 UTC — still UTC hour 14!)
    vi.setSystemTime(new Date('2026-12-14T14:31:00Z'));
    await adapter.request<DailyOverview>('/api/dashboard/today');
    expect(hrSpy.mock.calls.length).toBeGreaterThan(callsAt1959);
  });

  it('P1-8: clears stable deviceId when switching Xiaomi accounts on mobile', async () => {
    const store = new InMemoryHealthStore();
    const credentials = new InMemoryCredentialStore();
    const ssecurity = bytesToBase64(utf8ToBytes('mobile-switch-ssecurity-key-01'));

    // Account A was previously logged in with stable deviceId `dev_account_a`
    await credentials.saveCredentials({
      userId: '100001',
      ssecurity,
      serviceToken: 'tok_a',
      passToken: 'pt_a',
      deviceId: 'dev_account_a',
      region: 'sg',
    });
    await store.setLastMiUserId('100001');
    expect(await credentials.getStableDeviceId()).toBe('dev_account_a');

    const switchTransport: MiHttpTransport = {
      async request(req: MiHttpRequest): Promise<MiHttpResponse> {
        if (req.url.includes('/pass/serviceLogin?')) {
          return {
            status: 200,
            ok: true,
            headers: {},
            setCookies: [],
            text: '&&&START&&&{"_sign":"s","qs":"?sid=miothealth","callback":"https://sts-hlth.io.mi.com/healthapp/sts"}',
          };
        }
        if (req.url.includes('/pass/serviceLoginAuth2')) {
          return {
            status: 200,
            ok: true,
            headers: {},
            setCookies: ['passToken=pt_b; Domain=.xiaomi.com; Path=/'],
            text:
              '&&&START&&&' +
              JSON.stringify({
                code: 0,
                userId: '200002',
                ssecurity,
                nonce: 999999,
                location: 'https://sts-hlth.io.mi.com/healthapp/sts',
              }),
          };
        }
        if (req.url.startsWith('https://sts-hlth.io.mi.com/healthapp/sts')) {
          return {
            status: 302,
            ok: false,
            headers: { location: 'https://sg.hlth.io.mi.com/healthapp/sts' },
            setCookies: ['miothealth_serviceToken=svc_b; Domain=.io.mi.com; Path=/'],
            text: '',
          };
        }
        return { status: 200, ok: true, headers: {}, setCookies: [], text: '{}' };
      },
    };

    const { adapter, syncManager } = createMobileBackendAdapter({
      store,
      credentials,
      transport: switchTransport,
      getTimeZone: () => 'Asia/Taipei',
      platform: 'ios',
    });

    await adapter.request('/api/mi/login/password', {
      method: 'POST',
      body: JSON.stringify({ email: 'b@example.com', password: 'pw' }),
    });
    syncManager.cancelPending();

    // Account A's stable deviceId must be wiped after switching to Account B
    expect(await credentials.getStableDeviceId()).toBeNull();
    const saved = await credentials.loadCredentials();
    expect(saved?.userId).toBe('200002');

    // Conv-P1: subsequent region change must NOT re-persist Account A's deviceId into stable store
    await adapter.request('/api/mi/region', {
      method: 'PUT',
      body: JSON.stringify({ region: 'de' }),
    });
    expect(await credentials.getStableDeviceId()).toBeNull();
    expect((await credentials.loadCredentials())?.region).toBe('de');
  });

  it('P1-7: pause -> resume -> pause never clobbers the second background task lock', async () => {
    const store = new InMemoryHealthStore();
    const credentials = new InMemoryCredentialStore();
    await credentials.saveCredentials({
      userId: '100001',
      ssecurity: bytesToBase64(utf8ToBytes('mobile-bg-ssecurity-key-0001')),
      serviceToken: 'tok',
      passToken: 'pt',
      deviceId: 'dev_1',
      region: 'sg',
    });

    const neverResolvingTransport: MiHttpTransport = {
      request: () => new Promise<MiHttpResponse>(() => {}),
    };

    const syncManager = new MobileSyncManager(
      store,
      credentials,
      neverResolvingTransport,
      () => 'Asia/Taipei',
    );
    // Start an initial sync so `isInitialSyncing()` is true and pause claims a BackgroundTask
    void syncManager.syncInitial();
    syncManager.attachLifecycleHooks();

    const onPause = appListeners.get('pause');
    const onResume = appListeners.get('resume');
    expect(onPause).toBeDefined();
    expect(onResume).toBeDefined();

    // Pause #1 registers BackgroundTask #1
    onPause!();
    expect(bgBeforeExitCallbacks).toHaveLength(1);
    const first = bgBeforeExitCallbacks[0];
    const cb1Promise = first.cb();
    first.resolveId('bg-task-1');
    await Promise.resolve();

    // Resume finishes BackgroundTask #1 and wakes its Promise.race waiter immediately
    onResume!();
    expect(bgFinishCalls).toEqual(['bg-task-1']);

    // Pause #2 immediately claims BackgroundTask #2 BEFORE cb1Promise's finally settles
    onPause!();
    expect(bgBeforeExitCallbacks).toHaveLength(2);
    const second = bgBeforeExitCallbacks[1];
    const cb2Promise = second.cb();
    second.resolveId('bg-task-2');

    // Now let cb1's finally run — it MUST NOT finish bg-task-2 or clear pause #2's lock!
    await cb1Promise;
    expect(bgFinishCalls).toEqual(['bg-task-1']);

    // A duplicate pause #3 while #2 is still active must be blocked by the lock
    onPause!();
    expect(bgBeforeExitCallbacks).toHaveLength(2);

    await syncManager.dispose();
    await cb2Promise;
    expect(bgFinishCalls).toEqual(['bg-task-1', 'bg-task-2']);
  });

  it('Conv-P1: BackgroundTask.beforeExit callback delivered after dispose() does not trigger maybeAutoSync', async () => {
    const store = new InMemoryHealthStore();
    const credentials = new InMemoryCredentialStore();
    await credentials.saveCredentials({
      userId: '100001',
      ssecurity: bytesToBase64(utf8ToBytes('mobile-bg-ssecurity-key-0002')),
      serviceToken: 'tok',
      passToken: 'pt',
      deviceId: 'dev_2',
      region: 'sg',
    });
    const noopTransport: MiHttpTransport = {
      async request(): Promise<MiHttpResponse> {
        return { status: 200, ok: true, headers: {}, setCookies: [], text: '{}' };
      },
    };
    const syncManager = new MobileSyncManager(store, credentials, noopTransport, () => 'Asia/Taipei');
    // Stub syncNow so attachLifecycleHooks' initial startup sync completes synchronously without network I/O
    vi.spyOn(syncManager, 'syncNow').mockResolvedValue({
      heartRate: 0,
      restingHr: 0,
      sleep: 0,
      spo2: 0,
      steps: 0,
      calories: 0,
      workouts: 0,
      stress: 0,
      hrvSessionsFound: 0,
    });
    syncManager.attachLifecycleHooks();
    // Let attachLifecycleHooks' initial refreshCachedSchedule + maybeAutoSync settle first
    await new Promise((r) => setTimeout(r, 20));
    // Rewind lastSyncAt so the next pause sees sync as due from cache
    await store.saveSyncStatus({
      lastSyncAt: Math.floor(Date.now() / 1000) - 7200,
      lastSyncStatus: 'ok',
      lastSyncError: null,
      lastCounts: null,
    });
    await syncManager.isSyncDue();

    const maybeAutoSyncSpy = vi.spyOn(syncManager, 'maybeAutoSync');
    maybeAutoSyncSpy.mockClear();

    const onPause = appListeners.get('pause');
    expect(onPause).toBeDefined();
    onPause!();
    expect(bgBeforeExitCallbacks).toHaveLength(1);
    const pending = bgBeforeExitCallbacks[0];

    // Dispose BEFORE native bridge invokes beforeExit callback
    await syncManager.dispose();
    await pending.cb();
    expect(maybeAutoSyncSpy).not.toHaveBeenCalled();
  });
});
