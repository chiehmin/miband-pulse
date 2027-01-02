import crypto from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AI_CHAT_MAX_TOKENS,
  AI_MEAL_ESTIMATE_MAX_TOKENS,
  AI_MEAL_ESTIMATE_TIMEOUT_MS,
  type AiHttpRequest,
  type AiHttpTransport,
} from '@miband-pulse/core';
import { createServerAiHttpTransport } from '../ai/httpTransport.js';
import { createApp } from '../app.js';
import { BearerAuthManager } from '../auth/bearer.js';
import { hashPassword } from '../auth/password.js';
import type { AppConfig } from '../config.js';
import { DEFAULT_USER_ID, PulseDatabase } from '../storage/db.js';
import { SyncScheduler } from '../sync/scheduler.js';

function makeJpegDataUrl(seed = 7): string {
  const bytes = new Uint8Array(24);
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  bytes[2] = 0xff;
  bytes[3] = 0xe0;
  for (let i = 4; i < bytes.length; i++) bytes[i] = (seed + i) & 0xff;
  return `data:image/jpeg;base64,${Buffer.from(bytes).toString('base64')}`;
}

const openDbs: PulseDatabase[] = [];

function createTestEnv(opts: {
  allowAiLocalNetwork?: boolean;
  handler?: (req: AiHttpRequest) => Promise<{ status: number; text: string }>;
} = {}) {
  const key = crypto.randomBytes(32);
  const db = new PulseDatabase(':memory:', key);
  openDbs.push(db);
  const config: AppConfig = {
    port: 0,
    host: '127.0.0.1',
    dataDir: '/tmp',
    timeZone: 'Asia/Taipei',
    apiAuthPassword: '',
    apiAccessToken: '',
    appSecret: '',
    corsOrigin: '',
    syncIntervalMinutes: 0,
    allowAiLocalNetwork: opts.allowAiLocalNetwork ?? false,
  };
  const auth = new BearerAuthManager({ password: '', staticAccessToken: '', signingKey: key, db });
  const scheduler = new SyncScheduler(db, config.timeZone, 0);
  const seenRequests: AiHttpRequest[] = [];
  const aiTransport: AiHttpTransport = {
    async request(req) {
      seenRequests.push(req);
      if (opts.handler) return opts.handler(req);
      return {
        status: 200,
        text: JSON.stringify({
          choices: [{ finish_reason: 'stop', message: { content: 'Mock AI reply' } }],
        }),
      };
    },
  };
  const app = createApp({ config, db, auth, scheduler, aiTransport });
  return { app, db, auth, seenRequests };
}

afterEach(() => {
  while (openDbs.length > 0) {
    try {
      openDbs.pop()?.close();
    } catch {
      // ignore
    }
  }
});

