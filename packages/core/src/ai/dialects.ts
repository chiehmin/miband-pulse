import {
  AiError,
  type AiContentPart,
  type AiDialect,
  type AiFinishReason,
  type AiGenerateResponse,
  type AiMessage,
  type AiResponseFormat,
} from './types.js';
import { joinAiUrlPath } from './url.js';

const ANTHROPIC_VERSION = '2023-06-01';
const MAX_MODELS_LIST = 1000;

export interface OpenAiPayloadStyle {
  tokenField: 'max_tokens' | 'max_completion_tokens';
  includeTemperature: boolean;
}

export interface BuildChatRequestParams {
  dialect: AiDialect;
  baseUrl: string;
  apiKey: string;
  model: string;
  system?: string;
  messages: readonly AiMessage[];
  maxTokens: number;
  temperature: number;
  responseFormat?: AiResponseFormat;
  openAiStyle?: OpenAiPayloadStyle;
}

export interface BuiltAiRequest {
  url: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function toParts(content: string | readonly AiContentPart[]): readonly AiContentPart[] {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  return content;
}

export function isOpenRouterHost(urlStr: string): boolean {
  try {
    const host = new URL(urlStr).hostname.replace(/\.$/, '').toLowerCase();
    return host === 'openrouter.ai' || host.endsWith('.openrouter.ai');
  } catch {
    return false;
  }
}

/**
 * Strips inline `<think>...</think>` reasoning blocks emitted by some gateways (Ollama,
 * vLLM, DeepSeek-R1), including an unclosed trailing `<think>` block when truncated.
 */
export function stripThinkBlocks(raw: string): string {
  let out = raw;
  for (;;) {
    const lower = out.toLowerCase();
    const start = lower.indexOf('<think>');
    if (start < 0) break;
    const end = lower.indexOf('</think>', start + 7);
    if (end < 0) {
      out = out.slice(0, start);
      break;
    }
    out = `${out.slice(0, start)}${out.slice(end + 8)}`;
  }
  return out.trim();
}

export function buildDialectChatRequest(params: BuildChatRequestParams): BuiltAiRequest {
  const { dialect, baseUrl, apiKey, model, system, messages, maxTokens, temperature } = params;
  const trimmedKey = apiKey.trim();

  if (dialect === 'openai-chat') {
    const url = /\/chat\/completions$/i.test(baseUrl)
      ? baseUrl
      : joinAiUrlPath(baseUrl, '/chat/completions');
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };
    if (trimmedKey) headers.Authorization = `Bearer ${trimmedKey}`;
    if (isOpenRouterHost(url)) {
      headers['HTTP-Referer'] = 'https://cmwang.dev/miband-pulse';
      headers['X-Title'] = 'MiBand Pulse';
    }

    const wireMessages: Array<Record<string, unknown>> = [];
    if (system && system.trim()) {
      wireMessages.push({ role: 'system', content: system.trim() });
    }
    for (const msg of messages) {
      if (typeof msg.content === 'string') {
        wireMessages.push({ role: msg.role, content: msg.content });
      } else {
        const parts = msg.content.map((part) =>
          part.type === 'text'
            ? { type: 'text', text: part.text }
            : {
                type: 'image_url',
                image_url: { url: `data:${part.mimeType};base64,${part.base64}` },
              },
        );
        wireMessages.push({ role: msg.role, content: parts });
      }
    }

    const style = params.openAiStyle ?? { tokenField: 'max_tokens', includeTemperature: true };
    const body: Record<string, unknown> = {
      model,
      messages: wireMessages,
      stream: false,
      [style.tokenField]: maxTokens,
    };
    if (style.includeTemperature) body.temperature = temperature;
    if (params.responseFormat && typeof params.responseFormat === 'object') {
      body.response_format = { type: 'json_object' };
    }
    return { url, method: 'POST', headers, body: JSON.stringify(body) };
  }

  if (dialect === 'anthropic') {
    const url = /\/messages$/i.test(baseUrl) ? baseUrl : joinAiUrlPath(baseUrl, '/messages');
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'anthropic-version': ANTHROPIC_VERSION,
    };
    if (trimmedKey) headers['x-api-key'] = trimmedKey;

