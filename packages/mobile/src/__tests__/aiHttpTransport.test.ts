import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { aiHttpMock, pluginState } = vi.hoisted(() => ({
  aiHttpMock: {
    request: vi.fn(),
    cancel: vi.fn(),
  },
  pluginState: {
    native: true,
    available: true,
  },
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => pluginState.native,
    isPluginAvailable: (name: string) => name === 'AiHttp' && pluginState.available,
  },
  registerPlugin: () => aiHttpMock,
}));

import { createMobileAiHttpTransport } from '../native/aiHttpTransport';

function createFakeDocument(initialState: 'visible' | 'hidden') {
  const listeners = new Map<string, Set<() => void>>();
  const doc = {
    visibilityState: initialState,
    addEventListener: vi.fn((type: string, fn: () => void) => {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    }),
    removeEventListener: vi.fn((type: string, fn: () => void) => {
      listeners.get(type)?.delete(fn);
    }),
    emit(type: string) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn();
    },
    listenerCount(type: string) {
      return listeners.get(type)?.size ?? 0;
    },
  };
  return doc;
}

describe('createMobileAiHttpTransport native watchdog & cancellation', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    pluginState.native = true;
    pluginState.available = true;
    aiHttpMock.cancel.mockResolvedValue({ cancelled: true });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('fires watchdog timeout at timeoutMs + 3000ms with matching requestId and suppresses late rejection', async () => {
    let rejectNative!: (err: unknown) => void;
    aiHttpMock.request.mockImplementationOnce(
      () => new Promise((_r, rej) => { rejectNative = rej; }),
    );
    const transport = createMobileAiHttpTransport();
    const p = transport.request({
      url: 'https://openrouter.ai/api/v1/models',
      method: 'GET',
      headers: {},
      timeoutMs: 5_000,
    });
    const sentId = (aiHttpMock.request.mock.calls[0]?.[0] as { requestId: string }).requestId;
    const assertion = expect(p).rejects.toMatchObject({ code: 'timeout' });
    await vi.advanceTimersByTimeAsync(7_999);
    expect(aiHttpMock.cancel).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await assertion;
    expect(aiHttpMock.cancel).toHaveBeenCalledTimes(1);
    expect(aiHttpMock.cancel).toHaveBeenCalledWith({ requestId: sentId });
    expect(vi.getTimerCount()).toBe(0);

    // Late rejection must be safely swallowed without triggering unhandledRejection
    rejectNative(new Error('late native failure'));
    await Promise.resolve();
  });

  it('clamps timeoutMs (low, high, NaN, Infinity), maps native tags, and clears timers on resolve', async () => {
    const transport = createMobileAiHttpTransport();

    aiHttpMock.request.mockResolvedValueOnce({ status: 200, data: '{"ok":true}' });
    const res = await transport.request({
      url: 'https://api.openai.com/v1/models',
      method: 'GET',
      headers: {},
      timeoutMs: 100,
    });
    expect(res).toEqual({ status: 200, text: '{"ok":true}' });
    expect(aiHttpMock.request).toHaveBeenLastCalledWith(expect.objectContaining({ timeoutMs: 1_000 }));
    expect(vi.getTimerCount()).toBe(0);

    aiHttpMock.request.mockResolvedValueOnce({ status: 200, data: '{}' });
    await transport.request({
      url: 'https://api.openai.com/v1/models',
      method: 'GET',
      headers: {},
      timeoutMs: 999_999,
    });
    expect(aiHttpMock.request).toHaveBeenLastCalledWith(expect.objectContaining({ timeoutMs: 300_000 }));
    expect(vi.getTimerCount()).toBe(0);

    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY]) {
      aiHttpMock.request.mockResolvedValueOnce({ status: 200, data: '{}' });
      await transport.request({
        url: 'https://api.openai.com/v1/models',
        method: 'GET',
        headers: {},
        timeoutMs: bad,
      });
      expect(aiHttpMock.request).toHaveBeenLastCalledWith(expect.objectContaining({ timeoutMs: 120_000 }));
      expect(vi.getTimerCount()).toBe(0);
    }

    aiHttpMock.request.mockRejectedValueOnce(new Error('AiHttp request failed: [bad_response] invalid gzip'));
    await expect(
      transport.request({
        url: 'https://api.openai.com/v1/models',
        method: 'GET',
        headers: {},
        timeoutMs: 5_000,
      }),
    ).rejects.toMatchObject({ code: 'bad_response', detail: 'invalid gzip' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('prefers cancelled over already-settled timeout when aborting before catch microtask and handles sync/async cancel errors', async () => {
    const transport = createMobileAiHttpTransport();

    // Abort while pending + synchronous throw inside cancel
    aiHttpMock.request.mockImplementationOnce(() => new Promise(() => {}));
    aiHttpMock.cancel.mockImplementationOnce(() => {
      throw new Error('sync cancel error');
    });
    const ctrl = new AbortController();
    const p = transport.request({
      url: 'https://api.openai.com/v1/models',
      method: 'GET',
      headers: {},
      timeoutMs: 1_000,
      signal: ctrl.signal,
    });
    const assertion = expect(p).rejects.toMatchObject({ code: 'cancelled' });
    ctrl.abort();
    await assertion;
    expect(aiHttpMock.cancel).toHaveBeenCalledTimes(1);

    // Abort-after-timeout race: triggerTimeout calls settleReject(timeout) first, then safeCancelNative(),
    // where ctrl2.abort() runs synchronously BEFORE the catch microtask resumes.
    aiHttpMock.cancel.mockClear();
    aiHttpMock.request.mockImplementationOnce(() => new Promise(() => {}));
    const ctrl2 = new AbortController();
    aiHttpMock.cancel.mockImplementationOnce(() => {
      ctrl2.abort();
      return Promise.reject(new Error('async cancel failure'));
    });
    const p2 = transport.request({
      url: 'https://api.openai.com/v1/models',
      method: 'GET',
      headers: {},
      timeoutMs: 5_000,
      signal: ctrl2.signal,
    });
    const p2Assertion = expect(p2).rejects.toMatchObject({ code: 'cancelled' });
    await vi.advanceTimersByTimeAsync(8_000);
    await p2Assertion;
    expect(aiHttpMock.cancel).toHaveBeenCalledTimes(1);

    // Synchronous throw from AiHttp.request rejects cleanly without sending cancel
    aiHttpMock.cancel.mockClear();
    aiHttpMock.request.mockImplementationOnce(() => {
      throw new Error('[network] boom');
    });
    await expect(
      transport.request({
        url: 'https://api.openai.com/v1/models',
        method: 'GET',
        headers: {},
        timeoutMs: 5_000,
      }),
    ).rejects.toThrow('[network] boom');
    expect(aiHttpMock.cancel).not.toHaveBeenCalled();
  });

  it('re-arms shortened watchdog timer on visibilitychange before expiry and expires immediately when past deadline', async () => {
    const fakeDoc = createFakeDocument('hidden');
    let monoNow = 10_000;
    vi.stubGlobal('document', fakeDoc);
    vi.stubGlobal('performance', { now: () => monoNow });
    const transport = createMobileAiHttpTransport();

    // (a) Resume with 2_000ms remaining re-arms timer and fires at exactly +2_000ms (not +8_000ms)
    aiHttpMock.request.mockImplementationOnce(() => new Promise(() => {}));
    const p1 = transport.request({
      url: 'https://openrouter.ai/api/v1/models',
      method: 'GET',
      headers: {},
      timeoutMs: 5_000, // watchdog = 8_000 -> deadline = 18_000
    });
    const p1Assert = expect(p1).rejects.toMatchObject({ code: 'timeout' });

    monoNow = 16_000;
    fakeDoc.emit('visibilitychange'); // hidden -> ignored
    expect(aiHttpMock.cancel).not.toHaveBeenCalled();

    fakeDoc.visibilityState = 'visible';
    fakeDoc.emit('visibilitychange'); // remaining = 2_000 -> re-armed
    await vi.advanceTimersByTimeAsync(1_999);
    expect(aiHttpMock.cancel).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await p1Assert;
    expect(aiHttpMock.cancel).toHaveBeenCalledTimes(1);
    expect(fakeDoc.listenerCount('visibilitychange')).toBe(0);
    expect(vi.getTimerCount()).toBe(0);

    // (b) Resume strictly past deadline expires immediately without advancing timers
    aiHttpMock.cancel.mockClear();
    fakeDoc.visibilityState = 'hidden';
    monoNow = 50_000;
    aiHttpMock.request.mockImplementationOnce(() => new Promise(() => {}));
    const p2 = transport.request({
      url: 'https://openrouter.ai/api/v1/models',
      method: 'GET',
      headers: {},
      timeoutMs: 5_000, // deadline = 58_000
    });
    const p2Assert = expect(p2).rejects.toMatchObject({ code: 'timeout' });
    monoNow = 58_500;
    fakeDoc.visibilityState = 'visible';
    fakeDoc.emit('visibilitychange');
    await p2Assert;
    expect(aiHttpMock.cancel).toHaveBeenCalledTimes(1);
    expect(fakeDoc.listenerCount('visibilitychange')).toBe(0);
  });
});
