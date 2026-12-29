import { getAiHttpTransport, type AiHttpRequest } from './transport';
import type { AiChatMessage, AiSettings } from './types';

export type AiErrorCode =
  | 'missing_key'
  | 'invalid_url'
  | 'invalid_config'
  | 'unauthorized'
  | 'rate_limit'
  | 'server'
  | 'bad_request'
  | 'network'
  | 'timeout'
  | 'cancelled'
  | 'empty'
  | 'empty_models'
  | 'bad_response'
  | 'unknown';

export class AiError extends Error {
  readonly code: AiErrorCode;
  readonly status?: number;
  readonly detail?: string;

  constructor(code: AiErrorCode, detail?: string, status?: number) {
    super(detail || code);
    this.name = 'AiError';
    this.code = code;
    this.detail = detail;
    this.status = status;
  }
}

export function normalizeAiBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

export function resolveAiChatEndpoint(rawBaseUrl: string): string {
  const base = normalizeAiBaseUrl(rawBaseUrl);
  if (/\/chat\/completions$/i.test(base)) return base;
  return `${base}/chat/completions`;
}

/** Turn a configured base URL (or a pasted chat endpoint) into the OpenAI-compatible models URL. */
export function resolveAiModelsEndpoint(rawBaseUrl: string): string {
  const base = normalizeAiBaseUrl(rawBaseUrl).replace(/\/chat\/completions$/i, '');
  if (/\/models$/i.test(base)) return base;
  return `${base}/models`;
}

function validateEndpoint(endpoint: string): URL {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new AiError('invalid_url');
  }
  const host = url.hostname.toLowerCase();
  const isLocalhost = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocalhost)) {
    throw new AiError('invalid_url');
  }
  return url;
}

export function isValidAiBaseUrl(raw: string): boolean {
  if (!raw.trim()) return false;
  try {
    validateEndpoint(resolveAiChatEndpoint(raw));
    return true;
  } catch {
    return false;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

export function extractAiErrorMessage(parsed: unknown, fallbackText = ''): string | null {
  const root = asRecord(parsed);
  if (root) {
    const error = asRecord(root.error);
    if (error) {
      for (const key of ['message', 'detail', 'code', 'type']) {
        const value = error[key];
        if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 400);
      }
    }
    for (const key of ['message', 'detail', 'error']) {
      const value = root[key];
      if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 400);
    }
  }
  const text = fallbackText.trim();
  return text ? text.slice(0, 400) : null;
}

export function extractAiContent(parsed: unknown): string {
  const root = asRecord(parsed);
  if (!root) return '';
  const choices = Array.isArray(root.choices) ? root.choices : [];
  const first = asRecord(choices[0]);
  if (!first) return '';
  const message = asRecord(first.message);
  if (message) {
    const content = message.content;
    if (typeof content === 'string' && content.trim()) return content.trim();
    if (Array.isArray(content)) {
      const parts = content
        .map((part) => {
          if (typeof part === 'string') return part;
          const record = asRecord(part);
          return record && typeof record.text === 'string' ? record.text : '';
        })
        .join('');
      if (parts.trim()) return parts.trim();
    }
    if (typeof message.reasoning_content === 'string' && message.reasoning_content.trim()) {
      return message.reasoning_content.trim();
    }
  }
  if (typeof first.text === 'string' && first.text.trim()) return first.text.trim();
  return '';
}

/**
 * Accept the common OpenAI-compatible list shapes: `{ data: [...] }`,
 * `{ models: [...] }` (including Google's `models/...` names), and a bare array.
 * Entries may be strings or objects with `id`, `model`, or `name`.
 */
export function extractAiModels(parsed: unknown, maxModels = 500): string[] {
  const root = asRecord(parsed);
  const candidates = Array.isArray(parsed)
    ? parsed
    : root && Array.isArray(root.data)
      ? root.data
      : root && Array.isArray(root.models)
        ? root.models
        : [];
  const models: string[] = [];
  const seen = new Set<string>();
  for (const item of candidates) {
    let raw: unknown = item;
    if (asRecord(item)) {
      const record = asRecord(item)!;
      raw = record.id ?? record.model ?? record.name;
    }
    if (typeof raw !== 'string') continue;
    const id = raw.trim().slice(0, 200);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    models.push(id);
    if (models.length >= Math.max(1, maxModels)) break;
  }
  return models;
}

export interface RequestAiChatOptions {
  settings: AiSettings;
  apiKey: string;
  messages: AiChatMessage[];
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** A connection test only needs a valid 2xx response, even if the model spent its budget reasoning. */
  allowEmptyResponse?: boolean;
}

interface AiJsonRequestOptions {
  url: URL;
  apiKey: string;
  method: 'GET' | 'POST';
  body?: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

function waitForAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    // The transport may already have rejected; consume that rejection because this
    // helper rejects independently with its own cancellation error.
    void promise.catch(() => undefined);
    return Promise.reject(new Error('Request aborted'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error('Request aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', onAbort));
  });
}