describe('server BYOK AI routes & storage', () => {
  it('enforces encrypted origin-bound keys, consent, never leaks keys, and denies mpk_* tokens', async () => {
    const { app, db, seenRequests } = createTestEnv();

    const initState = await app.request('/api/ai/state');
    expect(initState.status).toBe(200);
    expect(await initState.json()).toMatchObject({
      enabled: false,
      activeProfileId: null,
      profiles: [],
      supported: true,
      localNetworkAllowed: false,
    });

    // Enable without consent fails
    const noConsent = await app.request('/api/ai/profiles/openai', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        presetId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        apiKey: 'sk-live-secret-1',
        consentAccepted: false,
        enableAi: true,
      }),
    });
    expect(noConsent.status).toBe(400);

    // Save with consent & enable
    const savedRes = await app.request('/api/ai/profiles/openai', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        presetId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        visionModel: 'gpt-4o-mini',
        apiKey: 'sk-live-secret-1',
        consentAccepted: true,
        setActive: true,
        enableAi: true,
      }),
    });
    expect(savedRes.status).toBe(200);
    const savedText = await savedRes.text();
    expect(savedText).not.toContain('sk-live-secret-1');
    const saved = JSON.parse(savedText);
    expect(saved.state.enabled).toBe(true);
    expect(saved.profile.hasApiKey).toBe(true);

    // Test connection with changed origin refuses to reuse stored key
    const changedOriginTest = await app.request('/api/ai/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        profileId: 'openai',
        presetId: 'openai',
        baseUrl: 'https://evil.example.com/v1',
        model: 'gpt-4o-mini',
      }),
    });
    expect(changedOriginTest.status).toBe(400);
    expect(await changedOriginTest.json()).toMatchObject({ code: 'missing_key' });
    expect(seenRequests).toHaveLength(0);

    // Personal API token (mpk_*) is rejected with 403
    const personalToken = db.users.getOrCreatePersonalApiToken(DEFAULT_USER_ID);
    const mpkRes = await app.request('/api/ai/state', {
      headers: { Authorization: `Bearer ${personalToken}` },
    });
    expect(mpkRes.status).toBe(403);

    // Local network blocked when ALLOW_AI_LOCAL_NETWORK is false
    const localBlocked = await app.request('/api/ai/profiles/ollama', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        presetId: 'ollama',
        baseUrl: 'http://localhost:11434/v1',
        model: 'llama3.2',
        allowLocalNetwork: true,
        consentAccepted: true,
      }),
    });
    expect(localBlocked.status).toBe(400);
  });

  it('maps upstream 401 to HTTP 400 so clients are not logged out, persists chat, and clears on Mi logout', async () => {
    let mode: '401' | 'ok' = '401';
    const { app } = createTestEnv({
      handler: async () =>
        mode === '401'
          ? { status: 401, text: '{"error":{"message":"Bad API key"}}' }
          : {
              status: 200,
              text: JSON.stringify({
                choices: [{ finish_reason: 'stop', message: { content: 'Recovery looks great.' } }],
              }),
            },
    });

    await app.request('/api/ai/profiles/openai', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        presetId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        apiKey: 'sk-bad',
        consentAccepted: true,
        enableAi: true,
      }),
    });

    const badTest = await app.request('/api/ai/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileId: 'openai' }),
    });
    expect(badTest.status).toBe(400);
    expect(await badTest.json()).toMatchObject({ code: 'unauthorized' });

    mode = 'ok';
    const chatRes = await app.request('/api/ai/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        question: 'How is my recovery?',
        lang: 'en',
        snapshot: { reportDate: '2027-01-02', day: { recovery: { score: 82 } } },
      }),
    });
    expect(chatRes.status).toBe(200);
    const chatBody = (await chatRes.json()) as {
      userMessage: { content: string };
      assistantMessage: { content: string };
    };
    expect(chatBody.userMessage.content).toBe('How is my recovery?');
    expect(chatBody.assistantMessage.content).toBe('Recovery looks great.');

    // Disabling AI blocks subsequent /api/ai/chat calls
    await app.request('/api/ai/state', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
    const disabledChat = await app.request('/api/ai/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'Hi', lang: 'en', snapshot: { reportDate: '2027-01-02' } }),
    });
    expect(disabledChat.status).toBe(400);

    // Mi logout clears AI chat history
    await app.request('/api/mi/logout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    const listAfter = (await (await app.request('/api/ai/chat')).json()) as { messages: unknown[] };
    expect(listAfter.messages).toHaveLength(0);
  });

  it('estimates meals from photoDataUrl and mealId, persists aiMetaJson, and clears it on photo replace', async () => {
    let nextMealMode: 'ok' | 'truncated' | 'bad_json' = 'ok';
    const { app, db, seenRequests } = createTestEnv({
      handler: async (req) => {
        if (!req.body?.includes('inlineData')) {
          return {
            status: 200,
            text: JSON.stringify({
              candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'Steady week.' }] } }],
            }),
          };
        }
        if (nextMealMode === 'truncated') {
          nextMealMode = 'ok';
          return {
            status: 200,
            text: JSON.stringify({
              candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '{"title":"Sal' }] } }],
            }),
          };
        }
        if (nextMealMode === 'bad_json') {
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
                      text: JSON.stringify({
                        title: 'Salmon Bowl',
                        mealType: 'dinner',
                        calories: 590,
                        proteinG: 39,
                        carbsG: 40,
                        fatG: 28,
                        notes: 'With avocado',
                        confidence: 'medium',
                      }),
                    },
                  ],
                },
              },
            ],
          }),
        };
      },
    });

    await app.request('/api/ai/profiles/gemini', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        presetId: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        model: 'gemini-2.5-flash',
        visionModel: null,
        apiKey: 'AIza-test',
        consentAccepted: true,
        enableAi: true,
      }),
    });

    const estRes = await app.request('/api/ai/estimate-meal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ photoDataUrl: makeJpegDataUrl(1), lang: 'en' }),
    });
    expect(estRes.status).toBe(200);
    const est = (await estRes.json()) as { estimate: { title: string; calories: number } };
    expect(est.estimate).toMatchObject({ title: 'Salmon Bowl', calories: 590 });
    expect(
      (JSON.parse(seenRequests[0].body ?? '{}') as { generationConfig: { maxOutputTokens: number } })
        .generationConfig.maxOutputTokens,
    ).toBe(AI_MEAL_ESTIMATE_MAX_TOKENS);
    expect(seenRequests[0].timeoutMs).toBeLessThanOrEqual(AI_MEAL_ESTIMATE_TIMEOUT_MS);
    expect(seenRequests[0].timeoutMs).toBeGreaterThan(60_000);

    const setLow = await app.request('/api/ai/profiles/gemini', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        presetId: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        model: 'gemini-2.5-flash',
        reasoningEffort: 'none',
      }),
    });
    expect(setLow.status).toBe(200);
    expect(((await setLow.json()) as { profile: { reasoningEffort: string } }).profile.reasoningEffort).toBe('none');

    // Omitting reasoningEffort preserves persisted setting
    const keepRes = await app.request('/api/ai/profiles/gemini', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        presetId: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        model: 'gemini-2.5-flash',
      }),
    });
    expect(((await keepRes.json()) as { profile: { reasoningEffort: string } }).profile.reasoningEffort).toBe('none');

    const chatRes = await app.request('/api/ai/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'How is my week?', lang: 'en', snapshot: { reportDate: '2027-01-02' } }),
    });
    expect(chatRes.status).toBe(200);
    expect(
      (JSON.parse(seenRequests[1].body ?? '{}') as { generationConfig: Record<string, unknown> })
        .generationConfig,
    ).toMatchObject({ maxOutputTokens: AI_CHAT_MAX_TOKENS, thinkingConfig: { thinkingBudget: 0 } });

    nextMealMode = 'truncated';
    const truncRes = await app.request('/api/ai/estimate-meal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ photoDataUrl: makeJpegDataUrl(3), lang: 'en' }),
    });
    expect(truncRes.status).toBe(502);
    expect(await truncRes.json()).toMatchObject({ code: 'truncated' });

    nextMealMode = 'bad_json';
    const badRes = await app.request('/api/ai/estimate-meal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ photoDataUrl: makeJpegDataUrl(4), lang: 'en' }),
    });
    expect(badRes.status).toBe(502);
    expect(await badRes.json()).toMatchObject({ code: 'bad_response' });

    // estimate-meal forwards persisted thinkingConfig (`none` -> budget 0); PATCH updates only reasoningEffort
    expect(
      (JSON.parse(seenRequests[2].body ?? '{}') as { generationConfig: Record<string, unknown> })
        .generationConfig.thinkingConfig,
    ).toEqual({ thinkingBudget: 0 });

    await app.request('/api/ai/state', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
    const patchRes = await app.request('/api/ai/profiles/gemini', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reasoningEffort: 'high' }),
    });
    expect(patchRes.status).toBe(200);
    const patchedBody = (await patchRes.json()) as {
      profile: { reasoningEffort: string; model: string };
      state: { enabled: boolean };
    };
    expect(patchedBody.profile).toMatchObject({ reasoningEffort: 'high', model: 'gemini-2.5-flash' });
    expect(patchedBody.state.enabled).toBe(false); // must NOT re-enable disabled AI

    // /api/ai/test omits thinkingConfig even when profile is `high`
    const testRes = await app.request('/api/ai/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileId: 'gemini' }),
    });
    expect(testRes.status).toBe(200);
    expect(
      (JSON.parse(seenRequests[seenRequests.length - 1].body ?? '{}') as { generationConfig: Record<string, unknown> })
        .generationConfig,
    ).not.toHaveProperty('thinkingConfig');

    // PATCH validation, 404, mpk_* denial, reset-to-NULL, and corrupt DB normalization
    expect((await app.request('/api/ai/profiles/missing', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reasoningEffort: 'low' }) })).status).toBe(404);
    expect((await app.request('/api/ai/profiles/gemini', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reasoningEffort: 'turbo' }) })).status).toBe(400);
    expect((await app.request('/api/ai/profiles/gemini', { method: 'PATCH', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' }, body: JSON.stringify({ reasoningEffort: 'low' }) })).status).toBe(403);
    const mpkToken = db.users.getOrCreatePersonalApiToken(DEFAULT_USER_ID);
    expect((await app.request('/api/ai/profiles/gemini', { method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mpkToken}` }, body: JSON.stringify({ reasoningEffort: 'low' }) })).status).toBe(403);

    await app.request('/api/ai/profiles/gemini', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reasoningEffort: null }),
    });
    expect((db.db.prepare('SELECT reasoning_effort FROM ai_profiles WHERE id = ?').get('gemini') as { reasoning_effort: string | null }).reasoning_effort).toBeNull();
    db.db.prepare('UPDATE ai_profiles SET reasoning_effort = ? WHERE id = ?').run('invalid', 'gemini');
    expect(db.ai.getProfile('default', 'gemini')?.reasoningEffort).toBe('auto');

    // Re-enable for the remaining mealId assertions below
    await app.request('/api/ai/state', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });

    const aiMetaJson = JSON.stringify({ model: 'gemini-2.5-flash', confidence: 'medium' });
    const createMeal = await app.request('/api/meals', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Salmon Bowl',
        calories: 590,
        photoDataUrl: makeJpegDataUrl(2),
        aiMetaJson,
      }),
    });
    expect(createMeal.status).toBe(201);
    const created = (await createMeal.json()) as { meal: { id: string; aiMetaJson: string | null } };
    expect(created.meal.aiMetaJson).toBe(aiMetaJson);

    // Estimate by stored mealId
    const estById = await app.request('/api/ai/estimate-meal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mealId: created.meal.id, lang: 'en' }),
    });
    expect(estById.status).toBe(200);

    // Replacing photo without aiMetaJson clears stale AI metadata
    const updateMeal = await app.request(`/api/meals/${created.meal.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ photoDataUrl: makeJpegDataUrl(9) }),
    });
    expect(updateMeal.status).toBe(200);
    const updated = (await updateMeal.json()) as { meal: { aiMetaJson: string | null } };
    expect(updated.meal.aiMetaJson).toBeNull();
  });

  it('enforces per-user 30 req/min rate limit and allows local endpoints when opted in', async () => {
    const { app } = createTestEnv({ allowAiLocalNetwork: true });
    const ollama = await app.request('/api/ai/profiles/ollama', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        presetId: 'ollama',
        baseUrl: 'http://localhost:11434/v1',
        model: 'llama3.2',
        allowLocalNetwork: true,
        consentAccepted: true,
        enableAi: true,
      }),
    });
    expect(ollama.status).toBe(200);

    let lastStatus = 200;
    for (let i = 0; i < 31; i++) {
      const r = await app.request('/api/ai/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profileId: 'ollama' }),
      });
      lastStatus = r.status;
    }
    expect(lastStatus).toBe(429);
  });

  it('isolates AI profiles and chat per user and cleans up on user deletion', async () => {
    const { app, db, auth } = createTestEnv();
    const adminHash = hashPassword('admin-pass-123');
    const bobHash = hashPassword('bob-pass-123');
    const admin = db.users.updateUser(DEFAULT_USER_ID, { passwordHash: adminHash })!;
    const bob = db.users.createUser({
      username: 'bob',
      displayName: 'Bob',
      passwordHash: bobHash,
      role: 'member',
    });
    const adminToken = auth.issueSessionToken({ ...admin, passwordHash: adminHash }).token;
    const bobToken = auth.issueSessionToken({ ...bob, passwordHash: bobHash }).token;

    await app.request('/api/ai/profiles/openai', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${bobToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        presetId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        apiKey: 'sk-bob-secret',
        consentAccepted: true,
        enableAi: true,
      }),
    });
    await app.request('/api/ai/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${bobToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'Bob private', lang: 'en', snapshot: { reportDate: '2027-01-02' } }),
    });

    const adminState = (await (
      await app.request('/api/ai/state', { headers: { Authorization: `Bearer ${adminToken}` } })
    ).json()) as { profiles: unknown[] };
    expect(adminState.profiles).toHaveLength(0);
    const adminChat = (await (
      await app.request('/api/ai/chat', { headers: { Authorization: `Bearer ${adminToken}` } })
    ).json()) as { messages: unknown[] };
    expect(adminChat.messages).toHaveLength(0);

    db.users.deleteUser(bob.id);
    expect(db.ai.getState(bob.id, { localNetworkAllowed: false, localHttpSupported: false }).profiles).toHaveLength(0);
    expect(db.ai.listChatMessages(bob.id)).toHaveLength(0);
  });

  it('revokes consent on consentAccepted: false, clears stale ai_enabled, and emits monotonic chat timestamps', async () => {
    const { app, db } = createTestEnv();
    await app.request('/api/ai/profiles/openai', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        presetId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        apiKey: 'sk-1',
        consentAccepted: true,
        setActive: true,
        enableAi: true,
      }),
    });

    // Revoke consent -> consentedAt cleared & enabled becomes false
    const revokedRes = await app.request('/api/ai/profiles/openai', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        presetId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        consentAccepted: false,
      }),
    });
    expect(revokedRes.status).toBe(200);
    const revoked = (await revokedRes.json()) as {
      profile: { consentedAt: number | null };
      state: { enabled: boolean };
    };
    expect(revoked.profile.consentedAt).toBeNull();
    expect(revoked.state.enabled).toBe(false);

    // Re-granting consent without enableAi does NOT silently re-enable stale ai_enabled
    const regrantRes = await app.request('/api/ai/profiles/openai', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        presetId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        consentAccepted: true,
      }),
    });
    const regrant = (await regrantRes.json()) as { state: { enabled: boolean } };
    expect(regrant.state.enabled).toBe(false);

    // Missing key returns structured `code: 'missing_key'`
    const missingKey = await app.request('/api/ai/profiles/deepseek', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        presetId: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-chat',
      }),
    });
    expect(missingKey.status).toBe(400);
    expect(await missingKey.json()).toMatchObject({ code: 'missing_key' });

    // Same-millisecond chat turns receive strictly monotonic timestamps (no interleaving)
    const epoch = db.ai.getChatEpoch(DEFAULT_USER_ID);
    const t1 = db.ai.appendChatTurnIfEpoch(
      DEFAULT_USER_ID,
      epoch,
      { question: 'Q1', answer: 'A1', profileId: 'openai', model: 'gpt-4o-mini' },
      1_700_000_000_000,
    )!;
    const t2 = db.ai.appendChatTurnIfEpoch(
      DEFAULT_USER_ID,
      epoch,
      { question: 'Q2', answer: 'A2', profileId: 'openai', model: 'gpt-4o-mini' },
      1_700_000_000_000,
    )!;
    expect(t2.userMessage.createdAt).toBeGreaterThan(t1.assistantMessage.createdAt);
    expect(db.ai.listChatMessages(DEFAULT_USER_ID).map((m) => m.content)).toEqual([
      'Q1',
      'A1',
      'Q2',
      'A2',
    ]);
  });

  it('rejects private IP literals upfront and handles non-loopback HTTP in createServerAiHttpTransport', async () => {
    const transport = createServerAiHttpTransport();
    await expect(
      transport.request({
        url: 'https://127.0.0.1/v1/models',
        method: 'GET',
        headers: {},
        timeoutMs: 2000,
        allowLocalNetwork: false,
      }),
    ).rejects.toMatchObject({ code: 'invalid_url' });

    await expect(
      transport.request({
        url: 'http://192.168.1.5:11434/v1/models',
        method: 'GET',
        headers: {},
        timeoutMs: 2000,
        allowLocalNetwork: true,
      }),
    ).rejects.toMatchObject({ code: 'invalid_url' });
  });
});
