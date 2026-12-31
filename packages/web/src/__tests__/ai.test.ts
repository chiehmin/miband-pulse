import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { MarkdownText } from '../components/ai/MarkdownText';
import {
  AiError,
  extractAiContent,
  isValidAiBaseUrl,
  requestAiChat,
} from '../lib/ai/client';
import {
  AI_API_KEY_STORE_KEY,
  clearAiApiKey,
  loadAiApiKey,
  loadAiSettings,
  registerAiSecretStore,
  saveAiApiKey,
  saveAiSettings,
  type AiSecretStore,
} from '../lib/ai/settings';
import { buildAiChatMessages, buildHealthSnapshot } from '../lib/ai/snapshot';
import { getAiErrorMessage } from '../lib/ai/text';
import { registerAiHttpTransport } from '../lib/ai/transport';
import { demoApiRequest } from '../lib/demoData';
import { copy } from '../lib/i18n';
import type { DailyOverview, TrendsResponse } from '../lib/types';

class MemoryStorage {
  private readonly store = new Map<string, string>();

  get length(): number {
    return this.store.size;
  }

  clear(): void {
    this.store.clear();
  }

  getItem(key: string): string | null {
    return this.store.has(key) ? (this.store.get(key) ?? null) : null;
  }

  key(index: number): string | null {
    return Array.from(this.store.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.store.delete(key);
  }

  setItem(key: string, value: string): void {
    this.store.set(key, String(value));
  }
}

async function loadDemoHealth(): Promise<{
  today: DailyOverview;
  trends: TrendsResponse;
}> {
  const [today, trends] = await Promise.all([
    demoApiRequest<DailyOverview>('/api/dashboard/today'),
    demoApiRequest<TrendsResponse>('/api/dashboard/trends?days=7'),
  ]);
  return { today, trends };
}

describe('AI health analysis core', () => {
  const prevStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

  afterEach(async () => {
    registerAiHttpTransport(null);
    registerAiSecretStore(null);
    await clearAiApiKey().catch(() => undefined);
    if (prevStorage) {
      Object.defineProperty(globalThis, 'localStorage', prevStorage);
    } else {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });

  it('builds a compact snapshot without raw heart-rate curves or account metadata', async () => {
    const { today, trends } = await loadDemoHealth();
    const snapshot = buildHealthSnapshot(today, trends, 'zh-CN', new Date('2026-12-28T00:00:00Z'));
    expect(snapshot).not.toBeNull();
    const json = JSON.stringify(snapshot);
    expect(snapshot?.reportDate).toBe(today.date);
    expect(snapshot?.today?.date).toBe(today.date);
    expect(snapshot?.trends?.points.length).toBeGreaterThan(0);

    expect(json).not.toContain('heartRateSeries');
    expect(json).not.toContain('hourlyStepsSeries');
    expect(json).not.toContain('stressSeries');
    expect(json).not.toContain('sleepStages');
    expect(json).not.toContain('syncStatus');
    expect(json).not.toContain('miConnected');
    expect(json).not.toContain('userId');
    expect(json).not.toContain('deviceId');
    expect(json).not.toContain('token');
  });

  it('builds a grounded system prompt and keeps only recent history', async () => {
    const { today, trends } = await loadDemoHealth();
    const snapshot = buildHealthSnapshot(today, trends, 'en')!;
    const history = Array.from({ length: 10 }, (_, index) => ({
      role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
      content: `turn ${index}`,
    }));
    const messages = buildAiChatMessages({
      lang: 'en',
      snapshot,
      history,
      question: 'How am I doing?',
    });
    expect(messages[0].role).toBe('system');
    expect(messages[0].content).toContain('Health data snapshot (JSON):');
    expect(messages[0].content).toContain('Reply in English');
    expect(messages[0].content).toContain(today.date);
    expect(messages).toHaveLength(1 + 6 + 1);
    expect(messages[1].content).toBe('turn 4');
    expect(messages[messages.length - 1]).toEqual({
      role: 'user',
      content: 'How am I doing?',
    });
  });

  it('keeps only complete recent question/answer pairs in model history', async () => {
    const { today, trends } = await loadDemoHealth();
    const snapshot = buildHealthSnapshot(today, trends, 'en')!;
    const history = [
      { role: 'assistant' as const, content: 'orphan' },
      { role: 'user' as const, content: 'q1' },
      { role: 'assistant' as const, content: 'a1' },
      { role: 'user' as const, content: 'q2' },
      { role: 'assistant' as const, content: '   ' },
      { role: 'assistant' as const, content: 'a2' },
      { role: 'user' as const, content: 'q3' },
      { role: 'assistant' as const, content: 'a3' },
      { role: 'user' as const, content: 'unanswered' },
    ];
    const messages = buildAiChatMessages({
      lang: 'en',
      snapshot,
      history,
      question: 'next question',
    });
    expect(messages.slice(1).map((message) => message.content)).toEqual([
      'q1',
      'a1',
      'q2',
      'a2',
      'q3',
      'a3',
      'next question',
    ]);
  });

  it('calls the OpenAI-compatible endpoint with bearer auth and parses the reply', async () => {
    const requests: Array<{
      url: string;
      headers: Record<string, string>;
      body: string;
      timeoutMs: number;
    }> = [];
    registerAiHttpTransport({
      async request(req) {
        requests.push({
          url: req.url,
          headers: req.headers,
          body: req.body,
          timeoutMs: req.timeoutMs,
        });
        return {
          status: 200,
          text: JSON.stringify({ choices: [{ message: { content: '  recovery looks solid  ' } }] }),
        };
      },
    });
    const result = await requestAiChat({
      settings: {
        provider: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1/',
        model: 'deepseek-chat',
      },
      apiKey: 'sk-test',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(result).toBe('recovery looks solid');
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe('https://api.deepseek.com/v1/chat/completions');
    expect(requests[0].headers.Authorization).toBe('Bearer sk-test');
    expect(requests[0].headers['Content-Type']).toBe('application/json');
    const body = JSON.parse(requests[0].body) as {
      model: string;
      stream: boolean;
      max_tokens: number;
    };
    expect(body.model).toBe('deepseek-chat');
    expect(body.stream).toBe(false);
    expect(body.max_tokens).toBe(1400);
  });

  it('classifies provider, network and empty-content failures', async () => {
    await expect(
      requestAiChat({
        settings: { provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', model: 'm' },
        apiKey: '',
        messages: [],
      }),
    ).rejects.toMatchObject({ code: 'missing_key' });

    await expect(
      requestAiChat({
        settings: { provider: 'custom', baseUrl: 'http://api.example.com/v1', model: 'm' },
        apiKey: 'k',
        messages: [],
      }),
    ).rejects.toMatchObject({ code: 'invalid_url' });

    registerAiHttpTransport({
      async request() {
        return {
          status: 401,
          text: JSON.stringify({ error: { message: 'Invalid API key' } }),
        };
      },
    });
    await expect(
      requestAiChat({
        settings: { provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'm' },
        apiKey: 'bad',
        messages: [],
      }),
    ).rejects.toMatchObject({ code: 'unauthorized', detail: 'Invalid API key' });

    registerAiHttpTransport({
      async request() {
        return { status: 200, text: JSON.stringify({ choices: [{ message: { content: '' } }] }) };
      },
    });
    await expect(
      requestAiChat({
        settings: { provider: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'm' },
        apiKey: 'k',
        messages: [],
      }),
    ).rejects.toMatchObject({ code: 'empty' });

    registerAiHttpTransport({
      async request() {
        throw new Error('socket closed');
      },
    });
    await expect(
      requestAiChat({
        settings: { provider: 'moonshot', baseUrl: 'https://api.moonshot.cn/v1', model: 'm' },
        apiKey: 'k',
        messages: [],
      }),
    ).rejects.toMatchObject({ code: 'network' });
  });

  it('supports array content and validates only HTTPS or localhost base URLs', () => {
    expect(
      extractAiContent({
        choices: [
          {
            message: {
              content: [
                { type: 'text', text: 'part A' },
                { type: 'text', text: ' part B' },
              ],
            },
          },
        ],
      }),
    ).toBe('part A part B');
    expect(isValidAiBaseUrl('https://api.deepseek.com/v1')).toBe(true);
    expect(isValidAiBaseUrl('http://api.example.com/v1')).toBe(false);
    expect(isValidAiBaseUrl('http://localhost:11434/v1')).toBe(true);
    expect(isValidAiBaseUrl('not a url')).toBe(false);
  });

  it('stores non-secret config locally and keeps the API key in the secret store', async () => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: new MemoryStorage(),
    });
    saveAiSettings({ provider: 'custom', baseUrl: ' https://ai.example.com/v1/ ', model: ' m1 ' });
    expect(loadAiSettings()).toEqual({
      provider: 'custom',
      baseUrl: 'https://ai.example.com/v1/',
      model: 'm1',
    });

    const secrets = new Map<string, string>();
    const secretStore: AiSecretStore = {
      async load(key) {
        return secrets.get(key) ?? null;
      },
      async save(key, value) {
        secrets.set(key, value);
      },
      async remove(key) {
        secrets.delete(key);
      },
    };
    registerAiSecretStore(secretStore);
    await saveAiApiKey('sk-secret');
    expect(secrets.get(AI_API_KEY_STORE_KEY)).toBe('sk-secret');
    expect(localStorage.getItem(AI_API_KEY_STORE_KEY)).toBeNull();
    await expect(loadAiApiKey()).resolves.toBe('sk-secret');
    await clearAiApiKey();
    await expect(loadAiApiKey()).resolves.toBeNull();
  });

  it('renders safe Markdown with headings, lists, tables and links', () => {
    const html = renderToStaticMarkup(
      createElement(MarkdownText, {
        text: [
          '# Recovery',
          '',
          '- **HRV** is up',
          '- Sleep is steady',
          '',
          '| Metric | Value |',
          '| --- | --- |',
          '| HRV | 62 |',
          '',
          '[details](https://example.com) <script>alert(1)</script>',
        ].join('\n'),
      }),
    );
    expect(html).toContain('Recovery');
    expect(html).toContain('<strong class="font-semibold">HRV</strong>');
    expect(html).toContain('<ul');
    expect(html).toContain('<table');
    expect(html).toContain('href="https://example.com"');
    expect(html).not.toContain('<script>');
  });

  it('maps errors to localized, actionable messages', () => {
    const t = copy.en;
    const unauthorized = getAiErrorMessage(new AiError('unauthorized', 'bad key'), t);
    expect(unauthorized).toContain(t.aiErrUnauthorized);
    expect(unauthorized).toContain('bad key');
    expect(getAiErrorMessage(new AiError('rate_limit'), t)).toBe(t.aiErrRateLimit);
    expect(getAiErrorMessage(new AiError('timeout', 'Request timed out'), t)).toContain(
      t.aiErrTimeout,
    );
    expect(getAiErrorMessage(new AiError('cancelled'), t)).toBe(t.aiErrCancelled);
  });
});
