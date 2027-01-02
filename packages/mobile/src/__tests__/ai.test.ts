import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  AI_CHAT_MAX_TOKENS,
  AI_MEAL_ESTIMATE_MAX_TOKENS,
  AI_MEAL_ESTIMATE_TIMEOUT_MS,
  AiError,
  normalizeUpsertAiProfileInput,
  STANDALONE_SQLITE_SCHEMA_STATEMENTS,
  type AiHttpTransport,
  type AiStateResponse,
  type MiHttpTransport,
} from '@miband-pulse/core';
import { createMobileAiRouteHandler } from '../native/aiRoutes';
import { InMemoryAiSecretStore, NativeAiSecretStore } from '../native/aiSecretStore';
import { InMemoryMobileMealStore } from '../native/mealStore';
import { createMobileBackendAdapter } from '../native/mobileBackend';
import { InMemoryMobileAiStore, SqliteMobileAiStore } from '../native/aiStore';
import { InMemoryCredentialStore } from '../native/secureCredentials';
import { InMemoryHealthStore, type SqliteExecutor } from '../native/sqliteStore';

const noopMiTransport: MiHttpTransport = {
  async request() {
    throw new Error('Unexpected Xiaomi network call');
  },
};

function makeJpegDataUrl(seed = 3): string {
  const bytes = new Uint8Array(24);
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  bytes[2] = 0xff;
  bytes[3] = 0xe0;
  for (let i = 4; i < bytes.length; i++) bytes[i] = (seed + i) & 0xff;
  return `data:image/jpeg;base64,${Buffer.from(bytes).toString('base64')}`;
}

function createNodeSqliteExecutor(): { db: DatabaseSync; executor: SqliteExecutor } {
  const db = new DatabaseSync(':memory:');
  db.exec(STANDALONE_SQLITE_SCHEMA_STATEMENTS.join('\n'));
  const executor: SqliteExecutor = {
    async query<T = Record<string, unknown>>(statement: string, values: unknown[] = []) {
      return db.prepare(statement).all(...(values as Array<string | number | null>)) as unknown as T[];
    },
    async run(statement: string, values: unknown[] = []) {
      const res = db.prepare(statement).run(...(values as Array<string | number | null>));
      return { changes: Number(res.changes ?? 0) };
    },
  };
  return { db, executor };
}

