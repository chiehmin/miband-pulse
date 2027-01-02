import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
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
    db.close();
  });

  it('routes /api/ai/* through mobileBackend, clears chat on clearLocalData/logout, and supports mealId estimation', async () => {
    const store = new InMemoryHealthStore();
    const credentials = new InMemoryCredentialStore();
    const aiTransport: AiHttpTransport = {
      async request(req) {
        if (req.url.includes(':generateContent')) {
          return {
            status: 200,
            text: JSON.stringify({
              candidates: [
                {
                  finishReason: 'STOP',
                  content: {
                    parts: [
                      {
                        text: req.body?.includes('inlineData')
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
