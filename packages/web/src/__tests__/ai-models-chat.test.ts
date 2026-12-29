import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AiError,
  extractAiModels,
  requestAiChat,
  requestAiModels,
  resolveAiModelsEndpoint,
} from '../lib/ai/client';
import {
  AI_CHAT_STORAGE_KEY,
  MAX_CHAT_ANSWER_LENGTH,
  MAX_CHAT_INPUT_LENGTH,
  MAX_STORED_TURNS,
  cancelAiChat,
  clearAiChat,
  getAiChatSnapshot,
  loadChatEntries,
  sendAiChatQuestion,
  setAiChatDraft,
  subscribeAiChat,
} from '../lib/ai/chatStore';
import {
  AI_API_KEY_STORE_KEY,
  registerAiSecretStore,
  type AiSecretStore,
} from '../lib/ai/settings';
import type { AiHealthSnapshot } from '../lib/ai/snapshot';
import { getAiErrorMessage } from '../lib/ai/text';
import {
  registerAiHttpTransport,
  type AiHttpRequest,
  type AiHttpResponse,
} from '../lib/ai/transport';
import { copy } from '../lib/i18n';

class MemoryStorage {
  private readonly store = new Map<string, string>();

  get length(): number {
    return this.store.size;
  }

  clear(): void {
    this.store.clear();
  }

