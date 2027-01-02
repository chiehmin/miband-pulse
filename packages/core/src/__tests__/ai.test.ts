import { describe, expect, it, vi } from 'vitest';
import {
  AI_CHAT_MAX_TOKENS,
  AI_MAX_RETRY_TOKENS,
  adaptMaxTokensLimit,
  AiClient,
  AiError,
  buildDialectChatRequest,
  buildDialectModelsRequest,
  buildHealthChatSystemPrompt,
  createInitialThinkingConfig,
  extractProviderErrorMessage,
  isPrivateOrReservedIp,
  normalizeAiProfileId,
  normalizeUpsertAiProfileInput,
  parseDialectChatResponse,
  parseDialectModelsResponse,
  parseMealEstimateResponse,
  resolveActiveVisionTarget,
  scrubAiSecrets,
  stripThinkBlocks,
  validateAiBaseUrl,
  type AiHttpTransport,
  type AiProfile,
} from '../ai/index.js';

function makeProfile(overrides: Partial<AiProfile> = {}): AiProfile {
  return {
    id: 'gemini',
    name: 'Gemini',
    presetId: 'gemini',
    dialect: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    origin: 'https://generativelanguage.googleapis.com',
    model: 'gemini-2.5-flash',
    visionModel: 'gemini-2.5-flash',
    visionProfileId: null,
    reasoningEffort: 'auto',
    allowLocalNetwork: false,
    requiresApiKey: true,
    hasApiKey: true,
    keyOrigin: 'https://generativelanguage.googleapis.com',
    consentedAt: 1_700_000_000,
    consentedOrigin: 'https://generativelanguage.googleapis.com',
    createdAt: 1_700_000_000,
    updatedAt: 1_700_000_000,
    ...overrides,
  };
}

describe('core AI URL validation, SSRF IP classifier, and secret scrubbing', () => {
  it('validates profile IDs safely', () => {
    expect(normalizeAiProfileId('Gemini-2_Pro')).toBe('gemini-2_pro');
    expect(normalizeAiProfileId('../etc')).toBeNull();
    expect(normalizeAiProfileId('')).toBeNull();
    expect(normalizeAiProfileId('-bad')).toBeNull();
  });

  it('rejects userinfo, query strings, fragments, non-HTTPS, and ungated local URLs', () => {
    expect(validateAiBaseUrl('https://user:pass@api.openai.com/v1').ok).toBe(false);
    expect(validateAiBaseUrl('https://api.openai.com/v1?key=abc').ok).toBe(false);
    expect(validateAiBaseUrl('https://api.openai.com/v1#frag').ok).toBe(false);
    expect(validateAiBaseUrl('http://api.openai.com/v1').ok).toBe(false);
    expect(validateAiBaseUrl('javascript:alert(1)').ok).toBe(false);
    expect(validateAiBaseUrl('https://127.0.0.1:11434/v1').ok).toBe(false);
    expect(validateAiBaseUrl('http://localhost:11434/v1').ok).toBe(false);
    expect(
      validateAiBaseUrl('http://localhost:11434/v1', {
        allowLocalNetwork: true,
        allowLocalHttp: false,
      }).ok,
    ).toBe(false);
    expect(
      validateAiBaseUrl('http://192.168.1.50:11434/v1', {
        allowLocalNetwork: true,
        allowLocalHttp: true,
      }).ok,
    ).toBe(false);

    const okLoopback = validateAiBaseUrl('http://localhost:11434/v1/', {
      allowLocalNetwork: true,
      allowLocalHttp: true,
    });
    expect(okLoopback).toMatchObject({
      ok: true,
      normalized: 'http://localhost:11434/v1',
      origin: 'http://localhost:11434',
    });

    const okLanHttps = validateAiBaseUrl('https://192.168.1.50:8443/v1', {
      allowLocalNetwork: true,
      allowLocalHttp: false,
    });
    expect(okLanHttps.ok).toBe(true);
  });

  it('classifies private/reserved IPv4 and IPv6 addresses including mapped, NAT64, 6to4, ULA, and link-local', () => {
    for (const ip of [
      '0.0.0.0',
      '10.0.0.1',
      '100.64.0.1',
      '127.0.0.1',
      '169.254.169.254',
      '172.16.0.1',
      '192.168.1.1',
      '224.0.0.1',
      '::1',
      '::',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
      '::10.0.0.1',
      '64:ff9b::10.0.0.1',
      '64:ff9b:1::1',
      '2002:c0a8:0101::1',
      '2001:0000:4136:e378:8000:63bf:3fff:fdd2',
      '2001:2::1',
      '2001:10::1',
      '2001:20::1',
      '::ffff:0:127.0.0.1',
      '192.88.99.1',
      '100::1',
      'fc00::1',
      'fd12:3456::1',
      'fe80::1',
      'ff02::1',
      '[::ffff:127.0.0.1]',
    ]) {
      expect(isPrivateOrReservedIp(ip), ip).toBe(true);
    }

    for (const ip of ['8.8.8.8', '1.1.1.1', '142.250.72.14', '2606:4700:4700::1111']) {
      expect(isPrivateOrReservedIp(ip), ip).toBe(false);
    }
  });

  it('scrubs API keys, URL-encoded keys, and bearer tokens including on HTTP 200 error responses', async () => {
    const cleaned = scrubAiSecrets(
      'Invalid key custom+secret/123 and custom%2Bsecret%2F123 with Authorization: Bearer tok-xyz-999',
      ['custom+secret/123'],
    );
    expect(cleaned).not.toContain('custom+secret/123');
    expect(cleaned).not.toContain('custom%2Bsecret%2F123');
    expect(cleaned).not.toContain('tok-xyz-999');

    const client = new AiClient({
      async request() {
        return {
          status: 200,
          text: JSON.stringify({ error: { message: 'Rejected key my-raw-custom-key-999' } }),
        };
      },
    });
    await expect(
      client.generate({
        dialect: 'openai-chat',
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'my-raw-custom-key-999',
        requiresApiKey: true,
        model: 'm1',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof AiError && !err.message.includes('my-raw-custom-key-999'),
    );
  });
});

describe('core AI dialects (openai-chat, anthropic, gemini)', () => {
  it('builds openai-chat, anthropic, and gemini requests with proper auth headers (never ?key=)', () => {
    const openAi = buildDialectChatRequest({
      dialect: 'openai-chat',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test-1',
      model: 'gpt-4o-mini',
      system: 'Be concise.',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', mimeType: 'image/jpeg', base64: 'AAAA' },
            { type: 'text', text: 'What is this?' },
          ],
        },
      ],
      maxTokens: 200,
      temperature: 0.2,
    });
    expect(openAi.url).toBe('https://api.openai.com/v1/chat/completions');
    expect(openAi.headers.Authorization).toBe('Bearer sk-test-1');
    expect(openAi.body).toContain('data:image/jpeg;base64,AAAA');

    const anthropic = buildDialectChatRequest({
      dialect: 'anthropic',
      baseUrl: 'https://api.anthropic.com/v1',
      apiKey: 'sk-ant-1',
      model: 'claude-sonnet-4-5',
      system: 'Be concise.',
      messages: [{ role: 'user', content: 'Hi' }],
      maxTokens: 200,
      temperature: 0.3,
    });
    expect(anthropic.url).toBe('https://api.anthropic.com/v1/messages');
    expect(anthropic.headers['x-api-key']).toBe('sk-ant-1');
    expect(anthropic.headers['anthropic-version']).toBe('2023-06-01');
    expect(JSON.parse(anthropic.body!)).toMatchObject({ system: 'Be concise.' });

    const gemini = buildDialectChatRequest({
      dialect: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: 'AIza-secret-key',
      model: 'gemini-2.5-flash',
      system: 'Be concise.',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', mimeType: 'image/jpeg', base64: 'BBBB' },
            { type: 'text', text: 'Analyze' },
          ],
        },
      ],
      maxTokens: 300,
      temperature: 0.2,
      responseFormat: { type: 'json', geminiSchema: { type: 'OBJECT' } },
    });
    expect(gemini.url).not.toContain('key=');
    expect(gemini.url).toContain('/models/gemini-2.5-flash:generateContent');
    expect(gemini.headers['x-goog-api-key']).toBe('AIza-secret-key');
    expect(JSON.parse(gemini.body!)).toMatchObject({
      systemInstruction: { parts: [{ text: 'Be concise.' }] },
    });

    const gemModels = buildDialectModelsRequest(
      'gemini',
      'https://generativelanguage.googleapis.com/v1beta',
      'AIza-secret-key',
    );
    expect(gemModels.url).not.toContain('key=');
    expect(gemModels.headers['x-goog-api-key']).toBe('AIza-secret-key');
    expect(
      parseDialectModelsResponse('gemini', {
        models: [
          { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
        ],
      }),
    ).toEqual(['gemini-2.5-flash']);
  });

  it('strips think blocks, refuses silent reasoning_content fallback, and validates shape on allowEmptyResponse', () => {
    expect(stripThinkBlocks('<think>secret chain</think>Final answer')).toBe('Final answer');
    expect(stripThinkBlocks('<think>truncated chain')).toBe('');

    expect(() =>
      parseDialectChatResponse('openai-chat', {
        choices: [
          {
            finish_reason: 'length',
            message: { content: '', reasoning_content: 'internal only' },
          },
        ],
      }),
    ).toThrow(AiError);

    expect(() =>
      parseDialectChatResponse('openai-chat', {}, { allowEmptyResponse: true }),
    ).toThrow(AiError);
    expect(() =>
      parseDialectChatResponse('openai-chat', { choices: [{}] }, { allowEmptyResponse: true }),
    ).toThrow(AiError);

    // Accepts `"error": null` alongside valid choices, and classifies empty `length` without reasoning_content as `truncated`
    expect(
      parseDialectChatResponse('openai-chat', {
        error: null,
        choices: [{ finish_reason: 'stop', message: { content: 'Valid' } }],
      }),
    ).toEqual({ text: 'Valid', finishReason: 'stop' });

    expect(() =>
      parseDialectChatResponse('openai-chat', {
        choices: [{ finish_reason: 'length', message: { content: '<think>unclosed' } }],
      }),
    ).toThrow(expect.objectContaining({ code: 'truncated' }));

    expect(() =>
      parseDialectChatResponse('gemini', {
        promptFeedback: { blockReason: 'SAFETY' },
      }),
    ).toThrow(/Blocked|SAFETY/i);

    const gemOk = parseDialectChatResponse('gemini', {
      candidates: [
        {
          finishReason: 'STOP',
          content: {
            parts: [
              { thought: true, text: 'hidden' },
              { text: 'Visible reply' },
            ],
          },
        },
      ],
    });
    expect(gemOk).toEqual({ text: 'Visible reply', finishReason: 'stop' });

    const antOk = parseDialectChatResponse('anthropic', {
      stop_reason: 'end_turn',
      content: [
        { type: 'thinking', thinking: 'hidden' },
        { type: 'text', text: 'Claude reply' },
      ],
    });
    expect(antOk).toEqual({ text: 'Claude reply', finishReason: 'stop' });
  });

  it('adapts OpenAI max_tokens -> max_completion_tokens strictly on HTTP 400/422 and stops on 500', async () => {
    const calls: string[] = [];
    const transport: AiHttpTransport = {
      async request(req) {
        calls.push(req.body ?? '');
        if (calls.length === 1) {
          return {
            status: 400,
            text: JSON.stringify({
              error: { message: 'Unsupported parameter: max_tokens. Use max_completion_tokens.' },
            }),
          };
        }
        return {
          status: 200,
          text: JSON.stringify({
            choices: [{ finish_reason: 'stop', message: { content: 'OK' } }],
          }),
        };
      },
    };
    const client = new AiClient(transport);
    const out = await client.generate({
      dialect: 'openai-chat',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test',
      requiresApiKey: true,
      model: 'o3-mini',
      messages: [{ role: 'user', content: 'ping' }],
      maxTokens: 100,
      temperature: 0.4,
    });
    expect(out.text).toBe('OK');
    expect(calls).toHaveLength(2);
    expect(JSON.parse(calls[1])).toHaveProperty('max_completion_tokens');
    expect(JSON.parse(calls[1])).not.toHaveProperty('max_tokens');

    let serverCalls = 0;
    const client500 = new AiClient({
      async request() {
        serverCalls += 1;
        return { status: 500, text: '{"error":{"message":"max_tokens boom"}}' };
      },
    });
    await expect(
      client500.generate({
        dialect: 'openai-chat',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-test',
        requiresApiKey: true,
        model: 'gpt-4o-mini',
        messages: [{ role: 'user', content: 'ping' }],
        maxTokens: 100,
        temperature: 0.4,
      }),
    ).rejects.toMatchObject({ code: 'server' });
    expect(serverCalls).toBe(1);
  });
});