async function requestAiJson(options: AiJsonRequestOptions): Promise<unknown> {
  const { apiKey, url } = options;
  if (options.signal?.aborted) throw new AiError('cancelled');
  const headers: Record<string, string> = {
    Accept: 'application/json',
    Authorization: `Bearer ${apiKey}`,
  };
  if (options.method === 'POST') headers['Content-Type'] = 'application/json';
  const host = url.hostname.toLowerCase();
  if (host === 'openrouter.ai' || host.endsWith('.openrouter.ai')) {
    headers['HTTP-Referer'] = 'https://localhost';
    headers['X-Title'] = 'MiBand Pulse';
  }

  let response;
  try {
    const request: AiHttpRequest = {
      url: url.toString(),
      method: options.method,
      headers,
      body: options.method === 'POST' ? (options.body ?? '') : '',
      timeoutMs: options.timeoutMs,
      signal: options.signal,
    };
    // Keep cancellation immediate even for pluggable transports (such as the
    // native bridge) that do not natively interrupt an in-flight request.
    response = await waitForAbort(getAiHttpTransport().request(request), options.signal);
  } catch (err) {
    if (options.signal?.aborted) throw new AiError('cancelled');
    const message = err instanceof Error ? err.message : String(err);
    if (/timed?\s*out|timeout/i.test(message)) {
      throw new AiError('timeout', message.slice(0, 300));
    }
    throw new AiError('network', message.slice(0, 300));
  }

  let parsed: unknown = null;
  let parsedOk = false;
  try {
    parsed = JSON.parse(response.text);
    parsedOk = true;
  } catch {
    parsedOk = false;
  }

  if (response.status < 200 || response.status >= 300) {
    const detail = extractAiErrorMessage(parsed, response.text);
    let code: AiErrorCode = 'unknown';
    if (response.status === 401 || response.status === 403) code = 'unauthorized';
    else if (response.status === 429) code = 'rate_limit';
    else if (response.status >= 500) code = 'server';
    else if (response.status === 400 || response.status === 404 || response.status === 422) {
      code = 'bad_request';
    }
    throw new AiError(code, detail ?? undefined, response.status);
  }

  if (!parsedOk) {
    const detail = extractAiErrorMessage(null, response.text);
    throw new AiError('bad_response', detail ?? undefined);
  }
  return parsed;
}

interface ChatPayloadStyle {
  tokenField: 'max_tokens' | 'max_completion_tokens';
  includeTemperature: boolean;
}

interface ChatPayloadOptions {
  model: string;
  messages: AiChatMessage[];
  maxTokens?: number;
  temperature?: number;
}

function buildAiChatRequestBody(options: ChatPayloadOptions, style: ChatPayloadStyle): string {
  const body: Record<string, unknown> = {
    model: options.model,
    messages: options.messages,
    stream: false,
    [style.tokenField]: options.maxTokens ?? 1400,
  };
  if (style.includeTemperature) body.temperature = options.temperature ?? 0.4;
  return JSON.stringify(body);
}

/**
 * Some models exposed by `/models` (notably OpenAI's o-series and newer
 * reasoning models) reject the classic `max_tokens` / custom-temperature
 * parameters. Adapt only when the provider explicitly reports that mismatch.
 */
function adaptChatPayloadForModel(error: AiError, style: ChatPayloadStyle): ChatPayloadStyle | null {
  if (error.code !== 'bad_request' || !error.detail) return null;
  const detail = error.detail.toLowerCase();
  if (
    style.tokenField === 'max_tokens' &&
    detail.includes('max_tokens') &&
    (detail.includes('max_completion_tokens') ||
      /unsupported|not supported|unrecognized|unknown/.test(detail))
  ) {
    return { tokenField: 'max_completion_tokens', includeTemperature: false };
  }
  if (
    style.includeTemperature &&
    detail.includes('temperature') &&
    /unsupported|not supported|does not support|only the default|only default|must be 1\b/.test(detail)
  ) {
    return { ...style, includeTemperature: false };
  }
  return null;
}

export async function requestAiChat(options: RequestAiChatOptions): Promise<string> {
  const apiKey = options.apiKey.trim();
  if (!apiKey) throw new AiError('missing_key');
  const model = options.settings.model.trim();
  if (!model) throw new AiError('invalid_config');
  const url = validateEndpoint(resolveAiChatEndpoint(options.settings.baseUrl));
  const payloadOptions: ChatPayloadOptions = {
    model,
    messages: options.messages,
    maxTokens: options.maxTokens,
    temperature: options.temperature,
  };
  let style: ChatPayloadStyle = { tokenField: 'max_tokens', includeTemperature: true };
  let retries = 0;
  let parsed: unknown;
  for (;;) {
    try {
      parsed = await requestAiJson({
        url,
        apiKey,
        method: 'POST',
        body: buildAiChatRequestBody(payloadOptions, style),
        timeoutMs: options.timeoutMs ?? 120_000,
        signal: options.signal,
      });
      break;
    } catch (err) {
      if (!(err instanceof AiError)) throw err;
      const next = adaptChatPayloadForModel(err, style);
      if (!next || retries >= 2) throw err;
      style = next;
      retries += 1;
    }
  }
  const content = extractAiContent(parsed);
  if (!content && !options.allowEmptyResponse) throw new AiError('empty');
  return content;
}

export interface RequestAiModelsOptions {
  /** Only the endpoint settings are needed; the current model is deliberately irrelevant. */
  settings: Pick<AiSettings, 'provider' | 'baseUrl'>;
  apiKey: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** Fetch the provider's available models with an OpenAI-compatible `GET /models`. */
export async function requestAiModels(options: RequestAiModelsOptions): Promise<string[]> {
  const apiKey = options.apiKey.trim();
  if (!apiKey) throw new AiError('missing_key');
  const url = validateEndpoint(resolveAiModelsEndpoint(options.settings.baseUrl));
  const parsed = await requestAiJson({
    url,
    apiKey,
    method: 'GET',
    timeoutMs: options.timeoutMs ?? 30_000,
    signal: options.signal,
  });
  const models = extractAiModels(parsed);
  if (!models.length) throw new AiError('empty_models');
  return models;
}
