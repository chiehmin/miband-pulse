import { describe, expect, it } from 'vitest';
import {
  AiClient,
  AiError,
  buildDialectChatRequest,
  buildDialectModelsRequest,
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

  it('normalizes profile input and resolves cross-profile vision target', () => {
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
      visionModel: null,
      visionProfileId: 'gemini',
    });
    const gemini = makeProfile({
      id: 'gemini',
      model: 'gemini-2.5-flash',
      visionModel: 'gemini-2.5-flash',
    });
    expect(resolveActiveVisionTarget([deepseek, gemini], 'deepseek')).toMatchObject({
      profile: { id: 'gemini' },
      model: 'gemini-2.5-flash',
    });

    // Unconsented vision profile is never selected
    const unconsentedGemini = makeProfile({ consentedAt: null, consentedOrigin: null });
    expect(resolveActiveVisionTarget([deepseek, unconsentedGemini], 'deepseek')).toBeNull();
  });
});
