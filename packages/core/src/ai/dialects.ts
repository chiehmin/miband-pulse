import {
  AiError,
  type AiContentPart,
  type AiDialect,
  type AiExplicitReasoningEffort,
  type AiFinishReason,
  type AiGenerateResponse,
  type AiMessage,
  type AiReasoningEffort,
  type AiResponseFormat,
} from './types.js';
import { joinAiUrlPath } from './url.js';

const ANTHROPIC_VERSION = '2023-06-01';
const MAX_MODELS_LIST = 1000;

export interface OpenAiPayloadStyle {
  tokenField: 'max_tokens' | 'max_completion_tokens';
  includeTemperature: boolean;
  /** OpenRouter-only fallback hint when retrying after empty truncation in `'auto'` mode. */
  reasoningEffort?: AiExplicitReasoningEffort;
}

export interface AiThinkingRequestConfig {
  effort: AiExplicitReasoningEffort;
  /** Dialect-specific wire variant: Gemini `'level'`/`'budget'`, Anthropic `'adaptive'`/`'budget'`/`'disabled'`. */
  mode?: 'level' | 'budget' | 'adaptive' | 'disabled';
  /** Gemini 3+ `thinkingLevel`; `'none'` starts at `'minimal'` and falls back to `'low'` if rejected. */
  geminiLevel?: 'minimal' | 'low' | 'medium' | 'high';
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
  includeTemperature?: boolean;
  responseFormat?: AiResponseFormat;
  openAiStyle?: OpenAiPayloadStyle;
  thinking?: AiThinkingRequestConfig | null;
}

export function resolveAnthropicBudgetTokens(
  effort: Exclude<AiExplicitReasoningEffort, 'none'>,
  maxTokens: number,
): number | null {
  const target = effort === 'low' ? 1024 : effort === 'medium' ? 4096 : 6144;
  const ratio = effort === 'low' ? 0.5 : effort === 'medium' ? 0.6 : 0.75;
  const budget = Math.min(target, Math.floor(maxTokens * ratio), maxTokens - 1);
  return budget >= 1024 ? budget : null;
}