    const wireMessages = messages.map((msg) => {
      const parts = toParts(msg.content).map((part) =>
        part.type === 'text'
          ? { type: 'text', text: part.text }
          : {
              type: 'image',
              source: {
                type: 'base64',
                media_type: part.mimeType,
                data: part.base64,
              },
            },
      );
      return { role: msg.role, content: parts };
    });

    const body: Record<string, unknown> = {
      model,
      max_tokens: maxTokens,
      temperature,
      messages: wireMessages,
    };
    if (system && system.trim()) {
      body.system = system.trim();
    }
    return { url, method: 'POST', headers, body: JSON.stringify(body) };
  }

  // Gemini native REST API (always authenticates via `x-goog-api-key` header, never `?key=`).
  const cleanModel = model.replace(/^models\//i, '');
  const url = joinAiUrlPath(baseUrl, `/models/${encodeURIComponent(cleanModel)}:generateContent`);
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  if (trimmedKey) headers['x-goog-api-key'] = trimmedKey;

  const contents = messages.map((msg) => ({
    role: msg.role === 'assistant' ? 'model' : 'user',
    parts: toParts(msg.content).map((part) =>
      part.type === 'text'
        ? { text: part.text }
        : { inlineData: { mimeType: part.mimeType, data: part.base64 } },
    ),
  }));

  const generationConfig: Record<string, unknown> = {
    maxOutputTokens: maxTokens,
    temperature,
  };
  if (params.responseFormat && typeof params.responseFormat === 'object') {
    generationConfig.responseMimeType = 'application/json';
    if (params.responseFormat.geminiSchema) {
      generationConfig.responseSchema = params.responseFormat.geminiSchema;
    }
  }

  const body: Record<string, unknown> = {
    contents,
    generationConfig,
  };
  if (system && system.trim()) {
    body.systemInstruction = { parts: [{ text: system.trim() }] };
  }
  return { url, method: 'POST', headers, body: JSON.stringify(body) };
}

function mapFinishReason(raw: unknown): AiFinishReason {
  if (typeof raw !== 'string') return 'unknown';
  const norm = raw.trim().toLowerCase();
  if (norm === 'stop' || norm === 'end_turn' || norm === 'stop_sequence') return 'stop';
  if (norm === 'length' || norm === 'max_tokens') return 'length';
  if (
    norm === 'content_filter' ||
    norm === 'safety' ||
    norm === 'recitation' ||
    norm === 'blocklist' ||
    norm === 'prohibited_content' ||
    norm === 'refusal'
  ) {
    return 'content_filter';
  }
  return 'unknown';
}

export function extractProviderErrorMessage(parsed: unknown, fallbackText = ''): string | null {
  const root = asRecord(parsed);
  if (root) {
    const errObj = asRecord(root.error);
    if (errObj) {
      for (const key of ['message', 'detail', 'code', 'type', 'status']) {
        const v = errObj[key];
        if (typeof v === 'string' && v.trim()) return v.trim().slice(0, 400);
      }
    }
    for (const key of ['message', 'detail', 'error']) {
      const v = root[key];
      if (typeof v === 'string' && v.trim()) return v.trim().slice(0, 400);
    }
  }
  const text = fallbackText.trim();
  return text ? text.slice(0, 400) : null;
}