describe('core AI meal estimate parsing and profile validation', () => {
  it('parses fenced JSON meal estimate and clamps numbers', () => {
    const est = parseMealEstimateResponse(
      '```json\n{"title":"Chicken Bento","mealType":"lunch","calories":640.4,"proteinG":45.25,"carbsG":60,"fatG":-5,"notes":"Grilled","confidence":"high"}\n```',
      { model: 'gemini-2.5-flash', presetId: 'gemini', nowSec: 1_700_000_000 },
    );
    expect(est).toMatchObject({
      title: 'Chicken Bento',
      mealType: 'lunch',
      calories: 640,
      proteinG: 45.3,
      carbsG: 60,
      fatG: null,
      confidence: 'high',
      model: 'gemini-2.5-flash',
    });
    expect(
      parseMealEstimateResponse('not json', {
        model: 'gemini-2.5-flash',
        presetId: 'gemini',
        nowSec: 1_700_000_000,
      }),
    ).toBeNull();
    // Trailing prose with `}` still parses the first balanced JSON object
    expect(
      parseMealEstimateResponse(
        'Here is the result: {"title":"Toast","calories":null,"confidence":"low"} {note}',
        { model: 'gemini-2.5-flash', presetId: 'gemini', nowSec: 1_700_000_000 },
      ),
    ).toMatchObject({ title: 'Toast', calories: null });
  });

  it('rejects CRLF/control chars in apiKey and preserves tri-state consentAccepted', () => {
    const crlf = normalizeUpsertAiProfileInput(
      {
        presetId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        apiKey: 'sk-abc\r\nX-Injected: 1',
      },
      { localNetworkAllowed: false, localHttpSupported: false, selfId: 'openai' },
    );
    expect(crlf.ok).toBe(false);

    const omitted = normalizeUpsertAiProfileInput(
      { presetId: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
      { localNetworkAllowed: false, localHttpSupported: false, selfId: 'openai' },
    );
    expect(omitted.ok && omitted.value.consentAccepted).toBeUndefined();

    const revoked = normalizeUpsertAiProfileInput(
      {
        presetId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        consentAccepted: false,
      },
      { localNetworkAllowed: false, localHttpSupported: false, selfId: 'openai' },
    );
    expect(revoked.ok && revoked.value.consentAccepted).toBe(false);
  });

  it('normalizes profile input, resolves single-model vision target, and sorts/caps model lists', async () => {
    const bad = normalizeUpsertAiProfileInput(
      {
        presetId: 'gemini',
        dialect: 'openai-chat',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        model: 'gemini-2.5-flash',
      },
      { localNetworkAllowed: false, localHttpSupported: false, selfId: 'gemini' },
    );
    expect(bad.ok).toBe(false);

    const deepseek = makeProfile({
      id: 'deepseek',
      presetId: 'deepseek',
      dialect: 'openai-chat',
      baseUrl: 'https://api.deepseek.com/v1',
      origin: 'https://api.deepseek.com',
      keyOrigin: 'https://api.deepseek.com',
      consentedOrigin: 'https://api.deepseek.com',
      model: 'deepseek-chat',
      visionModel: 'legacy-vision-model',
      visionProfileId: 'gemini',
    });
    const gemini = makeProfile({
      id: 'gemini',
      model: 'gemini-2.5-flash',
      visionModel: 'legacy-other',
    });
    // Always uses the active profile's single configured model (ignores legacy split-vision fields)
    expect(resolveActiveVisionTarget([deepseek, gemini], 'deepseek')).toMatchObject({
      profile: { id: 'deepseek' },
      model: 'deepseek-chat',
    });
    expect(resolveActiveVisionTarget([deepseek, gemini], 'gemini')).toMatchObject({
      profile: { id: 'gemini' },
      model: 'gemini-2.5-flash',
    });

    // Unconsented, empty-model, missing-key, unknown, and null active profiles return null
    const unconsentedGemini = makeProfile({
      id: 'gemini',
      consentedAt: null,
      consentedOrigin: null,
      visionProfileId: 'deepseek',
    });
    expect(resolveActiveVisionTarget([unconsentedGemini, deepseek], 'gemini')).toBeNull();
    expect(resolveActiveVisionTarget([makeProfile({ model: '   ' })], 'gemini')).toBeNull();
    expect(
      resolveActiveVisionTarget([makeProfile({ hasApiKey: false, keyOrigin: null })], 'gemini'),
    ).toBeNull();
    expect(
      resolveActiveVisionTarget([makeProfile({ keyOrigin: 'https://other.example.com' })], 'gemini'),
    ).toBeNull();
    expect(resolveActiveVisionTarget([deepseek], 'missing')).toBeNull();
    expect(resolveActiveVisionTarget([deepseek], null)).toBeNull();

    // OpenRouter appends ?sort=top-weekly, other OpenAI-compatible hosts do not
    const orReq = buildDialectModelsRequest(
      'openai-chat',
      'https://openrouter.ai/api/v1',
      'sk-or-1',
    );
    expect(orReq.url).toBe('https://openrouter.ai/api/v1/models?sort=top-weekly');
    const orPlain = buildDialectModelsRequest(
      'openai-chat',
      'https://openrouter.ai/api/v1',
      'sk-or-1',
      { sort: 'default' },
    );
    expect(orPlain.url).toBe('https://openrouter.ai/api/v1/models');
    const oaReq = buildDialectModelsRequest('openai-chat', 'https://api.openai.com/v1', 'sk-1');
    expect(oaReq.url).toBe('https://api.openai.com/v1/models');

    // parseDialectModelsResponse caps at 1000 (not 500) and sorts by `created` desc unless preserved
    const many600 = Array.from({ length: 600 }, (_, i) => ({ id: `m-${i}` }));
    expect(parseDialectModelsResponse('openai-chat', { data: many600 })).toHaveLength(600);
    const many1050 = Array.from({ length: 1050 }, (_, i) => ({ id: `m-${i}`, created: i }));
    const parsed1050 = parseDialectModelsResponse('openai-chat', { data: many1050 });
    expect(parsed1050).toHaveLength(1000);
    expect(parsed1050[0]).toBe('m-1049');
    expect(
      parseDialectModelsResponse('openai-chat', { data: many1050 }, { preserveOrder: true })[0],
    ).toBe('m-0');

    // AiClient.listModelsWithMeta preserves OpenRouter popularity order on 200 and reports sortOrder
    const popClient = new AiClient({
      async request(req) {
        expect(req.url).toBe('https://openrouter.ai/api/v1/models?sort=top-weekly');
        return {
          status: 200,
          text: JSON.stringify({
            data: [
              { id: 'older-but-popular', created: 100 },
              { id: 'newer-less-popular', created: 999 },
            ],
          }),
        };
      },
    });
    expect(
      await popClient.listModelsWithMeta({
        dialect: 'openai-chat',
        baseUrl: 'https://openrouter.ai/api/v1',
        apiKey: 'sk-or-1',
        requiresApiKey: true,
      }),
    ).toEqual({
      models: ['older-but-popular', 'newer-less-popular'],
      sortOrder: 'popularity',
    });

    // AiClient.listModelsWithMeta retries OpenRouter without ?sort=top-weekly on HTTP 400 and subtracts elapsed budget
    const seenUrls: string[] = [];
    const seenTimeouts: number[] = [];
    let fbNow = 50_000;
    const fbNowSpy = vi.spyOn(Date, 'now').mockImplementation(() => fbNow);
    let fbRes: { models: string[]; sortOrder: 'popularity' | 'default' };
    try {
      const fallbackClient = new AiClient({
        async request(req) {
          seenUrls.push(req.url);
          seenTimeouts.push(req.timeoutMs);
          if (req.url.includes('sort=top-weekly')) {
            fbNow += 3_000;
            return { status: 400, text: JSON.stringify({ error: { message: 'unsupported sort' } }) };
          }
          return {
            status: 200,
            text: JSON.stringify({
              data: [
                { id: 'older', created: 100 },
                { id: 'newer', created: 200 },
              ],
            }),
          };
        },
      });
      fbRes = await fallbackClient.listModelsWithMeta({
        dialect: 'openai-chat',
        baseUrl: 'https://openrouter.ai/api/v1',
        apiKey: 'sk-or-1',
        requiresApiKey: true,
        timeoutMs: 10_000,
      });
    } finally {
      fbNowSpy.mockRestore();
    }
    expect(seenUrls).toEqual([
      'https://openrouter.ai/api/v1/models?sort=top-weekly',
      'https://openrouter.ai/api/v1/models',
    ]);
    expect(seenTimeouts).toEqual([10_000, 7_000]);
    expect(fbRes).toEqual({ models: ['newer', 'older'], sortOrder: 'default' });

    // Exhausted deadline before HTTP 400 fallback throws timeout without making a second request
    let fakeNow = 100_000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => fakeNow);
    let calls = 0;
    try {
      const slowClient = new AiClient({
        async request() {
          calls += 1;
          fakeNow += 9_500;
          return { status: 400, text: '{}' };
        },
      });
      await expect(
        slowClient.listModelsWithMeta({
          dialect: 'openai-chat',
          baseUrl: 'https://openrouter.ai/api/v1',
          apiKey: 'sk-or-1',
          requiresApiKey: true,
          timeoutMs: 10_000,
        }),
      ).rejects.toMatchObject({ code: 'timeout' });
      expect(calls).toBe(1);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('defaults chat maxTokens to AI_CHAT_MAX_TOKENS and guides prompt to reuse windowSummary', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const client = new AiClient({
      async request(req) {
        bodies.push(JSON.parse(req.body ?? '{}') as Record<string, unknown>);
        return {
          status: 200,
          text: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'Done' } }] }),
        };
      },
    });
    const res = await client.generate({
      dialect: 'openai-chat',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: 'sk-or-1',
      requiresApiKey: true,
      model: 'deepseek/deepseek-v4.1-flash-1214',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(res.text).toBe('Done');
    expect(bodies[0].max_tokens).toBe(AI_CHAT_MAX_TOKENS);
    expect(bodies[0]).not.toHaveProperty('reasoning');
    expect(buildHealthChatSystemPrompt('zh-TW', '{}')).toContain('trends.windowSummary');
  });

  it('retries once on empty reasoning-budget truncation (with OpenRouter low effort + strip fallback)', async () => {
    // OpenRouter: 8192 truncated -> 16384 + reasoning.effort=low -> 400 unsupported effort -> 16384 without reasoning -> OK
    const orBodies: Array<Record<string, unknown>> = [];
    const orClient = new AiClient({
      async request(req) {
        const body = JSON.parse(req.body ?? '{}') as Record<string, unknown>;
        orBodies.push(body);
        if (orBodies.length === 1) {
          return {
            status: 200,
            text: JSON.stringify({
              choices: [{ finish_reason: 'length', message: { content: null, reasoning: 'thinking...' } }],
            }),
          };
        }
        if (orBodies.length === 2) {
          return {
            status: 400,
            text: JSON.stringify({ error: { message: 'Unsupported reasoning effort: low' } }),
          };
        }
        return {
          status: 200,
          text: JSON.stringify({
            choices: [{ finish_reason: 'stop', message: { content: 'Recovered reply' } }],
          }),
        };
      },
    });
    const orRes = await orClient.generate({
      dialect: 'openai-chat',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: 'sk-or-1',
      requiresApiKey: true,
      model: 'deepseek/deepseek-v4-flash',
      messages: [{ role: 'user', content: '30d summary' }],
    });
    expect(orRes.text).toBe('Recovered reply');
    expect(orBodies).toHaveLength(3);
    expect(orBodies[0].max_tokens).toBe(AI_CHAT_MAX_TOKENS);
    expect(orBodies[0]).not.toHaveProperty('reasoning');
    expect(orBodies[1].max_tokens).toBe(AI_MAX_RETRY_TOKENS);
    expect(orBodies[1].reasoning).toEqual({ effort: 'low' });
    expect(orBodies[2].max_tokens).toBe(AI_MAX_RETRY_TOKENS);
    expect(orBodies[2]).not.toHaveProperty('reasoning');

    // Non-OpenRouter: retries once with doubled maxTokens and never attaches `reasoning`
    const dsBodies: Array<Record<string, unknown>> = [];
    const dsClient = new AiClient({
      async request(req) {
        dsBodies.push(JSON.parse(req.body ?? '{}') as Record<string, unknown>);
        return {
          status: 200,
          text: JSON.stringify({
            choices: [{ finish_reason: 'length', message: { content: '' } }],
          }),
        };
      },
    });
    await expect(
      dsClient.generate({
        dialect: 'openai-chat',
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: 'sk-ds-1',
        requiresApiKey: true,
        model: 'deepseek-reasoner',
        messages: [{ role: 'user', content: 'summary' }],
      }),
    ).rejects.toMatchObject({ code: 'truncated' });
    expect(dsBodies).toHaveLength(2);
    expect(dsBodies[1].max_tokens).toBe(AI_MAX_RETRY_TOKENS);
    expect(dsBodies[1]).not.toHaveProperty('reasoning');

    // Explicit maxTokens above AI_MAX_RETRY_TOKENS is never downgraded on truncated retry
    let bigCalls = 0;
    const bigClient = new AiClient({
      async request() {
        bigCalls += 1;
        return {
          status: 200,
          text: JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: '' } }] }),
        };
      },
    });
    await expect(
      bigClient.generate({
        dialect: 'openai-chat',
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: 'sk-ds-1',
        requiresApiKey: true,
        model: 'deepseek-reasoner',
        messages: [{ role: 'user', content: 'summary' }],
        maxTokens: 32_768,
      }),
    ).rejects.toMatchObject({ code: 'truncated' });
    expect(bigCalls).toBe(1);

    // Post-truncated upward retry hitting ceiling equal to Attempt 1 throws original truncated without duplicate call
    const seenCeiling: number[] = [];
    const ceilClient = new AiClient({
      async request(req) {
        const body = JSON.parse(req.body ?? '{}') as { max_tokens: number };
        seenCeiling.push(body.max_tokens);
        if (seenCeiling.length === 1) {
          return {
            status: 200,
            text: JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: '' } }] }),
          };
        }
        return {
          status: 400,
          text: JSON.stringify({
            error: { message: 'Invalid max_tokens value, the valid range of max_tokens is [1, 8192]' },
          }),
        };
      },
    });
    await expect(
      ceilClient.generate({
        dialect: 'openai-chat',
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: 'sk-ds-1',
        requiresApiKey: true,
        model: 'deepseek-chat',
        messages: [{ role: 'user', content: 'summary' }],
      }),
    ).rejects.toMatchObject({ code: 'truncated' });
    expect(seenCeiling).toEqual([AI_CHAT_MAX_TOKENS, AI_MAX_RETRY_TOKENS]);

    // Tight remaining deadline (<10s) skips truncated retry; testConnection (allowEmptyResponse) never retries
    let fakeNow = 50_000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => fakeNow);
    let tightCalls = 0;
    try {
      const tightClient = new AiClient({
        async request() {
          tightCalls += 1;
          fakeNow += 25_000;
          return {
            status: 200,
            text: JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: '' } }] }),
          };
        },
      });
      await expect(
        tightClient.generate({
          dialect: 'openai-chat',
          baseUrl: 'https://openrouter.ai/api/v1',
          apiKey: 'sk-or-1',
          requiresApiKey: true,
          model: 'deepseek/deepseek-v4.1-flash-1214',
          messages: [{ role: 'user', content: 'hi' }],
          timeoutMs: 30_000,
        }),
      ).rejects.toMatchObject({ code: 'truncated' });
      expect(tightCalls).toBe(1);
    } finally {
      nowSpy.mockRestore();
    }

    let testCalls = 0;
    const testClient = new AiClient({
      async request() {
        testCalls += 1;
        return {
          status: 200,
          text: JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: '' } }] }),
        };
      },
    });
    await testClient.testConnection({
      dialect: 'openai-chat',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: 'sk-or-1',
      requiresApiKey: true,
      model: 'deepseek/deepseek-v4.1-flash-1214',
    });
    expect(testCalls).toBe(1);
  });

  it('adapts max_tokens ceilings across 400/422 and OpenRouter HTTP 402 safely', () => {
    expect(
      adaptMaxTokensLimit(
        new AiError('bad_request', 'max_tokens: 8192 > 4096, which is the maximum allowed', 400),
        8192,
      ),
    ).toBe(4096);
    expect(
      adaptMaxTokensLimit(
        new AiError('bad_request', 'Invalid max_tokens value, the valid range of max_tokens is [1, 8192]', 400),
        16_384,
      ),
    ).toBe(8192);
    expect(
      adaptMaxTokensLimit(
        new AiError('bad_request', 'max_tokens is too large: 8192. Supports at most 4096 completion tokens.', 400),
        8192,
      ),
    ).toBe(4096);
    expect(
      adaptMaxTokensLimit(
        new AiError('bad_request', 'generation_config.max_output_tokens exceeds maximum of 2048', 422),
        8192,
      ),
    ).toBe(2048);
    expect(
      adaptMaxTokensLimit(
        new AiError('bad_request', 'max_tokens must be between 1 and 4096', 400),
        8192,
      ),
    ).toBe(4096);
    expect(
      adaptMaxTokensLimit(
        new AiError('bad_request', 'max_tokens: maximum allowed is 3000', 400),
        8192,
      ),
    ).toBe(3000);
    expect(
      adaptMaxTokensLimit(
        new AiError('bad_request', 'Maximum output tokens exceeded: 4096', 400),
        8192,
      ),
    ).toBe(4096);
    expect(
      adaptMaxTokensLimit(
        new AiError('bad_request', 'max_tokens must be less than 4096', 400),
        8192,
      ),
    ).toBe(4095);
    expect(
      adaptMaxTokensLimit(
        new AiError('bad_request', 'max_tokens: 8,192 > 4,096', 400),
        8192,
      ),
    ).toBe(4096);
    expect(
      adaptMaxTokensLimit(
        new AiError('bad_request', 'max_tokens must be <= 256,000', 400),
        8192,
      ),
    ).toBeNull();
    expect(
      adaptMaxTokensLimit(new AiError('bad_request', 'max_tokens: 8192 > 128', 400), 8192),
    ).toBeNull();
    expect(
      adaptMaxTokensLimit(new AiError('bad_request', 'valid range of max_tokens is [1, 8192]', 400), 8192),
    ).toBeNull();
    expect(
      adaptMaxTokensLimit(
        new AiError(
          'bad_request',
          'Invalid max_tokens: you requested up to 500 input tokens and 8192 max_tokens, which exceeds the limit',
          400,
        ),
        8192,
      ),
    ).toBe(4096);
    expect(
      adaptMaxTokensLimit(
        new AiError('unknown', 'You requested up to 8192 tokens, but can only afford 3,100.', 402),
        8192,
        { allow402: true },
      ),
    ).toBe(3100);
    expect(
      adaptMaxTokensLimit(
        new AiError('unknown', 'You requested up to 8192 tokens, but can only afford 512,000.', 402),
        8192,
        { allow402: true },
      ),
    ).toBeNull();
    expect(
      adaptMaxTokensLimit(
        new AiError('unknown', 'You requested up to 8192 tokens, but can only afford 3100.', 402),
        8192,
      ),
    ).toBeNull();
    expect(
      adaptMaxTokensLimit(
        new AiError('unknown', 'Your plan can only afford 500 requests per month.', 402),
        8192,
        { allow402: true },
      ),
    ).toBeNull();
    expect(
      adaptMaxTokensLimit(
        new AiError(
          'bad_request',
          'maximum context length is 8192 tokens (5000 in the messages, 8192 in the completion).',
          400,
        ),
        8192,
      ),
    ).toBe(3192);
    expect(
      adaptMaxTokensLimit(
        new AiError(
          'bad_request',
          'maximum context length is 8192 tokens (10000 in the messages, 8192 in the completion).',
          400,
        ),
        8192,
      ),
    ).toBeNull();
    expect(
      adaptMaxTokensLimit(
        new AiError('bad_request', 'Unsupported parameter: max_tokens (valid range [1, 16384]). Use max_completion_tokens.', 400),
        8192,
      ),
    ).toBeNull();
    expect(adaptMaxTokensLimit(new AiError('bad_request', 'max_tokens must be > 0', 400), 8192)).toBeNull();
    expect(adaptMaxTokensLimit(new AiError('bad_request', 'max_tokens must be greater than 0', 400), 8192)).toBeNull();
    expect(adaptMaxTokensLimit(new AiError('bad_request', 'max_tokens: Input should be greater than or equal to 1', 422), 8192)).toBeNull();
    expect(adaptMaxTokensLimit(new AiError('bad_request', 'max_tokens must be greater than thinking.budget_tokens', 400), 8192)).toBeNull();
    expect(adaptMaxTokensLimit(new AiError('bad_request', 'max_tokens is less than the minimum allowed (4096)', 400), 2048)).toBeNull();
    expect(adaptMaxTokensLimit(new AiError('server', 'max_tokens: 8192 > 4096', 500), 8192)).toBeNull();
  });

  it('unwraps OpenRouter error.metadata.raw once and enforces retry guardrails (floor, opaque 400, deadlines, abort)', async () => {
    expect(
      extractProviderErrorMessage({
        error: {
          message: 'Provider returned error',
          metadata: { raw: JSON.stringify({ error: { message: 'max_tokens: 8192 > 4096' } }) },
        },
      }),
    ).toBe('max_tokens: 8192 > 4096');
    expect(
      extractProviderErrorMessage({
        error: { message: 'Provider returned error', metadata: { raw: 'plain upstream error' } },
      }),
    ).toBe('plain upstream error');
    expect(
      extractProviderErrorMessage({
        error: {
          message: 'Provider returned error',
          metadata: {
            raw: JSON.stringify({
              error: { message: 'Provider returned error', metadata: { raw: 'too deep' } },
            }),
          },
        },
      }),
    ).toBe('Provider returned error');

    const wrappedCalls: Array<Record<string, unknown>> = [];
    const wrappedClient = new AiClient({
      async request(req) {
        wrappedCalls.push(JSON.parse(req.body ?? '{}') as Record<string, unknown>);
        if (wrappedCalls.length === 1) {
          return {
            status: 400,
            text: JSON.stringify({
              error: {
                message: 'Provider returned error',
                metadata: { raw: JSON.stringify({ error: { message: 'max_tokens: 8192 > 4096' } }) },
              },
            }),
          };
        }
        if (wrappedCalls.length === 2) {
          return {
            status: 200,
            text: JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: '' } }] }),
          };
        }
        return {
          status: 200,
          text: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'OK' } }] }),
        };
      },
    });
    const wrappedRes = await wrappedClient.generate({
      dialect: 'openai-chat',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: 'sk-or-1',
      requiresApiKey: true,
      model: 'openai/gpt-4o-2024-05-13',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(wrappedRes.text).toBe('OK');
    expect(wrappedCalls.map((b) => [b.max_tokens, b.reasoning ?? null])).toEqual([
      [8192, null],
      [4096, null],
      [4096, { effort: 'low' }],
    ]);

    const lowBalCalls: number[] = [];
    const lowBalClient = new AiClient({
      async request(req) {
        lowBalCalls.push((JSON.parse(req.body ?? '{}') as { max_tokens: number }).max_tokens);
        if (lowBalCalls.length === 1) {
          return { status: 200, text: JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: '' } }] }) };
        }
        return { status: 402, text: JSON.stringify({ error: { message: 'You requested up to 16384 tokens, but can only afford 2000.' } }) };
      },
    });
    await expect(
      lowBalClient.generate({
        dialect: 'openai-chat',
        baseUrl: 'https://openrouter.ai/api/v1',
        apiKey: 'sk-or-1',
        requiresApiKey: true,
        model: 'deepseek/deepseek-v4.1-flash-1214',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    ).rejects.toMatchObject({ code: 'truncated' });
    expect(lowBalCalls).toEqual([8192, 16_384]);

    const nonLadderCalls: number[] = [];
    const nonLadderClient = new AiClient({
      async request(req) {
        nonLadderCalls.push((JSON.parse(req.body ?? '{}') as { max_tokens: number }).max_tokens);
        if (nonLadderCalls.length === 1) {
          return { status: 200, text: JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: '' } }] }) };
        }
        return { status: 400, text: JSON.stringify({ error: { message: 'max_tokens is too large' } }) };
      },
    });
    await expect(
      nonLadderClient.generate({
        dialect: 'openai-chat',
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: 'sk-ds-1',
        requiresApiKey: true,
        model: 'deepseek-reasoner',
        messages: [{ role: 'user', content: 'hi' }],
        maxTokens: 10_000,
      }),
    ).rejects.toMatchObject({ code: 'truncated' });
    expect(nonLadderCalls).toEqual([10_000, 16_384]);

    const chain: Array<[number, unknown]> = [];
    const chainClient = new AiClient({
      async request(req) {
        const b = JSON.parse(req.body ?? '{}') as { max_tokens: number; reasoning?: unknown };
        chain.push([b.max_tokens, b.reasoning ?? null]);
        if (chain.length === 1) return { status: 200, text: JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: '' } }] }) };
        if (chain.length === 2) return { status: 400, text: JSON.stringify({ error: { message: 'max_tokens: 16384 > 8192' } }) };
        return { status: 400, text: JSON.stringify({ error: { message: 'Unsupported reasoning effort' } }) };
      },
    });
    await expect(
      chainClient.generate({
        dialect: 'openai-chat',
        baseUrl: 'https://openrouter.ai/api/v1',
        apiKey: 'sk-or-1',
        requiresApiKey: true,
        model: 'deepseek/deepseek-v4-flash',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    ).rejects.toMatchObject({ code: 'truncated' });
    expect(chain).toEqual([
      [8192, null],
      [16_384, { effort: 'low' }],
      [8192, { effort: 'low' }],
    ]);

    const opaque: Array<[number, unknown]> = [];
    const opaqueClient = new AiClient({
      async request(req) {
        const b = JSON.parse(req.body ?? '{}') as { max_tokens: number; reasoning?: unknown };
        opaque.push([b.max_tokens, b.reasoning ?? null]);
        if (opaque.length === 1) return { status: 200, text: JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: '' } }] }) };
        return { status: 400, text: JSON.stringify({ error: { message: 'Extra inputs are not permitted' } }) };
      },
    });
    await expect(
      opaqueClient.generate({
        dialect: 'openai-chat',
        baseUrl: 'https://openrouter.ai/api/v1',
        apiKey: 'sk-or-1',
        requiresApiKey: true,
        model: 'deepseek/deepseek-v4.1-flash-1214',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    ).rejects.toMatchObject({ code: 'truncated' });
    expect(opaque).toEqual([
      [8192, null],
      [16_384, { effort: 'low' }],
      [16_384, null],
    ]);

    let now = 10_000;
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      let step = 0;
      const lateClient = new AiClient({
        async request() {
          step += 1;
          if (step === 1) {
            now += 19_500;
            return { status: 200, text: JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: '' } }] }) };
          }
          now += 9_800;
          return { status: 400, text: JSON.stringify({ error: { message: 'Unsupported reasoning effort' } }) };
        },
      });
      await expect(
        lateClient.generate({
          dialect: 'openai-chat',
          baseUrl: 'https://openrouter.ai/api/v1',
          apiKey: 'sk-or-1',
          requiresApiKey: true,
          model: 'deepseek/deepseek-v4.1-flash-1214',
          messages: [{ role: 'user', content: 'hi' }],
          timeoutMs: 30_000,
        }),
      ).rejects.toMatchObject({ code: 'truncated' });

      const lateParamClient = new AiClient({
        async request() {
          now += 9_500;
          return { status: 400, text: JSON.stringify({ error: { message: 'max_tokens: 8192 > 4096' } }) };
        },
      });
      await expect(
        lateParamClient.generate({
          dialect: 'openai-chat',
          baseUrl: 'https://api.openai.com/v1',
          apiKey: 'sk-1',
          requiresApiKey: true,
          model: 'gpt-4',
          messages: [{ role: 'user', content: 'hi' }],
          timeoutMs: 10_000,
        }),
      ).rejects.toMatchObject({ code: 'timeout' });
    } finally {
      spy.mockRestore();
    }

    const ac = new AbortController();
    let abortCalls = 0;
    const abortClient = new AiClient({
      async request() {
        abortCalls += 1;
        ac.abort();
        return { status: 200, text: JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: '' } }] }) };
      },
    });
    await expect(
      abortClient.generate({
        dialect: 'openai-chat',
        baseUrl: 'https://openrouter.ai/api/v1',
        apiKey: 'sk-or-1',
        requiresApiKey: true,
        model: 'deepseek/deepseek-v4.1-flash-1214',
        messages: [{ role: 'user', content: 'hi' }],
        signal: ac.signal,
      }),
    ).rejects.toMatchObject({ code: 'cancelled' });
    expect(abortCalls).toBe(1);

    const clampSeen: Array<{ tokens: number; timeout: number }> = [];
    const clampClient = new AiClient({
      async request(req) {
        clampSeen.push({
          tokens: (JSON.parse(req.body ?? '{}') as { max_tokens: number }).max_tokens,
          timeout: req.timeoutMs,
        });
        return { status: 200, text: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] }) };
      },
    });
    await clampClient.generate({
      dialect: 'openai-chat',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-1',
      requiresApiKey: true,
      model: 'gpt-4o-mini',
      messages: [{ role: 'user', content: 'hi' }],
      maxTokens: Number.NaN,
      timeoutMs: 50,
    });
    await clampClient.generate({
      dialect: 'openai-chat',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-1',
      requiresApiKey: true,
      model: 'gpt-4o-mini',
      messages: [{ role: 'user', content: 'hi' }],
      maxTokens: 0,
      timeoutMs: 999_999,
    });
    expect(clampSeen[0].tokens).toBe(AI_CHAT_MAX_TOKENS);
    expect(clampSeen[0].timeout).toBe(1_000);
    expect(clampSeen[1].tokens).toBe(1);
    expect(clampSeen[1].timeout).toBeLessThanOrEqual(300_000);
    expect(clampSeen[1].timeout).toBeGreaterThan(290_000);

    const o3Bodies: Array<Record<string, unknown>> = [];
    const o3Client = new AiClient({
      async request(req) {
        o3Bodies.push(JSON.parse(req.body ?? '{}') as Record<string, unknown>);
        if (o3Bodies.length === 1) {
          return {
            status: 400,
            text: JSON.stringify({
              error: { message: 'Unsupported parameter: max_tokens (valid range [1, 16384]). Use max_completion_tokens.' },
            }),
          };
        }
        return { status: 200, text: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] }) };
      },
    });
    await o3Client.generate({
      dialect: 'openai-chat',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-1',
      requiresApiKey: true,
      model: 'o3-mini',
      reasoningEffort: 'low',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(o3Bodies).toHaveLength(2);
    expect(o3Bodies[1]).toMatchObject({ max_completion_tokens: 8192, reasoning_effort: 'low' });
    expect(o3Bodies[1]).not.toHaveProperty('max_tokens');
    expect(o3Bodies[1]).not.toHaveProperty('temperature');
  });

  it('maps and adapts user-selected reasoningEffort across OpenRouter, OpenAI, Gemini, and Anthropic', async () => {
    expect(
      normalizeUpsertAiProfileInput(
        { presetId: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'm' },
        { localNetworkAllowed: false, localHttpSupported: false, selfId: 'openrouter' },
      ),
    ).toMatchObject({ ok: true, value: { reasoningEffort: undefined } });
    expect(
      normalizeUpsertAiProfileInput(
        { presetId: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'm', reasoningEffort: null },
        { localNetworkAllowed: false, localHttpSupported: false, selfId: 'openrouter' },
      ),
    ).toMatchObject({ ok: true, value: { reasoningEffort: 'auto' } });
    expect(
      normalizeUpsertAiProfileInput(
        { presetId: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'm', reasoningEffort: 'turbo' },
        { localNetworkAllowed: false, localHttpSupported: false, selfId: 'openrouter' },
      ),
    ).toMatchObject({ ok: false });

    const mandBodies: Array<Record<string, unknown>> = [];
    const mandClient = new AiClient({
      async request(req) {
        mandBodies.push(JSON.parse(req.body ?? '{}') as Record<string, unknown>);
        if (mandBodies.length === 1) {
          return { status: 400, text: JSON.stringify({ error: { message: 'Reasoning is mandatory for this endpoint' } }) };
        }
        return { status: 200, text: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] }) };
      },
    });
    await mandClient.generate({
      dialect: 'openai-chat',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: 'sk-or-1',
      requiresApiKey: true,
      model: 'z-ai/glm-5.3-flash',
      reasoningEffort: 'none',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(mandBodies.map((b) => b.reasoning)).toEqual([{ effort: 'none' }, { effort: 'low' }]);

    const highBodies: Array<Record<string, unknown>> = [];
    const highClient = new AiClient({
      async request(req) {
        highBodies.push(JSON.parse(req.body ?? '{}') as Record<string, unknown>);
        if (highBodies.length === 1) {
          return { status: 200, text: JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: '' } }] }) };
        }
        return { status: 200, text: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'deep' } }] }) };
      },
    });
    await highClient.generate({
      dialect: 'openai-chat',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: 'sk-or-1',
      requiresApiKey: true,
      model: 'deepseek/deepseek-v4.1-flash-1214',
      reasoningEffort: 'high',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(highBodies.map((b) => [b.max_tokens, b.reasoning])).toEqual([
      [8192, { effort: 'high' }],
      [16_384, { effort: 'high' }],
    ]);

    const gem25Bodies: Array<Record<string, unknown>> = [];
    const gem25 = new AiClient({
      async request(req) {
        gem25Bodies.push(JSON.parse(req.body ?? '{}') as Record<string, unknown>);
        return { status: 200, text: JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'ok' }] } }] }) };
      },
    });
    await gem25.generate({
      dialect: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: 'AIza-1',
      requiresApiKey: true,
      model: 'gemini-2.5-flash',
      reasoningEffort: 'none',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect((gem25Bodies[0].generationConfig as Record<string, unknown>).thinkingConfig).toEqual({ thinkingBudget: 0 });

    const gem4Bodies: Array<Record<string, unknown>> = [];
    const gem4 = new AiClient({
      async request(req) {
        gem4Bodies.push(JSON.parse(req.body ?? '{}') as Record<string, unknown>);
        if (gem4Bodies.length === 1) {
          return { status: 400, text: JSON.stringify({ error: { message: 'Invalid thinkingLevel: minimal' } }) };
        }
        return { status: 200, text: JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'ok' }] } }] }) };
      },
    });
    await gem4.generate({
      dialect: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: 'AIza-1',
      requiresApiKey: true,
      model: 'gemini-4-neon',
      reasoningEffort: 'none',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(gem4Bodies.map((b) => (b.generationConfig as Record<string, unknown>).thinkingConfig)).toEqual([
      { thinkingLevel: 'minimal' },
      { thinkingLevel: 'low' },
    ]);

    const antBodies: Array<Record<string, unknown>> = [];
    const ant = new AiClient({
      async request(req) {
        antBodies.push(JSON.parse(req.body ?? '{}') as Record<string, unknown>);
        if (antBodies.length === 1) {
          return { status: 400, text: JSON.stringify({ error: { message: 'adaptive thinking is not supported' } }) };
        }
        if (antBodies.length === 2) {
          return { status: 400, text: JSON.stringify({ error: { message: 'thinking is not enabled for this model' } }) };
        }
        return { status: 200, text: JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] }) };
      },
    });
    await ant.generate({
      dialect: 'anthropic',
      baseUrl: 'https://api.anthropic.com/v1',
      apiKey: 'sk-ant-1',
      requiresApiKey: true,
      model: 'claude-sonnet-5-5',
      reasoningEffort: 'low',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(antBodies[0]).toMatchObject({ thinking: { type: 'adaptive' }, output_config: { effort: 'low' } });
    expect(antBodies[0]).not.toHaveProperty('temperature');
    expect(antBodies[1]).toMatchObject({ thinking: { type: 'enabled', budget_tokens: 1024 } });
    expect(antBodies[1]).not.toHaveProperty('temperature');
    expect(antBodies[2]).not.toHaveProperty('thinking');
    expect(antBodies[2]).toHaveProperty('temperature');

    const antOrBodies: Array<Record<string, unknown>> = [];
    const antOr = new AiClient({
      async request(req) {
        antOrBodies.push(JSON.parse(req.body ?? '{}') as Record<string, unknown>);
        if (antOrBodies.length === 1) {
          return { status: 200, text: JSON.stringify({ stop_reason: 'max_tokens', content: [] }) };
        }
        return { status: 200, text: JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] }) };
      },
    });
    await antOr.generate({
      dialect: 'anthropic',
      baseUrl: 'https://openrouter.ai/api',
      apiKey: 'sk-or-1',
      requiresApiKey: true,
      model: 'anthropic/claude-sonnet-5-5',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(antOrBodies).toHaveLength(2);
    expect(antOrBodies[1]).not.toHaveProperty('reasoning');
    expect(antOrBodies[1].max_tokens).toBe(AI_MAX_RETRY_TOKENS);
  });

  it('handles R2 edge cases: reasoning_effort regex, Anthropic proportional budgets & wire-state dedupe, temperature priority, Gemini/Claude routing, and <256 402', async () => {
    // Non-OpenRouter `reasoning_effort` (contains underscore) steps none -> low on unsupported value and drops on unsupported parameter
    const oaiStepBodies: Array<Record<string, unknown>> = [];
    const oaiStep = new AiClient({
      async request(req) {
        oaiStepBodies.push(JSON.parse(req.body ?? '{}') as Record<string, unknown>);
        if (oaiStepBodies.length === 1) {
          return {
            status: 400,
            text: JSON.stringify({
              error: { message: "Unsupported value: 'reasoning_effort' does not support 'none' with this model." },
            }),
          };
        }
        return { status: 200, text: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] }) };
      },
    });
    await oaiStep.generate({
      dialect: 'openai-chat',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-1',
      requiresApiKey: true,
      model: 'o3-mini',
      reasoningEffort: 'none',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(oaiStepBodies.map((b) => b.reasoning_effort)).toEqual(['none', 'low']);

    const oaiDropBodies: Array<Record<string, unknown>> = [];
    const oaiDrop = new AiClient({
      async request(req) {
        oaiDropBodies.push(JSON.parse(req.body ?? '{}') as Record<string, unknown>);
        if (oaiDropBodies.length === 1) {
          return {
            status: 400,
            text: JSON.stringify({ error: { message: "Unsupported parameter: 'reasoning_effort'" } }),
          };
        }
        return { status: 200, text: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] }) };
      },
    });
    await oaiDrop.generate({
      dialect: 'openai-chat',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-1',
      requiresApiKey: true,
      model: 'deepseek-chat',
      reasoningEffort: 'none',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(oaiDropBodies.map((b) => b.reasoning_effort ?? null)).toEqual(['none', null]);

    // OpenRouter `reasoning is not supported` drops directly without wasting a `low` retry
    const orUnsupBodies: Array<Record<string, unknown>> = [];
    const orUnsup = new AiClient({
      async request(req) {
        orUnsupBodies.push(JSON.parse(req.body ?? '{}') as Record<string, unknown>);
        if (orUnsupBodies.length === 1) {
          return { status: 400, text: JSON.stringify({ error: { message: 'reasoning is not supported for this model' } }) };
        }
        return { status: 200, text: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] }) };
      },
    });
    await orUnsup.generate({
      dialect: 'openai-chat',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: 'sk-or-1',
      requiresApiKey: true,
      model: 'openai/gpt-4o-mini',
      reasoningEffort: 'none',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(orUnsupBodies.map((b) => b.reasoning ?? null)).toEqual([{ effort: 'none' }, null]);

    // Temperature/max_tokens error mentioning `reasoning` drops temperature/switches param BEFORE stripping thinking
    const tempBodies: Array<Record<string, unknown>> = [];
    const tempClient = new AiClient({
      async request(req) {
        tempBodies.push(JSON.parse(req.body ?? '{}') as Record<string, unknown>);
        if (tempBodies.length === 1) {
          return {
            status: 400,
            text: JSON.stringify({ error: { message: "Unsupported parameter: 'temperature' is not supported with reasoning models" } }),
          };
        }
        return { status: 200, text: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] }) };
      },
    });
    await tempClient.generate({
      dialect: 'openai-chat',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-1',
      requiresApiKey: true,
      model: 'o3-mini',
      reasoningEffort: 'high',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(tempBodies).toHaveLength(2);
    expect(tempBodies[1]).toMatchObject({ reasoning_effort: 'high' });
    expect(tempBodies[1]).not.toHaveProperty('temperature');

    // Gemini level `minimal` rejected as `not supported` tries `low` before switching to `budget`
    const gemMinBodies: Array<unknown> = [];
    const gemMin = new AiClient({
      async request(req) {
        gemMinBodies.push((JSON.parse(req.body ?? '{}') as { generationConfig: { thinkingConfig?: unknown } }).generationConfig.thinkingConfig ?? null);
        if (gemMinBodies.length === 1) {
          return { status: 400, text: JSON.stringify({ error: { message: "thinkingLevel 'minimal' is not supported for this model" } }) };
        }
        return { status: 200, text: JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'ok' }] } }] }) };
      },
    });
    await gemMin.generate({
      dialect: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: 'AIza-1',
      requiresApiKey: true,
      model: 'gemini-3-pro',
      reasoningEffort: 'none',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(gemMinBodies).toEqual([{ thinkingLevel: 'minimal' }, { thinkingLevel: 'low' }]);

    // Gemini budget `thinkingBudget is not supported` switches to level instead of wasting budget:low
    const gemBudBodies: Array<unknown> = [];
    const gemBud = new AiClient({
      async request(req) {
        gemBudBodies.push((JSON.parse(req.body ?? '{}') as { generationConfig: { thinkingConfig?: unknown } }).generationConfig.thinkingConfig ?? null);
        if (gemBudBodies.length === 1) {
          return { status: 400, text: JSON.stringify({ error: { message: 'thinkingBudget is not supported for this model' } }) };
        }
        return { status: 200, text: JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'ok' }] } }] }) };
      },
    });
    await gemBud.generate({
      dialect: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: 'AIza-1',
      requiresApiKey: true,
      model: 'gemini-2.5-pro',
      reasoningEffort: 'none',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(gemBudBodies).toEqual([{ thinkingBudget: 0 }, { thinkingLevel: 'minimal' }]);

    // Anthropic proportional budget headroom at 4096 (meal estimate) leaves >=1024 tokens for output
    const antMed = JSON.parse(
      buildDialectChatRequest({
        dialect: 'anthropic',
        baseUrl: 'https://api.anthropic.com/v1',
        apiKey: 'sk-ant',
        model: 'claude-sonnet-4-5',
        messages: [{ role: 'user', content: 'hi' }],
        maxTokens: 4096,
        temperature: 0.2,
        thinking: createInitialThinkingConfig('anthropic', 'claude-sonnet-4-5', 'medium'),
      }).body!,
    ) as Record<string, unknown>;
    const antHigh = JSON.parse(
      buildDialectChatRequest({
        dialect: 'anthropic',
        baseUrl: 'https://api.anthropic.com/v1',
        apiKey: 'sk-ant',
        model: 'claude-sonnet-4-5',
        messages: [{ role: 'user', content: 'hi' }],
        maxTokens: 4096,
        temperature: 0.2,
        thinking: createInitialThinkingConfig('anthropic', 'claude-sonnet-4-5', 'high'),
      }).body!,
    ) as Record<string, unknown>;
    expect(antMed.thinking).toEqual({ type: 'enabled', budget_tokens: 2457 });
    expect(antHigh.thinking).toEqual({ type: 'enabled', budget_tokens: 3072 });

    // Dated Claude 4.0 and `anthropic/`-prefixed 4.x route to `budget`; 4.6+ route to `adaptive`
    expect(createInitialThinkingConfig('anthropic', '  claude-sonnet-4-20250514 ', 'low')).toEqual({ effort: 'low', mode: 'budget' });
    expect(createInitialThinkingConfig('anthropic', 'anthropic/claude-sonnet-4.5', 'low')).toEqual({ effort: 'low', mode: 'budget' });
    expect(createInitialThinkingConfig('anthropic', 'anthropic/claude-3.7-sonnet', 'low')).toEqual({ effort: 'low', mode: 'budget' });
    expect(createInitialThinkingConfig('anthropic', 'claude-opus-4-6-20260201', 'low')).toEqual({ effort: 'low', mode: 'adaptive' });

    // Anthropic effective wire-state dedupe: no duplicate 400 when maxTokens too small for budget or temp already omitted
    let antSmallCalls = 0;
    const antSmall = new AiClient({
      async request() {
        antSmallCalls += 1;
        return { status: 400, text: JSON.stringify({ error: { message: 'thinking budget_tokens deprecated' } }) };
      },
    });
    await expect(
      antSmall.generate({
        dialect: 'anthropic',
        baseUrl: 'https://api.anthropic.com/v1',
        apiKey: 'sk-ant',
        requiresApiKey: true,
        model: 'claude-sonnet-4-5',
        reasoningEffort: 'low',
        maxTokens: 1024,
        messages: [{ role: 'user', content: 'hi' }],
      }),
    ).rejects.toMatchObject({ code: 'bad_request' });
    expect(antSmallCalls).toBe(1);

    let antTempCalls = 0;
    const antTemp = new AiClient({
      async request() {
        antTempCalls += 1;
        return { status: 400, text: JSON.stringify({ error: { message: 'temperature is not supported' } }) };
      },
    });
    await expect(
      antTemp.generate({
        dialect: 'anthropic',
        baseUrl: 'https://api.anthropic.com/v1',
        apiKey: 'sk-ant',
        requiresApiKey: true,
        model: 'claude-sonnet-5-5',
        reasoningEffort: 'low',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    ).rejects.toMatchObject({ code: 'bad_request' });
    expect(antTempCalls).toBe(1);

    // adaptMaxTokensLimit guard order: unsafe param + context length, Unknown field, reversed budget_tokens
    expect(
      adaptMaxTokensLimit(
        new AiError(
          'bad_request',
          "Unsupported parameter: 'max_tokens' is not supported. Use 'max_completion_tokens' (counted toward context length).",
          400,
        ),
        8192,
      ),
    ).toBeNull();
    expect(
      adaptMaxTokensLimit(new AiError('bad_request', 'Unknown field: max_tokens (valid range [1, 4096])', 400), 8192),
    ).toBeNull();
    expect(
      adaptMaxTokensLimit(new AiError('bad_request', 'thinking.budget_tokens must be less than max_tokens', 400), 8192),
    ).toBeNull();
    expect(
      adaptMaxTokensLimit(new AiError('bad_request', 'thinking.budget_tokens (6144) cannot exceed max_tokens (4096)', 400), 8192),
    ).toBeNull();
    expect(
      adaptMaxTokensLimit(new AiError('bad_request', 'thinking.budget_tokens cannot be greater than max_tokens', 400), 8192),
    ).toBeNull();

    // Oversized valid JSON OpenRouter error.metadata.raw (>64 KiB) skips JSON.parse and yields bounded raw prefix
    const hugeRaw = JSON.stringify({ error: { message: 'parsed-inner' }, pad: 'x'.repeat(70_000) });
    const extractedHuge = extractProviderErrorMessage({
      error: { message: 'Provider returned error', metadata: { raw: hugeRaw } },
    });
    expect(extractedHuge?.length).toBe(400);
    expect(extractedHuge).not.toBe('parsed-inner');

    // Dotted Gemini field-path errors (`thinking_config.thinking_level` / `thinking_budget` with `0`) and `supported_efforts`
    for (const msg of [
      'generation_config.thinking_config.thinking_level: minimal is not supported',
      'Invalid value at \'generation_config.thinking_config.thinking_level\' (TYPE_ENUM), "minimal"',
    ]) {
      const seen: unknown[] = [];
      const c = new AiClient({
        async request(req) {
          seen.push((JSON.parse(req.body ?? '{}') as { generationConfig: { thinkingConfig?: unknown } }).generationConfig.thinkingConfig ?? null);
          if (seen.length === 1) return { status: 400, text: JSON.stringify({ error: { message: msg } }) };
          return { status: 200, text: JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'ok' }] } }] }) };
        },
      });
      await c.generate({
        dialect: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        apiKey: 'AIza-1',
        requiresApiKey: true,
        model: 'gemini-3-pro',
        reasoningEffort: 'none',
        messages: [{ role: 'user', content: 'hi' }],
      });
      expect(seen).toEqual([{ thinkingLevel: 'minimal' }, { thinkingLevel: 'low' }]);
    }

    for (const msg of [
      'The model does not support setting thinking_budget to 0.',
      'thinkingBudget of 0 is not supported for this model',
      'generation_config.thinking_config.thinking_budget: 0 is not supported',
    ]) {
      const seen: unknown[] = [];
      const c = new AiClient({
        async request(req) {
          seen.push((JSON.parse(req.body ?? '{}') as { generationConfig: { thinkingConfig?: unknown } }).generationConfig.thinkingConfig ?? null);
          if (seen.length === 1) return { status: 400, text: JSON.stringify({ error: { message: msg } }) };
          return { status: 200, text: JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'ok' }] } }] }) };
        },
      });
      await c.generate({
        dialect: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        apiKey: 'AIza-1',
        requiresApiKey: true,
        model: 'gemini-2.5-pro',
        reasoningEffort: 'none',
        messages: [{ role: 'user', content: 'hi' }],
      });
      expect(seen).toEqual([{ thinkingBudget: 0 }, { thinkingBudget: 1024 }]);
    }

    // Dotted `.0` in model IDs and standalone `thinking_config` rejections do not misfire `0 -> low` or `minimal -> low`
    const runGeminiOnce = async (model: string, msg: string) => {
      const seen: unknown[] = [];
      const c = new AiClient({
        async request(req) {
          seen.push((JSON.parse(req.body ?? '{}') as { generationConfig: { thinkingConfig?: unknown } }).generationConfig.thinkingConfig ?? null);
          if (seen.length === 1) return { status: 400, text: JSON.stringify({ error: { message: msg } }) };
          return { status: 200, text: JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'ok' }] } }] }) };
        },
      });
      await c.generate({
        dialect: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        apiKey: 'AIza-1',
        requiresApiKey: true,
        model,
        reasoningEffort: 'none',
        messages: [{ role: 'user', content: 'hi' }],
      });
      return seen;
    };
    expect(await runGeminiOnce('gemini-2.0-flash', 'gemini-2.0-flash: thinkingBudget is not supported')).toEqual([
      { thinkingBudget: 0 },
      { thinkingLevel: 'minimal' },
    ]);
    expect(await runGeminiOnce('gemini-2.0-flash', 'Unsupported field: thinking_budget (0)')).toEqual([
      { thinkingBudget: 0 },
      { thinkingLevel: 'minimal' },
    ]);
    expect(await runGeminiOnce('gemini-2.5-pro', 'generation_config.thinking_config: 0 is not supported')).toEqual([
      { thinkingBudget: 0 },
      null,
    ]);
    expect(await runGeminiOnce('gemini-3-pro', 'generation_config.thinking_config: minimal is not supported')).toEqual([
      { thinkingLevel: 'minimal' },
      null,
    ]);

    const effSeen: unknown[] = [];
    const effClient = new AiClient({
      async request(req) {
        effSeen.push((JSON.parse(req.body ?? '{}') as { reasoning?: unknown }).reasoning ?? null);
        if (effSeen.length === 1) {
          return { status: 400, text: JSON.stringify({ error: { message: "reasoning.effort: 'none' is invalid; supported_efforts: [low, medium, high]" } }) };
        }
        return { status: 200, text: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] }) };
      },
    });
    await effClient.generate({
      dialect: 'openai-chat',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: 'sk-or-1',
      requiresApiKey: true,
      model: 'z-ai/glm-5.3-flash',
      reasoningEffort: 'none',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(effSeen).toEqual([{ effort: 'none' }, { effort: 'low' }]);

    // Post-truncation OpenRouter HTTP 402 with affordable < 256 consistently throws truncated
    const tinyBalClient = new AiClient({
      async request(req) {
        const tokens = (JSON.parse(req.body ?? '{}') as { max_tokens: number }).max_tokens;
        if (tokens === 8192) {
          return { status: 200, text: JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: '' } }] }) };
        }
        return {
          status: 402,
          text: JSON.stringify({ error: { message: 'You requested up to 16384 tokens, but can only afford 200.' } }),
        };
      },
    });
    await expect(
      tinyBalClient.generate({
        dialect: 'openai-chat',
        baseUrl: 'https://openrouter.ai/api/v1',
        apiKey: 'sk-or-1',
        requiresApiKey: true,
        model: 'deepseek/deepseek-v4.1-flash-1214',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    ).rejects.toMatchObject({ code: 'truncated' });
  });
});