  getItem(key: string): string | null {
    return this.store.get(key) ?? null;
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

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function chatSuccess(content: string): AiHttpResponse {
  return { status: 200, text: JSON.stringify({ choices: [{ message: { content } }] }) };
}

const snapshot: AiHealthSnapshot = {
  generatedAt: '2026-12-29T01:00:00.000Z',
  reportDate: null,
  language: 'zh-CN',
  today: null,
  trends: null,
};

const settings = {
  provider: 'custom' as const,
  baseUrl: 'https://ai.example.com/v1',
  model: 'chat-model',
};

let userSequence = 0;
function nextUserId(): string {
  userSequence += 1;
  return `ai-test-user-${userSequence}`;
}

function registerSecrets(value: string | null): void {
  const secrets = new Map<string, string>();
  if (value !== null) secrets.set(AI_API_KEY_STORE_KEY, value);
  const store: AiSecretStore = {
    async load(key) {
      return secrets.get(key) ?? null;
    },
    async save(key, secret) {
      secrets.set(key, secret);
    },
    async remove(key) {
      secrets.delete(key);
    },
  };
  registerAiSecretStore(store);
}

function registerChatTransport(reply: (request: AiHttpRequest) => Promise<AiHttpResponse>) {
  const calls: AiHttpRequest[] = [];
  registerAiHttpTransport({
    request(request) {
      calls.push(request);
      return reply(request);
    },
  });
  return calls;
}

describe('AI model discovery and background chat', () => {
  const prevStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

  beforeEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: new MemoryStorage(),
    });
    registerAiHttpTransport(null);
    registerAiSecretStore(null);
  });

  afterEach(() => {
    registerAiHttpTransport(null);
    registerAiSecretStore(null);
    vi.unstubAllGlobals();
    if (prevStorage) {
      Object.defineProperty(globalThis, 'localStorage', prevStorage);
    } else {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });

  it('resolves chat completions and models URLs and normalises provider payloads', () => {
    expect(resolveAiModelsEndpoint('https://api.example.com/v1/')).toBe(
      'https://api.example.com/v1/models',
    );
    expect(resolveAiModelsEndpoint('https://api.example.com/v1/chat/completions')).toBe(
      'https://api.example.com/v1/models',
    );
    expect(resolveAiModelsEndpoint('https://api.example.com/v1/models/')).toBe(
      'https://api.example.com/v1/models',
    );
    expect(resolveAiModelsEndpoint('http://localhost:11434/v1')).toBe(
      'http://localhost:11434/v1/models',
    );

    const ids = Array.from({ length: 205 }, (_, index) => `m-${String(index).padStart(3, '0')}`);
    expect(
      extractAiModels({
        data: [
          { id: ' model-a ' },
          { model: 'model-b' },
          { name: 'model-c' },
          'model-a',
          '  ',
          { id: 123 },
          null,
          ...ids.map((id) => ({ id })),
        ],
      }),
    ).toEqual(['model-a', 'model-b', 'model-c', ...ids].slice(0, 500));
    expect(extractAiModels({ models: ['a', 'b', 'a'] })).toEqual(['a', 'b']);
    expect(extractAiModels(['x', { id: 'y' }], 1)).toEqual(['x']);
    expect(extractAiModels({ data: [{ object: 'model' }], models: ['fallback'] })).toEqual([]);
    expect(extractAiModels({ choices: [] })).toEqual([]);
    expect(extractAiModels(null)).toEqual([]);
  });

  it('fetches the model catalogue with GET, bearer auth and normalised unique ids', async () => {
    const calls = registerChatTransport(async () => ({
      status: 200,
      text: JSON.stringify({
        object: 'list',
        data: [
          { id: ' deepseek-chat ', owned_by: 'deepseek' },
          { id: 'deepseek-reasoner' },
          { id: 'deepseek-chat' },
        ],
      }),
    }));

    await expect(
      requestAiModels({ settings, apiKey: '  sk-models  ' }),
    ).resolves.toEqual(['deepseek-chat', 'deepseek-reasoner']);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      url: 'https://ai.example.com/v1/models',
      method: 'GET',
      body: '',
      timeoutMs: 30_000,
      headers: {
        Accept: 'application/json',
        Authorization: 'Bearer sk-models',
      },
    });
    expect(calls[0].headers['Content-Type']).toBeUndefined();
  });

  it('reports missing keys, invalid URLs, auth failures and empty catalogues', async () => {
    await expect(requestAiModels({ settings, apiKey: '   ' })).rejects.toMatchObject({
      code: 'missing_key',
    });
    await expect(
      requestAiModels({ settings: { provider: 'custom', baseUrl: 'not-a-url' }, apiKey: 'k' }),
    ).rejects.toMatchObject({ code: 'invalid_url' });
    await expect(
      requestAiModels({
        settings: { provider: 'custom', baseUrl: 'http://api.example.com/v1' },
        apiKey: 'k',
      }),
    ).rejects.toMatchObject({ code: 'invalid_url' });

    registerChatTransport(async () => ({
      status: 401,
      text: JSON.stringify({ error: { message: 'Invalid API key' } }),
    }));
    await expect(requestAiModels({ settings, apiKey: 'bad' })).rejects.toMatchObject({
      code: 'unauthorized',
      detail: 'Invalid API key',
    });

    registerChatTransport(async () => ({ status: 200, text: JSON.stringify({ data: [] }) }));
    await expect(requestAiModels({ settings, apiKey: 'k' })).rejects.toMatchObject({
      code: 'empty_models',
    });

    const t = copy.en;
    expect(getAiErrorMessage(new AiError('empty_models'), t)).toBe(t.aiErrEmptyModels);
    expect(t.aiModelsFetchFailed).toContain('{error}');
    expect(t.aiModelsFound).toContain('{count}');
  });

  it('uses a bodyless GET through fetch while keeping POST JSON requests intact', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => ({
      status: 200,
      text: async () =>
        init?.method === 'GET'
          ? JSON.stringify({ data: [{ id: 'local-model' }] })
          : chatSuccess('still working').text,
    }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      requestAiModels({ settings: { provider: 'custom', baseUrl: 'http://localhost:11434/v1' }, apiKey: 'k' }),
    ).resolves.toEqual(['local-model']);
    const getCall = fetchMock.mock.calls[0];
    expect(getCall[0]).toBe('http://localhost:11434/v1/models');
    const getInit = getCall[1] as RequestInit;
    expect(getInit.method).toBe('GET');
    expect(getInit.body).toBeUndefined();
    expect('body' in getInit).toBe(false);
    expect(getInit.credentials).toBe('omit');
    expect(getInit.cache).toBe('no-store');
    expect((getInit.headers as Record<string, string>)['Content-Type']).toBeUndefined();
    expect((getInit.headers as Record<string, string>).Authorization).toBe('Bearer k');

    await expect(
      requestAiChat({ settings, apiKey: 'k', messages: [{ role: 'user', content: 'hello' }] }),
    ).resolves.toBe('still working');
    const postCall = fetchMock.mock.calls[1];
    const postInit = postCall[1] as RequestInit;
    expect(postInit.method).toBe('POST');
    expect(JSON.parse(String(postInit.body))).toMatchObject({
      model: 'chat-model',
      stream: false,
      messages: [{ role: 'user', content: 'hello' }],
    });
    expect((postInit.headers as Record<string, string>)['Content-Type']).toBe('application/json');
  });

  it('adapts chat payloads for reasoning models and tolerates an empty connection test', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    registerAiHttpTransport({
      async request(req) {
        bodies.push(JSON.parse(req.body) as Record<string, unknown>);
        if (bodies.length === 1) {
          return {
            status: 400,
            text: JSON.stringify({
              error: {
                message:
                  "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.",
              },
            }),
          };
        }
        return chatSuccess('reasoning works');
      },
    });
    await expect(
      requestAiChat({
        settings: { ...settings, model: 'o3-mini' },
        apiKey: 'k',
        messages: [{ role: 'user', content: 'hello' }],
        maxTokens: 321,
        temperature: 0.2,
      }),
    ).resolves.toBe('reasoning works');
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toMatchObject({ max_tokens: 321, temperature: 0.2 });
    expect(bodies[1]).toMatchObject({ model: 'o3-mini', max_completion_tokens: 321 });
    expect(bodies[1]).not.toHaveProperty('max_tokens');
    expect(bodies[1]).not.toHaveProperty('temperature');

    const temperatureBodies: Array<Record<string, unknown>> = [];
    registerAiHttpTransport({
      async request(req) {
        temperatureBodies.push(JSON.parse(req.body) as Record<string, unknown>);
        if (temperatureBodies.length === 1) {
          return {
            status: 400,
            text: JSON.stringify({
              error: {
                message: "Unsupported value: 'temperature' does not support 0.2 with this model.",
              },
            }),
          };
        }
        return chatSuccess('temperature adapted');
      },
    });
    await expect(
      requestAiChat({
        settings: { ...settings, model: 'o3-mini' },
        apiKey: 'k',
        messages: [{ role: 'user', content: 'hello' }],
        temperature: 0.2,
      }),
    ).resolves.toBe('temperature adapted');
    expect(temperatureBodies).toHaveLength(2);
    expect(temperatureBodies[1]).toMatchObject({ max_tokens: 1400 });
    expect(temperatureBodies[1]).not.toHaveProperty('temperature');

    registerChatTransport(async () => chatSuccess(''));
    await expect(
      requestAiChat({
        settings,
        apiKey: 'k',
        messages: [{ role: 'user', content: 'Reply OK' }],
        maxTokens: 8,
        allowEmptyResponse: true,
      }),
    ).resolves.toBe('');
    await expect(
      requestAiChat({ settings, apiKey: 'k', messages: [{ role: 'user', content: 'hello' }] }),
    ).rejects.toMatchObject({ code: 'empty' });
  });

  it('does not retry unrelated bad requests and classifies timeout and abort errors', async () => {
    let calls = 0;
    registerAiHttpTransport({
      async request() {
        calls += 1;
        return {
          status: 400,
          text: JSON.stringify({ error: { message: 'Invalid model identifier' } }),
        };
      },
    });
    await expect(
      requestAiChat({ settings, apiKey: 'k', messages: [{ role: 'user', content: 'hello' }] }),
    ).rejects.toMatchObject({ code: 'bad_request', detail: 'Invalid model identifier' });
    expect(calls).toBe(1);

    registerAiHttpTransport({
      async request() {
        throw new Error('Request timed out');
      },
    });
    await expect(
      requestAiChat({ settings, apiKey: 'k', messages: [{ role: 'user', content: 'hello' }] }),
    ).rejects.toMatchObject({ code: 'timeout' });

    const preAbortedCalls = registerChatTransport(async () => chatSuccess('should not send'));
    const preAborted = new AbortController();
    preAborted.abort();
    await expect(
      requestAiChat({
        settings,
        apiKey: 'k',
        messages: [{ role: 'user', content: 'hello' }],
        signal: preAborted.signal,
      }),
    ).rejects.toMatchObject({ code: 'cancelled' });
    expect(preAbortedCalls).toHaveLength(0);

    const never = deferred<AiHttpResponse>();
    const abortCalls = registerChatTransport(async () => never.promise);
    const controller = new AbortController();
    const pending = requestAiChat({
      settings,
      apiKey: 'k',
      messages: [{ role: 'user', content: 'hello' }],
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(abortCalls).toHaveLength(1));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' });
    never.resolve(chatSuccess('too late'));
  });

  it('keeps thinking after the chat view unsubscribes and publishes the persisted answer on return', async () => {
    const userId = nextUserId();
    registerSecrets('sk-chat');
    const reply = deferred<AiHttpResponse>();
    const calls = registerChatTransport(async () => reply.promise);

    setAiChatDraft(userId, '还没发送的草稿');
    const changes: string[] = [];
    const unsubscribe = subscribeAiChat(userId, () => changes.push('unmounted-view'));
    setAiChatDraft(userId, '  帮我分析今天的恢复情况  ');
    expect(getAiChatSnapshot(userId).draft).toBe('  帮我分析今天的恢复情况  ');

    const pending = sendAiChatQuestion({
      userId,
      question: '  帮我分析今天的恢复情况  ',
      lang: 'zh-CN',
      snapshot,
      settings,
      clearDraft: true,
    });
    const thinking = getAiChatSnapshot(userId);
    expect(thinking).toMatchObject({
      messages: [],
      pendingQuestion: '帮我分析今天的恢复情况',
      error: null,
      draft: '',
    });
    expect(thinking.thinkingSince).toEqual(expect.any(Number));
    expect(changes.length).toBeGreaterThan(0);

    // The React view unmounts when switching sections; the store stays alive.
    unsubscribe();
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({
      url: 'https://ai.example.com/v1/chat/completions',
      method: 'POST',
      headers: { Authorization: 'Bearer sk-chat' },
    });
    const body = JSON.parse(calls[0].body) as {
      messages: Array<{ role: string; content: string }>;
    };
    expect(body.messages[body.messages.length - 1]).toEqual({
      role: 'user',
      content: '帮我分析今天的恢复情况',
    });

    setAiChatDraft(userId, '下一句先写着');
    const returnedChanges: string[] = [];
    const unsubscribeAgain = subscribeAiChat(userId, () => returnedChanges.push('remounted-view'));
    expect(getAiChatSnapshot(userId).pendingQuestion).toBe('帮我分析今天的恢复情况');

    reply.resolve(chatSuccess('**恢复不错**，今天可以安排轻松训练。'));
    await expect(pending).resolves.toBe(true);
    const completed = getAiChatSnapshot(userId);
    expect(completed.pendingQuestion).toBeNull();
    expect(completed.thinkingSince).toBeNull();
    expect(completed.error).toBeNull();
    expect(completed.draft).toBe('下一句先写着');
    expect(completed.messages).toMatchObject([
      { role: 'user', content: '帮我分析今天的恢复情况' },
      { role: 'assistant', content: '**恢复不错**，今天可以安排轻松训练。' },
    ]);
    expect(completed.messages[0].at).toEqual(expect.any(Number));
    expect(returnedChanges.length).toBeGreaterThan(0);

    const storageKey = `${AI_CHAT_STORAGE_KEY}:${userId}`;
    expect(loadChatEntries(storageKey)).toEqual(completed.messages);
    expect(getAiChatSnapshot(nextUserId())).toMatchObject({
      messages: [],
      pendingQuestion: null,
      error: null,
      draft: '',
    });
    unsubscribeAgain();
  });

  it('stops an in-flight answer, restores the question, and ignores a late response', async () => {
    const userId = nextUserId();
    registerSecrets('sk-chat');
    const oldReply = deferred<AiHttpResponse>();
    const oldCalls = registerChatTransport(async () => oldReply.promise);
    const first = sendAiChatQuestion({
      userId,
      question: '需要停止的问题',
      lang: 'zh-CN',
      snapshot,
      settings,
      clearDraft: true,
    });
    await vi.waitFor(() => expect(oldCalls).toHaveLength(1));

    expect(cancelAiChat(userId)).toBe(true);
    expect(getAiChatSnapshot(userId)).toMatchObject({
      messages: [],
      pendingQuestion: null,
      thinkingSince: null,
      error: null,
      draft: '需要停止的问题',
    });
    expect(cancelAiChat(userId)).toBe(false);

    // The user can immediately start another request before the old transport settles.
    setAiChatDraft(userId, '');
    const newReply = deferred<AiHttpResponse>();
    const newCalls = registerChatTransport(async () => newReply.promise);
    const second = sendAiChatQuestion({
      userId,
      question: '新的问题',
      lang: 'zh-CN',
      snapshot,
      settings,
      clearDraft: true,
    });
    await vi.waitFor(() => expect(newCalls).toHaveLength(1));
    expect(getAiChatSnapshot(userId)).toMatchObject({
      messages: [],
      pendingQuestion: '新的问题',
      draft: '',
    });

    oldReply.resolve(chatSuccess('迟到的回答'));
    await expect(first).resolves.toBe(false);
    expect(getAiChatSnapshot(userId)).toMatchObject({
      messages: [],
      pendingQuestion: '新的问题',
      error: null,
    });
    newReply.resolve(chatSuccess('新的回答'));
    await expect(second).resolves.toBe(true);
    expect(getAiChatSnapshot(userId).messages.map((entry) => entry.content)).toEqual([
      '新的问题',
      '新的回答',
    ]);
  });

  it('keeps both a typed follow-up and the interrupted question when stopping', async () => {
    const userId = nextUserId();
    registerSecrets('sk-chat');
    const reply = deferred<AiHttpResponse>();
    const calls = registerChatTransport(async () => reply.promise);
    const first = sendAiChatQuestion({
      userId,
      question: '被打断的问题',
      lang: 'zh-CN',
      snapshot,
      settings,
      clearDraft: true,
    });
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    setAiChatDraft(userId, '下一句草稿');

    expect(cancelAiChat(userId)).toBe(true);
    const stopped = getAiChatSnapshot(userId);
    expect(stopped).toMatchObject({
      pendingQuestion: null,
      thinkingSince: null,
      error: null,
      draft: '下一句草稿',
    });
    expect(stopped.messages).toMatchObject([{ role: 'user', content: '被打断的问题' }]);
    expect(loadChatEntries(`${AI_CHAT_STORAGE_KEY}:${userId}`)).toEqual(stopped.messages);
    reply.resolve(chatSuccess('迟到的回答'));
    await expect(first).resolves.toBe(false);

    const nextCalls = registerChatTransport(async () => chatSuccess('继续回答'));
    await expect(
      sendAiChatQuestion({
        userId,
        question: '下一问',
        lang: 'zh-CN',
        snapshot,
        settings,
        clearDraft: true,
      }),
    ).resolves.toBe(true);
    const nextBody = JSON.parse(nextCalls[0].body) as {
      messages: Array<{ role: string; content: string }>;
    };
    expect(nextBody.messages.slice(1)).toEqual([{ role: 'user', content: '下一问' }]);
  });

  it('retains a failed question for retry and sends completed history with the next turn', async () => {
    const userId = nextUserId();
    registerSecrets('sk-chat');
    const first = deferred<AiHttpResponse>();
    const second = deferred<AiHttpResponse>();
    let attempt = 0;
    const calls = registerChatTransport(async () => (attempt++ === 0 ? first.promise : second.promise));

    const initial = sendAiChatQuestion({
      userId,
      question: '我昨晚睡得怎么样？',
      lang: 'zh-CN',
      snapshot,
      settings,
    });
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    first.resolve({
      status: 429,
      text: JSON.stringify({ error: { message: 'Too many requests' } }),
    });
    await expect(initial).resolves.toBe(false);

    const failed = getAiChatSnapshot(userId);
    expect(failed.messages).toEqual([]);
    expect(failed.pendingQuestion).toBeNull();
    expect(failed.error?.question).toBe('我昨晚睡得怎么样？');
    expect(failed.error?.error).toMatchObject({ code: 'rate_limit' });
    expect(getAiErrorMessage(failed.error?.error, copy.en)).toContain(copy.en.aiErrRateLimit);
    expect(getAiErrorMessage(failed.error?.error, copy.en)).toContain('Too many requests');

    const retry = sendAiChatQuestion({
      userId,
      question: failed.error!.question,
      lang: 'zh-CN',
      snapshot,
      settings,
    });
    expect(getAiChatSnapshot(userId)).toMatchObject({
      pendingQuestion: '我昨晚睡得怎么样？',
      error: null,
    });
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    second.resolve(chatSuccess('你的睡眠时长充足，但深睡略少。'));
    await expect(retry).resolves.toBe(true);

    const next = deferred<AiHttpResponse>();
    registerChatTransport(async () => next.promise);
    const third = sendAiChatQuestion({
      userId,
      question: '那我今天适合高强度训练吗？',
      lang: 'zh-CN',
      snapshot,
      settings,
    });
    const historyRequest = await vi.waitFor(() => {
      const latest = getAiChatSnapshot(userId);
      expect(latest.pendingQuestion).toBe('那我今天适合高强度训练吗？');
      return latest;
    });
    expect(historyRequest.messages).toHaveLength(2);
    next.resolve(chatSuccess('建议先做中等强度有氧，再根据体感调整。'));
    await expect(third).resolves.toBe(true);
  });

  it('sends earlier turns as history on the next request', async () => {
    const userId = nextUserId();
    registerSecrets('sk-chat');
    const calls = registerChatTransport(async () => chatSuccess('收到'));
    await expect(
      sendAiChatQuestion({ userId, question: '第一问', lang: 'zh-CN', snapshot, settings }),
    ).resolves.toBe(true);
    await expect(
      sendAiChatQuestion({ userId, question: '第二问', lang: 'zh-CN', snapshot, settings }),
    ).resolves.toBe(true);
    const secondBody = JSON.parse(calls[1].body) as {
      messages: Array<{ role: string; content: string }>;
    };
    expect(secondBody.messages.map((message) => message.content)).toEqual(
      expect.arrayContaining(['第一问', '收到', '第二问']),
    );
    expect(secondBody.messages[secondBody.messages.length - 1]).toEqual({
      role: 'user',
      content: '第二问',
    });
  });

  it('shows a missing-key failure without leaving the chat stuck thinking', async () => {
    const userId = nextUserId();
    registerSecrets(null);
    registerChatTransport(async () => chatSuccess('unused'));
    await expect(
      sendAiChatQuestion({
        userId,
        question: '测试缺少密钥',
        lang: 'en',
        snapshot,
        settings,
        clearDraft: true,
      }),
    ).resolves.toBe(false);
    expect(getAiChatSnapshot(userId)).toMatchObject({
      pendingQuestion: null,
      thinkingSince: null,
      messages: [],
      error: { question: '测试缺少密钥', error: { code: 'missing_key' } },
    });
  });

  it('validates stored history, caps drafts and in-flight output, and drops cleared responses', async () => {
    const userId = nextUserId();
    registerSecrets('sk-chat');
    setAiChatDraft(userId, `  ${'x'.repeat(MAX_CHAT_INPUT_LENGTH + 100)}`);
    expect(getAiChatSnapshot(userId).draft).toHaveLength(MAX_CHAT_INPUT_LENGTH);

    const reply = deferred<AiHttpResponse>();
    let requestSignal: AbortSignal | undefined;
    const calls = registerChatTransport(async (request) => {
      requestSignal = request.signal;
      return reply.promise;
    });
    const pending = sendAiChatQuestion({
      userId,
      question: '这条回答应该被清空操作作废',
      lang: 'zh-CN',
      snapshot,
      settings,
      clearDraft: true,
    });
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(requestSignal?.aborted).toBe(false);
    clearAiChat(userId);
    expect(requestSignal?.aborted).toBe(true);
    expect(getAiChatSnapshot(userId)).toMatchObject({
      messages: [],
      pendingQuestion: null,
      thinkingSince: null,
      error: null,
    });
    reply.resolve(chatSuccess('迟到的回答不应被写入'));
    await expect(pending).resolves.toBe(false);
    expect(getAiChatSnapshot(userId).messages).toEqual([]);
    expect(localStorage.getItem(`${AI_CHAT_STORAGE_KEY}:${userId}`)).toBeNull();

    registerChatTransport(async () => chatSuccess('新的回答'));
    await expect(
      sendAiChatQuestion({ userId, question: '清空后的新问题', lang: 'zh-CN', snapshot, settings }),
    ).resolves.toBe(true);
    expect(getAiChatSnapshot(userId).messages.map((entry) => entry.content)).toEqual([
      '清空后的新问题',
      '新的回答',
    ]);

    registerChatTransport(async () =>
      chatSuccess('b'.repeat(MAX_CHAT_ANSWER_LENGTH + 50)),
    );
    await expect(
      sendAiChatQuestion({ userId, question: '超长回答', lang: 'zh-CN', snapshot, settings }),
    ).resolves.toBe(true);
    const cappedReply = getAiChatSnapshot(userId).messages.at(-1);
    expect(cappedReply?.role).toBe('assistant');
    expect(cappedReply?.content).toHaveLength(MAX_CHAT_ANSWER_LENGTH);
    expect(cappedReply?.content.endsWith('…')).toBe(true);

    const key = `${AI_CHAT_STORAGE_KEY}:validation`;
    const longContent = 'a'.repeat(25_000);
    localStorage.setItem(
      key,
      JSON.stringify([
        null,
        { role: 'system', content: 'not allowed' },
        { role: 'user', content: '   ' },
        ...Array.from({ length: 25 }, (_, index) => ({
          role: index % 2 === 0 ? 'user' : 'assistant',
          content: index === 24 ? longContent : `turn-${index}`,
          at: index,
        })),
        'broken-entry',
      ]),
    );
    const loaded = loadChatEntries(key);
    expect(loaded).toHaveLength(MAX_STORED_TURNS);
    expect(loaded[0].content).toBe('turn-5');
    expect(loaded[0].at).toBe(5);
    expect(loaded[loaded.length - 1].content).toHaveLength(20_000);
    localStorage.setItem(key, '{broken json');
    expect(loadChatEntries(key)).toEqual([]);
    localStorage.setItem(key, JSON.stringify({ messages: ['not an array'] }));
    expect(loadChatEntries(key)).toEqual([]);
  });

  it('keeps only the latest persisted turns', async () => {
    const userId = nextUserId();
    registerSecrets('sk-chat');
    registerChatTransport(async (request) => {
      const body = JSON.parse(request.body) as { messages: Array<{ role: string; content: string }> };
      return chatSuccess(`reply:${body.messages[body.messages.length - 1].content}`);
    });
    for (let index = 0; index < 11; index += 1) {
      await expect(
        sendAiChatQuestion({
          userId,
          question: `q-${index}`,
          lang: 'en',
          snapshot,
          settings,
        }),
      ).resolves.toBe(true);
    }
    const persisted = JSON.parse(
      localStorage.getItem(`${AI_CHAT_STORAGE_KEY}:${userId}`) ?? '[]',
    ) as Array<{ role: string; content: string }>;
    expect(persisted).toHaveLength(MAX_STORED_TURNS);
    expect(persisted[0]).toMatchObject({ role: 'user', content: 'q-1' });
    expect(persisted[1]).toMatchObject({ role: 'assistant', content: 'reply:q-1' });
    expect(persisted[persisted.length - 1]).toMatchObject({
      role: 'assistant',
      content: 'reply:q-10',
    });
  });
});