export function parseDialectChatResponse(
  dialect: AiDialect,
  parsed: unknown,
  options: { allowEmptyResponse?: boolean } = {},
): AiGenerateResponse {
  const root = asRecord(parsed);
  if (!root || root.error != null) {
    throw new AiError(
      'bad_response',
      extractProviderErrorMessage(parsed) ?? 'Unexpected AI response shape.',
    );
  }

  let text = '';
  let finishReason: AiFinishReason = 'unknown';
  let refusal: string | undefined;

  if (dialect === 'openai-chat') {
    if (!Array.isArray(root.choices) || root.choices.length === 0) {
      throw new AiError('bad_response', 'Missing choices in OpenAI-compatible response.');
    }
    const first = asRecord(root.choices[0]);
    if (!first) {
      throw new AiError('bad_response', 'Malformed choice in OpenAI-compatible response.');
    }
    finishReason = mapFinishReason(first.finish_reason);
    const msg = asRecord(first.message);
    if (msg) {
      if (typeof msg.refusal === 'string' && msg.refusal.trim()) {
        refusal = msg.refusal.trim();
      }
      if (typeof msg.content === 'string') {
        text = stripThinkBlocks(msg.content);
      } else if (Array.isArray(msg.content)) {
        const joined = msg.content
          .map((part) => {
            if (typeof part === 'string') return part;
            const rec = asRecord(part);
            if (!rec || typeof rec.text !== 'string') return '';
            if (rec.type === undefined || rec.type === 'text' || rec.type === 'output_text') {
              return rec.text;
            }
            return '';
          })
          .join('');
        text = stripThinkBlocks(joined);
      }
      // Do NOT silently fall back to `reasoning_content` as a final assistant reply.
    } else if (typeof first.text === 'string') {
      text = stripThinkBlocks(first.text);
    } else {
      throw new AiError('bad_response', 'Choice is missing message and text fields.');
    }
  } else if (dialect === 'anthropic') {
    if (!Array.isArray(root.content)) {
      throw new AiError('bad_response', 'Missing content blocks in Anthropic response.');
    }
    finishReason = mapFinishReason(root.stop_reason);
    const joined = root.content
      .map((block) => {
        const rec = asRecord(block);
        if (!rec || rec.type !== 'text' || typeof rec.text !== 'string') return '';
        return rec.text;
      })
      .join('');
    text = stripThinkBlocks(joined);
    if (!text && !options.allowEmptyResponse && finishReason === 'length') {
      throw new AiError('truncated', 'Model exhausted token budget before returning text.');
    }
  } else {
    // Gemini
    const promptFeedback = asRecord(root.promptFeedback);
    if (promptFeedback && typeof promptFeedback.blockReason === 'string' && promptFeedback.blockReason) {
      throw new AiError('content_filtered', `Blocked by provider: ${promptFeedback.blockReason}`);
    }
    if (!Array.isArray(root.candidates) || root.candidates.length === 0) {
      throw new AiError('bad_response', 'Missing candidates in Gemini response.');
    }
    const first = asRecord(root.candidates[0]);
    if (!first) {
      throw new AiError('bad_response', 'Malformed candidate in Gemini response.');
    }
    finishReason = mapFinishReason(first.finishReason);
    const content = asRecord(first.content);
    if (content && Array.isArray(content.parts)) {
      const joined = content.parts
        .map((part) => {
          const rec = asRecord(part);
          if (!rec || rec.thought === true || typeof rec.text !== 'string') return '';
          return rec.text;
        })
        .join('');
      text = stripThinkBlocks(joined);
    }
    if (!text && !options.allowEmptyResponse && finishReason === 'length') {
      throw new AiError('truncated', 'Model exhausted token budget before returning text.');
    }
  }

  if (refusal && !text) {
    throw new AiError('content_filtered', refusal);
  }
  if (finishReason === 'content_filter' && !text) {
    throw new AiError('content_filtered', 'Response blocked by provider safety filter.');
  }
  if (!text && !options.allowEmptyResponse && finishReason === 'length') {
    throw new AiError('truncated', 'Model exhausted token budget before returning text.');
  }
  if (!text && !options.allowEmptyResponse) {
    throw new AiError('empty', 'Provider returned an empty response.');
  }
  return { text, finishReason, ...(refusal ? { refusal } : {}) };
}