export function createInitialThinkingConfig(
  dialect: AiDialect,
  model: string,
  effort: AiReasoningEffort | undefined,
): AiThinkingRequestConfig | null {
  if (!effort || effort === 'auto') return null;
  if (dialect === 'openai-chat') {
    return { effort };
  }
  const trimmed = model.trim();
  if (dialect === 'gemini') {
    const cleanModel = trimmed.replace(/^models\//i, '').toLowerCase();
    if (/^gemini-2(?:\.|-|$)/.test(cleanModel)) {
      return { effort, mode: 'budget' };
    }
    return {
      effort,
      mode: 'level',
      geminiLevel: effort === 'none' ? 'minimal' : effort,
    };
  }
  const cleanModel = trimmed.replace(/^anthropic\//i, '').toLowerCase();
  if (effort === 'none') {
    return { effort, mode: 'disabled' };
  }
  if (
    /^claude-(?:3(?:[.-]|$)|4(?:[.-](?:0|1|5|20\d{6}|sonnet|opus|haiku)(?:[.-]|$)|$))|^claude-(?:sonnet|opus|haiku)-4(?:[.-](?:0|1|5|20\d{6})(?:[.-]|$)|$)/.test(
      cleanModel,
    )
  ) {
    return { effort, mode: 'budget' };
  }
  return { effort, mode: 'adaptive' };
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
    const openRouter = isOpenRouterHost(url);
    if (openRouter) {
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
    const includeTemp = params.includeTemperature !== false && style.includeTemperature;
    if (includeTemp) body.temperature = temperature;
    const effectiveEffort = params.thinking?.effort ?? style.reasoningEffort;
    if (effectiveEffort) {
      if (openRouter) {
        body.reasoning = { effort: effectiveEffort };
      } else if (params.thinking?.effort) {
        body.reasoning_effort = effectiveEffort;
      }
    }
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
      messages: wireMessages,
    };
    let includeAnthropicTemp = params.includeTemperature !== false;
    if (params.thinking) {
      if (params.thinking.mode === 'disabled') {
        body.thinking = { type: 'disabled' };
      } else if (params.thinking.mode === 'budget' && params.thinking.effort !== 'none') {
        const budgetTokens = resolveAnthropicBudgetTokens(params.thinking.effort, maxTokens);
        if (budgetTokens !== null) {
          body.thinking = { type: 'enabled', budget_tokens: budgetTokens };
          includeAnthropicTemp = false;
        }
      } else if (params.thinking.mode === 'adaptive') {
        body.thinking = { type: 'adaptive' };
        body.output_config = { effort: params.thinking.effort };
        includeAnthropicTemp = false;
      }
    }
    if (includeAnthropicTemp) body.temperature = temperature;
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
  };
  if (params.includeTemperature !== false) {
    generationConfig.temperature = temperature;
  }
  if (params.thinking) {
    if (params.thinking.mode === 'budget') {
      const budget =
        params.thinking.effort === 'none'
          ? 0
          : params.thinking.effort === 'low'
            ? Math.min(1024, Math.floor(maxTokens * 0.5))
            : params.thinking.effort === 'medium'
              ? Math.min(4096, Math.floor(maxTokens * 0.6))
              : Math.min(8192, Math.floor(maxTokens * 0.75));
      generationConfig.thinkingConfig = { thinkingBudget: Math.max(0, budget) };
    } else if (params.thinking.mode === 'level' && params.thinking.geminiLevel) {
      generationConfig.thinkingConfig = { thinkingLevel: params.thinking.geminiLevel };
    }
  }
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

export function extractProviderErrorMessage(
  parsed: unknown,
  fallbackText = '',
  depth = 0,
): string | null {
  const root = asRecord(parsed);
  if (root) {
    const errObj = asRecord(root.error);
    if (errObj) {
      for (const key of ['message', 'detail', 'code', 'type', 'status']) {
        const v = errObj[key];
        if (typeof v === 'string' && v.trim()) {
          const trimmed = v.trim();
          // OpenRouter wraps upstream HTTP 400/422 errors as `message: "Provider returned error"`
          // with the real upstream payload serialized in `error.metadata.raw`.
          if (depth === 0 && key === 'message' && /^provider returned error$/i.test(trimmed)) {
            const raw = asRecord(errObj.metadata)?.raw;
            if (typeof raw === 'string' && raw.trim()) {
              let innerParsed: unknown = null;
              if (raw.length <= 65_536) {
                try {
                  innerParsed = JSON.parse(raw);
                } catch {
                  innerParsed = null;
                }
              }
              const innerMsg = extractProviderErrorMessage(innerParsed, raw.slice(0, 1024), 1);
              if (innerMsg) return innerMsg.slice(0, 400);
            }
          }
          return trimmed.slice(0, 400);
        }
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

const MAX_TOKENS_LADDER = [8192, 4096, 2048, 1600, 1024] as const;
const MIN_ADAPTED_MAX_TOKENS = 256;
const INT_TOKEN = '(\\d{1,3}(?:,\\d{3})+|\\d{1,7})(?!\\d|,\\d)';
const UNSAFE_PARAM_RE =
  /(?:unsupported|unrecognized|unknown)\s+(?:request\s+)?(?:parameter|argument|field|name)|extra_forbidden/;
const UNSUPPORTED_TEMP_RE =
  /unsupported|not supported|not allowed|does not support|only (?:the )?(?:default|set to 1)|may only be set to 1|only \d+(?:\.\d+)? is allowed|must be \d|invalid temperature|extra_forbidden/;
const THINKING_ERROR_RE =
  /\b(?:reasoning|reasoning_effort|reasoningeffort|thinking|thinkingconfig|thinking_config|thinkinglevel|thinking_level|thinkingbudget|thinking_budget|output_config|outputconfig|budget_tokens|budgettokens|effort)\b|supported_efforts/;
const REVERSED_BUDGET_RE =
  /(?:budget_?tokens|thinking_?budget)[^.,;]{0,80}(?:less than|greater than|exceed|at most|too large|<=)/;
const AFFORD_RE = new RegExp(`can only afford\\s+${INT_TOKEN}`);
const CONTEXT_LEN_RE = new RegExp(`maximum context length(?:\\s+is)?[:\\s]+${INT_TOKEN}`);
const PROMPT_TOKENS_RE = new RegExp(`\\(\\s*${INT_TOKEN}\\s+in the (?:messages|prompt)`);
const STRICT_LESS_RE = new RegExp(`(?:strictly\\s+)?less than(?!\\s+or\\s+equal)\\s+${INT_TOKEN}`);
const BETWEEN_RE = new RegExp(`\\bbetween\\s+${INT_TOKEN}\\s+and\\s+${INT_TOKEN}`);
const INCLUSIVE_BOUND_PATTERNS = [
  new RegExp(`\\b(?:\\d{1,3}(?:,\\d{3})+|\\d{1,7})\\s*>\\s*${INT_TOKEN}`),
  new RegExp(`\\[\\s*(?:\\d{1,3}(?:,\\d{3})+|\\d{1,7})\\s*,\\s*${INT_TOKEN}\\s*\\]`),
  new RegExp(`(?:is|was|cannot be|can't be|must not be)\\s+greater than\\s+${INT_TOKEN}`),
  new RegExp(
    `maximum(?:\\s+(?:allowed(?:\\s+(?:value\\s+)?is)?|is|of|value(?:\\s+is)?|(?:output|completion)\\s+tokens(?:\\s+(?:exceeded|is))?))?[:\\s]+${INT_TOKEN}`,
  ),
  new RegExp(`\\bmax(?:imum)?\\s*[:=]\\s*${INT_TOKEN}`),
  new RegExp(
    `(?:at most|<=|less than or equal to|(?:supports?|allow(?:s|ed)?|limited to)\\s+up to)\\s*${INT_TOKEN}(?!\\s+(?:input|prompt)\\b)`,
  ),
];

function parseBoundInt(raw: string): number | null {
  const n = Number(raw.replaceAll(',', ''));
  return Number.isSafeInteger(n) ? n : null;
}

export function isUnsupportedTemperatureError(error: AiError): boolean {
  if (error.status !== 400 && error.status !== 422) return false;
  if (!error.detail) return false;
  const detail = error.detail.toLowerCase();
  return detail.includes('temperature') && UNSUPPORTED_TEMP_RE.test(detail);
}

/**
 * Lowers `maxTokens` when a provider rejects the requested output ceiling (HTTP 400/422)
 * or OpenRouter's prepaid credit check reports a lower affordable token ceiling (HTTP 402
 * when `options.allow402` is true). Always returns an integer in `[256, currentMaxTokens - 1]`,
 * or `null`.
 */
export function adaptMaxTokensLimit(
  error: AiError,
  currentMaxTokens: number,
  options: { allow402?: boolean } = {},
): number | null {
  if (error.status !== 400 && error.status !== 422 && error.status !== 402) return null;
  if (!error.detail || currentMaxTokens <= MIN_ADAPTED_MAX_TOKENS) return null;
  const detail = error.detail.toLowerCase();

  if (error.status === 402) {
    if (!options.allow402 || !detail.includes('token')) return null;
    const afford = AFFORD_RE.exec(detail);
    if (!afford) return null;
    const n = parseBoundInt(afford[1]);
    return n !== null && n >= MIN_ADAPTED_MAX_TOKENS && n < currentMaxTokens ? n : null;
  }

  // Let `adaptOpenAiPayloadStyle` / `adaptThinkingOnError` handle unsupported/replaced parameter
  // names and reversed thinking-budget errors before stepping `max_tokens` downward.
  if (
    (detail.includes('max_tokens') && detail.includes('max_completion_tokens')) ||
    UNSAFE_PARAM_RE.test(detail) ||
    REVERSED_BUDGET_RE.test(detail)
  ) {
    return null;
  }

  const mentionsContextOverflow =
    detail.includes('context length') && detail.includes('completion');
  if (mentionsContextOverflow) {
    const ctxMatch = CONTEXT_LEN_RE.exec(detail);
    const promptMatch = PROMPT_TOKENS_RE.exec(detail);
    if (ctxMatch && promptMatch) {
      const ctx = parseBoundInt(ctxMatch[1]);
      const prompt = parseBoundInt(promptMatch[1]);
      if (ctx !== null && prompt !== null) {
        const room = ctx - prompt;
        return room >= MIN_ADAPTED_MAX_TOKENS && room < currentMaxTokens ? room : null;
      }
    }
    for (const step of MAX_TOKENS_LADDER) {
      if (step < currentMaxTokens) return step;
    }
    return null;
  }

  const mentionsTokenField =
    /max_tokens|max_completion_tokens|max_output_tokens|maxoutputtokens|max(?:imum)? (?:output|completion) tokens/.test(
      detail,
    );
  if (!mentionsTokenField) return null;

  const isRangeOrLimitError =
    /too (?:large|high|big)|exceed|(?:is|was|cannot be|can't be|must not be)\s+greater than|at most|maximum(?:\s+(?:output|completion)\s+tokens)?|valid range|\bbetween\s+\d|must be <=|less than or equal to|(?:must|should)\s+be\s+(?:strictly\s+)?less than|<=|\b(?:\d{1,3}(?:,\d{3})+|\d{1,7})\s*>\s*\d|out of range|(?:supports?|allow(?:s|ed)?|limited to)\s+up to\s+\d/.test(
      detail,
    );
  if (!isRangeOrLimitError) return null;

  const strictLess = STRICT_LESS_RE.exec(detail);
  if (strictLess) {
    const n = parseBoundInt(strictLess[1]);
    if (n === null) return null;
    const bound = n - 1;
    return bound >= MIN_ADAPTED_MAX_TOKENS && bound < currentMaxTokens ? bound : null;
  }

  const between = BETWEEN_RE.exec(detail);
  if (between) {
    const n = parseBoundInt(between[2]);
    return n !== null && n >= MIN_ADAPTED_MAX_TOKENS && n < currentMaxTokens ? n : null;
  }

  for (const re of INCLUSIVE_BOUND_PATTERNS) {
    const match = re.exec(detail);
    if (!match) continue;
    const n = parseBoundInt(match[1]);
    return n !== null && n >= MIN_ADAPTED_MAX_TOKENS && n < currentMaxTokens ? n : null;
  }

  for (const step of MAX_TOKENS_LADDER) {
    if (step < currentMaxTokens) return step;
  }
  return null;
}

export function adaptThinkingOnError(
  dialect: AiDialect,
  error: AiError,
  current: AiThinkingRequestConfig | null,
  triedModes: ReadonlySet<string>,
  maxTokens: number,
): { handled: false } | { handled: true; next: AiThinkingRequestConfig | null } {
  if (!current || (error.status !== 400 && error.status !== 422) || !error.detail) {
    return { handled: false };
  }
  const detail = error.detail.toLowerCase();
  if (!THINKING_ERROR_RE.test(detail)) {
    return { handled: false };
  }
  const mentionsRejectedValue = /\b(?:none|minimal)\b/.test(detail);
  const paramRejected =
    UNSAFE_PARAM_RE.test(detail) ||
    (!mentionsRejectedValue &&
      /(?:does\s+not|doesn't|not)\s+support(?:ed)?\s+(?:the\s+)?(?:reasoning|reasoning_?effort|thinking|effort)\b|\b(?:reasoning|reasoning_?effort|thinking|thinking_?config|thinking_?level|thinking_?budget|output_?config)\b[^.,;]{0,20}\b(?:is\s+)?(?:not\s+supported|unsupported)\b/.test(
        detail,
      ));

  if (dialect === 'openai-chat') {
    if (
      current.effort === 'none' &&
      !paramRejected &&
      !triedModes.has('low') &&
      /mandatory|cannot be disabled|cannot disable|must be enabled|unsupported[_ ]value|allowed values|\bsupported(?:\s+|_)(?:values|efforts|levels|options)\b/.test(
        detail,
      )
    ) {
      return { handled: true, next: { effort: 'low' } };
    }
    return { handled: true, next: null };
  }

  if (dialect === 'gemini') {
    if (current.mode === 'level') {
      if (
        current.geminiLevel === 'minimal' &&
        !triedModes.has('level:low') &&
        !UNSAFE_PARAM_RE.test(detail) &&
        /\bminimal\b/.test(detail) &&
        !/thinking_?budget|thinking_?config(?!\.thinking_?level\b)|unknown|unrecognized/.test(
          detail,
        )
      ) {
        return { handled: true, next: { effort: 'none', mode: 'level', geminiLevel: 'low' } };
      }
      if (
        /thinking_?level/.test(detail) &&
        /thinking_?budget|unknown|unrecognized|unsupported|not supported/.test(detail) &&
        !triedModes.has('budget')
      ) {
        return { handled: true, next: { effort: current.effort, mode: 'budget' } };
      }
      if (
        current.geminiLevel === 'minimal' &&
        !triedModes.has('level:low') &&
        !paramRejected &&
        !/thinking_?config(?!\.thinking_?level\b)/.test(detail)
      ) {
        return { handled: true, next: { effort: 'none', mode: 'level', geminiLevel: 'low' } };
      }
      return { handled: true, next: null };
    }
    if (current.mode === 'budget') {
      if (
        current.effort === 'none' &&
        !triedModes.has('budget:low') &&
        !UNSAFE_PARAM_RE.test(detail) &&
        /(?:thinking_?budget|\bbudget\b)[^.,;]{0,20}\b0\b(?!\.\d)|(?:^|[^\w.])0\b[^.,;]{0,20}(?:thinking_?budget|\bbudget\b)/.test(
          detail,
        ) &&
        !/thinking_?level|thinking_?config(?!\.thinking_?budget\b)|deprecated|unknown|unrecognized/.test(
          detail,
        )
      ) {
        return { handled: true, next: { effort: 'low', mode: 'budget' } };
      }
      if (
        /thinking_?budget/.test(detail) &&
        /thinking_?level|deprecated|unsupported|not supported|unrecognized|unknown/.test(detail) &&
        !triedModes.has('level')
      ) {
        return {
          handled: true,
          next: {
            effort: current.effort,
            mode: 'level',
            geminiLevel: current.effort === 'none' ? 'minimal' : current.effort,
          },
        };
      }
      if (
        current.effort === 'none' &&
        !paramRejected &&
        !triedModes.has('budget:low') &&
        /mandatory|cannot be disabled|cannot disable|must be|only works in thinking|\bbudget\b/.test(
          detail,
        )
      ) {
        return { handled: true, next: { effort: 'low', mode: 'budget' } };
      }
      return { handled: true, next: null };
    }
    return { handled: true, next: null };
  }

  // Anthropic
  if (current.mode === 'adaptive' && current.effort !== 'none') {
    if (
      !triedModes.has('budget') &&
      resolveAnthropicBudgetTokens(current.effort, maxTokens) !== null &&
      /adaptive|output_config|outputconfig|effort|unknown|unrecognized|unsupported|invalid/.test(
        detail,
      )
    ) {
      return { handled: true, next: { effort: current.effort, mode: 'budget' } };
    }
    return { handled: true, next: null };
  }
  if (current.mode === 'budget') {
    if (!triedModes.has('adaptive') && /deprecated|adaptive|budget_tokens/.test(detail)) {
      return { handled: true, next: { effort: current.effort, mode: 'adaptive' } };
    }
    return { handled: true, next: null };
  }
  return { handled: true, next: null };
}

/**
 * Adapts OpenAI-compatible payload parameters when a provider explicitly rejects
 * `max_tokens`, custom `temperature`, or `reasoning` hints (strictly HTTP 400 / 422).
 */
export function adaptOpenAiPayloadStyle(
  error: AiError,
  style: OpenAiPayloadStyle,
): OpenAiPayloadStyle | null {
  if (error.status !== 400 && error.status !== 422) return null;
  if (!error.detail) return null;
  const detail = error.detail.toLowerCase();
  if (style.reasoningEffort && (detail.includes('reasoning') || detail.includes('effort'))) {
    const { reasoningEffort: _omitted, ...rest } = style;
    return rest;
  }
  if (
    style.tokenField === 'max_tokens' &&
    detail.includes('max_tokens') &&
    (detail.includes('max_completion_tokens') ||
      /unsupported|not supported|not allowed|unrecognized|unknown|extra_forbidden/.test(detail))
  ) {
    const { reasoningEffort } = style;
    return {
      tokenField: 'max_completion_tokens',
      includeTemperature: false,
      ...(reasoningEffort ? { reasoningEffort } : {}),
    };
  }
  if (style.includeTemperature && isUnsupportedTemperatureError(error)) {
    return { ...style, includeTemperature: false };
  }
  return null;
}