describe('mobile BYOK AI store, secret store, backend routing, and native contracts', () => {
  it('fails closed in NativeAiSecretStore when MiSecureStorage plugin is unavailable', async () => {
    const store = new NativeAiSecretStore();
    await expect(store.load('gemini')).rejects.toMatchObject({ code: 'storage_unavailable' });
    await expect(
      store.save('gemini', { origin: 'https://generativelanguage.googleapis.com', apiKey: 'AIza-1' }),
    ).rejects.toMatchObject({ code: 'storage_unavailable' });
  });

  it('persists profiles in SQLite without plaintext keys, enforces origin binding, and rolls back secret on SQLite failure', async () => {
    const { db, executor } = createNodeSqliteExecutor();
    const secrets = new InMemoryAiSecretStore();
    let failNextInsert = false;
    const flakyExecutor: SqliteExecutor = {
      query: (s, v) => executor.query(s, v),
      run: async (s, v) => {
        if (failNextInsert && s.includes('INSERT INTO ai_profiles')) {
          failNextInsert = false;
          throw new Error('disk full');
        }
        return executor.run(s, v);
      },
    };
    const aiStore = new SqliteMobileAiStore(flakyExecutor, secrets);
    const runtimeOpts = { localNetworkAllowed: true, localHttpSupported: false };

    const norm = normalizeUpsertAiProfileInput(
      {
        presetId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        apiKey: 'sk-mobile-secret',
        consentAccepted: true,
        setActive: true,
        enableAi: true,
      },
      { ...runtimeOpts, selfId: 'openai' },
    );
    expect(norm.ok).toBe(true);
    if (!norm.ok) return;

    // First write fails in SQLite -> secret must be rolled back
    failNextInsert = true;
    await expect(aiStore.upsertProfile('openai', norm.value, runtimeOpts)).rejects.toThrow('disk full');
    expect(await secrets.load('openai')).toBeNull();

    // Succeeds and leaves api_key_enc NULL in SQLite
    const saved = await aiStore.upsertProfile('openai', norm.value, runtimeOpts);
    expect(saved.state.enabled).toBe(true);
    const row = db
      .prepare('SELECT api_key_enc, key_origin FROM ai_profiles WHERE id = ?')
      .get('openai') as { api_key_enc: string | null; key_origin: string | null };
    expect(row.api_key_enc).toBeNull();
    expect(row.key_origin).toBe('https://api.openai.com');

    // Origin mismatch returns null key
    expect(await aiStore.getKeyForOrigin('openai', 'https://api.openai.com')).toBe('sk-mobile-secret');
    expect(await aiStore.getKeyForOrigin('openai', 'https://evil.example.com')).toBeNull();

    // SqliteMobileAiStore persists reasoningEffort, preserves on omission, patches narrowly, resets to NULL, and normalizes corrupt DB values
    expect(saved.profile.reasoningEffort).toBe('auto');
    const medNorm = normalizeUpsertAiProfileInput(
      {
        presetId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        reasoningEffort: 'medium',
      },
      { ...runtimeOpts, selfId: 'openai' },
    );
    expect(medNorm.ok).toBe(true);
    if (!medNorm.ok) return;
    await aiStore.upsertProfile('openai', medNorm.value, runtimeOpts);
    expect((db.prepare('SELECT reasoning_effort FROM ai_profiles WHERE id = ?').get('openai') as { reasoning_effort: string | null }).reasoning_effort).toBe('medium');

    const omitNorm = normalizeUpsertAiProfileInput(
      { presetId: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
      { ...runtimeOpts, selfId: 'openai' },
    );
    expect(omitNorm.ok).toBe(true);
    if (!omitNorm.ok) return;
    expect((await aiStore.upsertProfile('openai', omitNorm.value, runtimeOpts)).profile.reasoningEffort).toBe('medium');

    // Narrow patch updates only reasoning_effort and does not alter disabled state or missing profiles
    await aiStore.updateState({ enabled: false }, runtimeOpts);
    const patched = await aiStore.updateProfileReasoningEffort('openai', 'high', runtimeOpts);
    expect(patched.profile.reasoningEffort).toBe('high');
    expect(patched.profile.model).toBe('gpt-4o-mini');
    expect(patched.state.enabled).toBe(false);
    await expect(aiStore.updateProfileReasoningEffort('missing', 'low', runtimeOpts)).rejects.toMatchObject({ code: 'not_found' });

    await aiStore.updateProfileReasoningEffort('openai', 'auto', runtimeOpts);
    expect((db.prepare('SELECT reasoning_effort FROM ai_profiles WHERE id = ?').get('openai') as { reasoning_effort: string | null }).reasoning_effort).toBeNull();

    db.prepare('UPDATE ai_profiles SET reasoning_effort = ? WHERE id = ?').run('corrupt', 'openai');
    expect((await aiStore.getProfile('openai'))?.reasoningEffort).toBe('auto');
    db.close();
  });

  it('routes /api/ai/* through mobileBackend, clears chat on clearLocalData/logout, and supports mealId estimation', async () => {
    const store = new InMemoryHealthStore();
    const credentials = new InMemoryCredentialStore();
    const seenMaxOutputTokens: number[] = [];
    const seenTimeouts: number[] = [];
    const seenThinking: unknown[] = [];
    let nextMealMode: 'ok' | 'truncated' | 'bad_json' = 'ok';
    const aiTransport: AiHttpTransport = {
      async request(req) {
        if (req.url.includes(':generateContent')) {
          seenTimeouts.push(req.timeoutMs);
          const parsed = JSON.parse(req.body ?? '{}') as {
            generationConfig?: { maxOutputTokens?: number; thinkingConfig?: unknown };
          };
          if (parsed.generationConfig?.maxOutputTokens != null) {
            seenMaxOutputTokens.push(parsed.generationConfig.maxOutputTokens);
          }
          seenThinking.push(parsed.generationConfig?.thinkingConfig ?? null);
          const isMeal = Boolean(req.body?.includes('inlineData'));
          if (isMeal && nextMealMode === 'truncated') {
            nextMealMode = 'ok';
            return {
              status: 200,
              text: JSON.stringify({
                candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '{"title":"Ra' }] } }],
              }),
            };
          }
          if (isMeal && nextMealMode === 'bad_json') {
            nextMealMode = 'ok';
            return {
              status: 200,
              text: JSON.stringify({
                candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'not json' }] } }],
              }),
            };
          }
          return {
            status: 200,
            text: JSON.stringify({
              candidates: [
                {
                  finishReason: 'STOP',
                  content: {
                    parts: [
                      {
                        text: isMeal
                          ? JSON.stringify({
                              title: 'Ramen',
                              mealType: 'dinner',
                              calories: 720,
                              proteinG: 32,
                              carbsG: 80,
                              fatG: 28,
                              notes: 'Rich broth',
                              confidence: 'high',
                            })
                          : 'Sleep looks steady.',
                      },
                    ],
                  },
                },
              ],
            }),
          };
        }
        throw new AiError('not_found', 'unexpected url');
      },
    };

    const { adapter } = createMobileBackendAdapter({
      store,
      credentials,
      transport: noopMiTransport,
      aiTransport,
      platform: 'ios',
      getTimeZone: () => 'Asia/Taipei',
    });

    const initial = await adapter.request<AiStateResponse>('/api/ai/state');
    expect(initial).toMatchObject({
      enabled: false,
      supported: true,
      localNetworkAllowed: true,
      localHttpSupported: false,
    });

    await adapter.request('/api/ai/profiles/gemini', {
      method: 'PUT',
      body: JSON.stringify({
        presetId: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        model: 'gemini-2.5-flash',
        visionModel: null,
        apiKey: 'AIza-mobile',
        consentAccepted: true,
        setActive: true,
        enableAi: true,
      }),
    });

    const chat = await adapter.request<{ assistantMessage: { content: string } }>('/api/ai/chat', {
      method: 'POST',
      body: JSON.stringify({ question: 'How did I sleep?', lang: 'en', snapshot: { reportDate: '2027-01-02' } }),
    });
    expect(chat.assistantMessage.content).toBe('Sleep looks steady.');

    // Create meal and estimate via mealId (reads stored base64 JPEG)
    const mealRes = await adapter.request<{ meal: { id: string } }>('/api/meals', {
      method: 'POST',
      body: JSON.stringify({ title: 'Temp', photoDataUrl: makeJpegDataUrl(4) }),
    });
    const est = await adapter.request<{ estimate: { title: string; calories: number } }>(
      '/api/ai/estimate-meal',
      {
        method: 'POST',
        body: JSON.stringify({ mealId: mealRes.meal.id, lang: 'en' }),
      },
    );
    expect(est.estimate).toMatchObject({ title: 'Ramen', calories: 720 });
    expect(seenMaxOutputTokens).toEqual([AI_CHAT_MAX_TOKENS, AI_MEAL_ESTIMATE_MAX_TOKENS]);
    expect(seenTimeouts[1]).toBeLessThanOrEqual(AI_MEAL_ESTIMATE_TIMEOUT_MS);
    expect(seenTimeouts[1]).toBeGreaterThan(60_000);
    expect(seenThinking).toEqual([null, null]);

    // Updating reasoningEffort persists and is preserved when omitted on a subsequent save
    const withLow = await adapter.request<{ profile: { reasoningEffort: string } }>(
      '/api/ai/profiles/gemini',
      {
        method: 'PUT',
        body: JSON.stringify({
          presetId: 'gemini',
          baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
          model: 'gemini-2.5-flash',
          reasoningEffort: 'low',
        }),
      },
    );
    expect(withLow.profile.reasoningEffort).toBe('low');
    const kept = await adapter.request<{ profile: { reasoningEffort: string } }>(
      '/api/ai/profiles/gemini',
      {
        method: 'PUT',
        body: JSON.stringify({
          presetId: 'gemini',
          baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
          model: 'gemini-2.5-flash',
        }),
      },
    );
    expect(kept.profile.reasoningEffort).toBe('low');
    await adapter.request('/api/ai/chat', {
      method: 'POST',
      body: JSON.stringify({ question: 'Quick check', lang: 'en', snapshot: { reportDate: '2027-01-02' } }),
    });
    expect(seenThinking[seenThinking.length - 1]).toEqual({ thinkingBudget: 1024 });

    // PATCH updates reasoningEffort narrowly without flipping enabled; forwards to estimate-meal and omits on /api/ai/test
    const patched = await adapter.request<{ profile: { reasoningEffort: string }; state: { enabled: boolean } }>(
      '/api/ai/profiles/gemini',
      { method: 'PATCH', body: JSON.stringify({ reasoningEffort: 'high' }) },
    );
    expect(patched.profile.reasoningEffort).toBe('high');
    expect(patched.state.enabled).toBe(true);
    await expect(
      adapter.request('/api/ai/profiles/gemini', { method: 'PATCH', body: JSON.stringify({ reasoningEffort: 'bad' }) }),
    ).rejects.toMatchObject({ code: 'invalid_config' });
    await adapter.request('/api/ai/estimate-meal', {
      method: 'POST',
      body: JSON.stringify({ mealId: mealRes.meal.id, lang: 'en' }),
    });
    expect(seenThinking[seenThinking.length - 1]).toEqual({ thinkingBudget: 3072 });
    await adapter.request('/api/ai/test', {
      method: 'POST',
      body: JSON.stringify({ profileId: 'gemini' }),
    });
    expect(seenThinking[seenThinking.length - 1]).toBeNull();

    // Partial JSON cut off at MAX_TOKENS maps to `truncated`; unparseable STOP stays `bad_response`
    nextMealMode = 'truncated';
    await expect(
      adapter.request('/api/ai/estimate-meal', {
        method: 'POST',
        body: JSON.stringify({ mealId: mealRes.meal.id, lang: 'en' }),
      }),
    ).rejects.toMatchObject({ code: 'truncated' });

    nextMealMode = 'bad_json';
    await expect(
      adapter.request('/api/ai/estimate-meal', {
        method: 'POST',
        body: JSON.stringify({ mealId: mealRes.meal.id, lang: 'en' }),
      }),
    ).rejects.toMatchObject({ code: 'bad_response' });

    // clearLocalData wipes AI chat messages but keeps profile
    await adapter.clearLocalData?.();
    const afterClear = await adapter.request<{ messages: unknown[] }>('/api/ai/chat');
    expect(afterClear.messages).toHaveLength(0);
    const stateAfterClear = await adapter.request<AiStateResponse>('/api/ai/state');
    expect(stateAfterClear.profiles).toHaveLength(1);
  });

  it('registers AiHttpPlugin on Android and iOS and uses SQLCipher-safe queries only', () => {
    const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
    const androidPlugin = fs.readFileSync(
      path.join(mobileRoot, 'android/app/src/main/java/dev/cmwang/mibandpulse/AiHttpPlugin.java'),
      'utf8',
    );
    const mainActivity = fs.readFileSync(
      path.join(mobileRoot, 'android/app/src/main/java/dev/cmwang/mibandpulse/MainActivity.java'),
      'utf8',
    );
    const iosPlugin = fs.readFileSync(
      path.join(mobileRoot, 'ios/App/App/AiHttpPlugin.swift'),
      'utf8',
    );
    const iosBridge = fs.readFileSync(
      path.join(mobileRoot, 'ios/App/App/AppBridgeViewController.swift'),
      'utf8',
    );
    const pbxproj = fs.readFileSync(
      path.join(mobileRoot, 'ios/App/App.xcodeproj/project.pbxproj'),
      'utf8',
    );
    const aiStoreSrc = fs.readFileSync(path.join(mobileRoot, 'src/native/aiStore.ts'), 'utf8');
    const privacyManifest = fs.readFileSync(
      path.join(mobileRoot, 'ios/App/App/PrivacyInfo.xcprivacy'),
      'utf8',
    );
    const infoPlist = fs.readFileSync(path.join(mobileRoot, 'ios/App/App/Info.plist'), 'utf8');

    expect(androidPlugin).toContain('followRedirects(false)');
    expect(androidPlugin).toContain('CookieJar.NO_COOKIES');
    expect(androidPlugin).toContain('Math.min(timeoutMs, 10_000)');
    expect(mainActivity).toContain('registerPlugin(AiHttpPlugin.class)');
    expect(iosPlugin).toContain('CAPBridgedPlugin');
    expect(iosPlugin).toContain('URLSessionConfiguration.ephemeral');
    expect(iosPlugin).toContain('NWConnection');
    expect(iosPlugin).toContain('SecPolicyCreateSSL');
    expect(iosPlugin).toContain('IncrementalChunkedDecoder');
    expect(iosPlugin).toContain('isActiveConnection');
    expect(iosPlugin).toContain('isCancelledByUser');
    expect(iosPlugin).toContain('transferCodings == ["chunked"]');
    expect(iosPlugin).toContain('infoBlockCount');
    expect(iosPlugin).toContain('[weak self, weak conn]');
    expect(iosPlugin).toContain('rawKey.utf8.allSatisfy');
    expect(iosPlugin).toContain('AI_ADDRCONFIG');
    expect(iosPlugin).toContain('lookupPublicIpsOnce');
    expect(iosPlugin).toContain('interleaveAddresses');
    expect(iosPlugin).toContain('gunzipBounded');
    expect(iosPlugin).toContain('inflateReset');
    expect(iosPlugin).toContain('systemUptime');
    expect(privacyManifest).toMatch(
      /NSPrivacyAccessedAPICategorySystemBootTime(?:(?!<\/dict>)[\s\S])*?<string>35F9\.1<\/string>/,
    );
    expect(infoPlist).toMatch(
      /<key>NSLocalNetworkUsageDescription<\/key>\s*<string>[^<\s][^<]*<\/string>/,
    );
    expect(iosPlugin).toContain('scheduleAttemptTimer');
    expect(iosPlugin).toContain('.ETIMEDOUT');
    expect(iosBridge).toContain('AiHttpPlugin()');
    expect(pbxproj).toContain('AiHttpPlugin.swift');
    expect(aiStoreSrc).not.toContain('.execute(');
  });

  it('prevents orphan-key resurrection, preserves secrets on InMemory validation failure, and keeps monotonic chat timestamps', async () => {
    const secrets = new InMemoryAiSecretStore();
    await secrets.save('openai', { origin: 'https://api.openai.com', apiKey: 'sk-orphan' });
    const mem = new InMemoryMobileAiStore(secrets);
    const opts = { localNetworkAllowed: true, localHttpSupported: false };

    // Orphan secret with no matching profile row must never be returned
    expect(await mem.getKeyForOrigin('openai', 'https://api.openai.com')).toBeNull();

    const okNorm = normalizeUpsertAiProfileInput(
      {
        presetId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        apiKey: 'sk-valid',
        consentAccepted: true,
        setActive: true,
        enableAi: true,
      },
      { ...opts, selfId: 'openai' },
    );
    expect(okNorm.ok).toBe(true);
    if (!okNorm.ok) return;
    await mem.upsertProfile('openai', okNorm.value, opts);

    // Failed upsert (origin change without new key) must NOT wipe existing secret
    const badNorm = normalizeUpsertAiProfileInput(
      { presetId: 'openai', baseUrl: 'https://other.example.com/v1', model: 'gpt-4o-mini' },
      { ...opts, selfId: 'openai' },
    );
    expect(badNorm.ok).toBe(true);
    if (!badNorm.ok) return;
    await expect(mem.upsertProfile('openai', badNorm.value, opts)).rejects.toMatchObject({
      code: 'missing_key',
    });
    expect(await mem.getKeyForOrigin('openai', 'https://api.openai.com')).toBe('sk-valid');

    // Aborted append is skipped
    const epoch = mem.getChatEpoch();
    const skipped = await mem.appendChatTurnIfEpoch(
      epoch,
      { question: 'Q', answer: 'A', profileId: 'openai', model: 'gpt-4o-mini' },
      1_700_000_000_000,
      () => true,
    );
    expect(skipped).toBeNull();

    // Aborting while resolveDraftCredentials awaits getProfile cancels immediately without hitting getKeyForOrigin
    let getKeyCalls = 0;
    let rejectProfile!: (err: Error) => void;
    const stalledStore: typeof mem = Object.assign(Object.create(Object.getPrototypeOf(mem)), mem, {
      getProfile: () => new Promise((_r, rej) => { rejectProfile = rej; }),
      getKeyForOrigin: async () => {
        getKeyCalls += 1;
        return 'sk-valid';
      },
    });
    const routes = createMobileAiRouteHandler({
      aiStore: stalledStore,
      aiTransport: { async request() { throw new Error('should not call transport'); } },
      mealStore: new InMemoryMobileMealStore(),
      platform: 'ios',
    });
    const abortCtrl = new AbortController();
    const pending = routes.handle('POST', '/api/ai/models', { profileId: 'openai' }, abortCtrl.signal);
    abortCtrl.abort();
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' });
    rejectProfile(new Error('late sqlite error'));
    await Promise.resolve();
    expect(getKeyCalls).toBe(0);

    // abortAll() also cancels while resolveDraftCredentials awaits getKeyForOrigin
    let resolveKeyEntered!: () => void;
    const keyEntered = new Promise<void>((r) => { resolveKeyEntered = r; });
    let rejectKey!: (err: Error) => void;
    const stalledKeyStore: typeof mem = Object.assign(Object.create(Object.getPrototypeOf(mem)), mem, {
      getKeyForOrigin: () => {
        resolveKeyEntered();
        return new Promise((_r, rej) => { rejectKey = rej; });
      },
    });
    const routes2 = createMobileAiRouteHandler({
      aiStore: stalledKeyStore,
      aiTransport: { async request() { throw new Error('should not call transport'); } },
      mealStore: new InMemoryMobileMealStore(),
      platform: 'ios',
    });
    const pendingKey = routes2.handle('POST', '/api/ai/models', { profileId: 'openai' });
    await keyEntered;
    routes2.abortAll();
    await expect(pendingKey).rejects.toMatchObject({ code: 'cancelled' });
    rejectKey(new Error('late keychain error'));
    await Promise.resolve();
  });
});