export function buildDialectModelsRequest(
  dialect: AiDialect,
  baseUrl: string,
  apiKey: string,
  options: { sort?: 'popularity' | 'default' } = {},
): BuiltAiRequest {
  const trimmedKey = apiKey.trim();
  const strippedBase = baseUrl.replace(/\/(?:chat\/completions|messages)$/i, '');
  const baseModelsUrl = /\/models$/i.test(strippedBase)
    ? strippedBase
    : joinAiUrlPath(strippedBase, '/models');
  const openRouter = dialect === 'openai-chat' && isOpenRouterHost(baseModelsUrl);
  // OpenRouter's /api/v1/models supports `?sort=top-weekly` for popularity ranking.
  const url =
    openRouter && options.sort !== 'default'
      ? `${baseModelsUrl}?sort=top-weekly`
      : baseModelsUrl;

  const headers: Record<string, string> = { Accept: 'application/json' };
  if (dialect === 'openai-chat') {
    if (trimmedKey) headers.Authorization = `Bearer ${trimmedKey}`;
    if (openRouter) {
      headers['HTTP-Referer'] = 'https://cmwang.dev/miband-pulse';
      headers['X-Title'] = 'MiBand Pulse';
    }
  } else if (dialect === 'anthropic') {
    headers['anthropic-version'] = ANTHROPIC_VERSION;
    if (trimmedKey) headers['x-api-key'] = trimmedKey;
  } else {
    if (trimmedKey) headers['x-goog-api-key'] = trimmedKey;
  }
  return { url, method: 'GET', headers };
}

export function parseDialectModelsResponse(
  dialect: AiDialect,
  parsed: unknown,
  options: { preserveOrder?: boolean } = {},
): string[] {
  const root = asRecord(parsed);
  if (root && root.error != null) {
    throw new AiError(
      'bad_response',
      extractProviderErrorMessage(parsed) ?? 'Unexpected AI models response.',
    );
  }
  const candidates = Array.isArray(parsed)
    ? parsed
    : root && Array.isArray(root.data)
      ? root.data
      : root && Array.isArray(root.models)
        ? root.models
        : [];
  const preserveOrder = Boolean(options.preserveOrder || dialect !== 'openai-chat');
  const entries: Array<{ id: string; created: number | null; index: number }> = [];
  const seen = new Set<string>();
  const distinctCreated = new Set<number>();
  for (const item of candidates) {
    let raw: unknown = item;
    let created: number | null = null;
    const rec = asRecord(item);
    if (rec) {
      if (
        dialect === 'gemini' &&
        Array.isArray(rec.supportedGenerationMethods) &&
        !rec.supportedGenerationMethods.includes('generateContent')
      ) {
        continue;
      }
      raw = rec.id ?? rec.name ?? rec.model;
      if (!preserveOrder && typeof rec.created === 'number' && Number.isFinite(rec.created)) {
        created = rec.created;
      }
    }
    if (typeof raw !== 'string') continue;
    let id = raw.trim().slice(0, 160);
    if (dialect === 'gemini') {
      id = id.replace(/^models\//i, '');
    }
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (created !== null && distinctCreated.size < 2) distinctCreated.add(created);
    entries.push({ id, created, index: entries.length });
    if (preserveOrder && entries.length >= MAX_MODELS_LIST) break;
  }
  if (!preserveOrder && distinctCreated.size >= 2) {
    entries.sort(
      (a, b) =>
        (b.created ?? Number.NEGATIVE_INFINITY) - (a.created ?? Number.NEGATIVE_INFINITY) ||
        a.index - b.index,
    );
  }
  return entries.slice(0, MAX_MODELS_LIST).map((e) => e.id);
}

/**
 * Adapts OpenAI-compatible payload parameters when a provider explicitly rejects
 * `max_tokens` or custom `temperature` (restricted strictly to HTTP 400 / 422).
 */
export function adaptOpenAiPayloadStyle(
  error: AiError,
  style: OpenAiPayloadStyle,
): OpenAiPayloadStyle | null {
  if (error.status !== 400 && error.status !== 422) return null;
  if (!error.detail) return null;
  const detail = error.detail.toLowerCase();
  if (
    style.tokenField === 'max_tokens' &&
    detail.includes('max_tokens') &&
    (detail.includes('max_completion_tokens') ||
      /unsupported|not supported|not allowed|unrecognized|unknown|extra_forbidden/.test(detail))
  ) {
    return { tokenField: 'max_completion_tokens', includeTemperature: false };
  }
  if (
    style.includeTemperature &&
    detail.includes('temperature') &&
    /unsupported|not supported|not allowed|does not support|only (?:the )?default|only \d+(?:\.\d+)? is allowed|must be \d|invalid temperature|extra_forbidden/.test(
      detail,
    )
  ) {
    return { ...style, includeTemperature: false };
  }
  return null;
}
