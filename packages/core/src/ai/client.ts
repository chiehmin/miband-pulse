import {
  adaptMaxTokensLimit,
  adaptOpenAiPayloadStyle,
  adaptThinkingOnError,
  buildDialectChatRequest,
  buildDialectModelsRequest,
  createInitialThinkingConfig,
  extractProviderErrorMessage,
  isOpenRouterHost,
  isUnsupportedTemperatureError,
  parseDialectChatResponse,
  parseDialectModelsResponse,
  resolveAnthropicBudgetTokens,
  type AiThinkingRequestConfig,
  type OpenAiPayloadStyle,
} from './dialects.js';
import {
  AI_CHAT_MAX_TOKENS,
  AI_DEFAULT_TIMEOUT_MS,
  AI_MAX_REQUEST_BYTES,
  AI_MAX_RETRY_TOKENS,
  AiError,
  type AiDialect,
  type AiErrorCode,
  type AiGenerateResponse,
  type AiHttpTransport,
  type AiMessage,
  type AiModelsSortOrder,
  type AiReasoningEffort,
  type AiResponseFormat,
} from './types.js';
import { scrubAiSecrets, validateAiBaseUrl } from './url.js';

export interface AiClientGenerateOptions {
  dialect: AiDialect;
  baseUrl: string;
  apiKey: string;
  requiresApiKey: boolean;
  allowLocalNetwork?: boolean;
  allowLocalHttp?: boolean;
  model: string;
  system?: string;
  messages: readonly AiMessage[];
  maxTokens?: number;
  temperature?: number;
  reasoningEffort?: AiReasoningEffort;
  timeoutMs?: number;
  responseFormat?: AiResponseFormat;
  allowEmptyResponse?: boolean;
  signal?: AbortSignal;
}

export interface AiClientListModelsOptions {
  dialect: AiDialect;
  baseUrl: string;
  apiKey: string;
  requiresApiKey: boolean;
  allowLocalNetwork?: boolean;
  allowLocalHttp?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}

function waitForAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    void promise.catch(() => undefined);
    return Promise.reject(new AiError('cancelled', 'Request cancelled.'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new AiError('cancelled', 'Request cancelled.'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', onAbort));
  });
}

function estimateUtf8Bytes(str: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(str).byteLength;
  }
  return str.length * 2;
}

export class AiClient {
  constructor(private readonly transport: AiHttpTransport) {}

  private async executeJson(params: {
    url: string;
    method: 'GET' | 'POST';
    headers: Record<string, string>;
    body?: string;
    timeoutMs: number;
    allowLocalNetwork: boolean;
    apiKey: string;
    signal?: AbortSignal;
  }): Promise<unknown> {
    if (params.signal?.aborted) {
      throw new AiError('cancelled', 'Request cancelled.');
    }
    if (params.body && estimateUtf8Bytes(params.body) > AI_MAX_REQUEST_BYTES) {
      throw new AiError('bad_request', 'AI request payload exceeds maximum size limit.');
    }
    const timeoutMs = Math.max(1_000, Math.min(params.timeoutMs, 300_000));

    let response;
    try {
      response = await waitForAbort(
        this.transport.request({
          url: params.url,
          method: params.method,
          headers: params.headers,
          body: params.body,
          timeoutMs,
          allowLocalNetwork: params.allowLocalNetwork,
          signal: params.signal,
        }),
        params.signal,
      );
    } catch (err) {
      if (params.signal?.aborted || (err instanceof AiError && err.code === 'cancelled')) {
        throw new AiError('cancelled', 'Request cancelled.');
      }
      if (err instanceof AiError) {
        throw new AiError(
          err.code,
          err.detail ? scrubAiSecrets(err.detail, [params.apiKey]) : undefined,
          err.status,
        );
      }
      const rawMsg = err instanceof Error ? err.message : String(err);
      const safeMsg = scrubAiSecrets(rawMsg, [params.apiKey]).slice(0, 300);
      if (/\[timeout\]|timed?\s*out|timeout/i.test(rawMsg)) {
        throw new AiError('timeout', safeMsg);
      }
      throw new AiError('network', safeMsg);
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
      const rawDetail = extractProviderErrorMessage(parsed, response.text);
      const detail = rawDetail ? scrubAiSecrets(rawDetail, [params.apiKey]).slice(0, 300) : undefined;
      let code: AiErrorCode = 'unknown';
      if (response.status === 401 || response.status === 403) code = 'unauthorized';
      else if (response.status === 404) code = 'not_found';
      else if (response.status === 429) code = 'rate_limit';
      else if (response.status >= 500) code = 'server';
      else if (response.status === 400 || response.status === 422) code = 'bad_request';
      throw new AiError(code, detail, response.status);
    }

    if (!parsedOk) {
      const rawDetail = extractProviderErrorMessage(null, response.text);
      const detail = rawDetail ? scrubAiSecrets(rawDetail, [params.apiKey]).slice(0, 300) : undefined;
      throw new AiError('bad_response', detail ?? 'Provider returned non-JSON response.');
    }
    return parsed;
  }

  async generate(options: AiClientGenerateOptions): Promise<AiGenerateResponse> {
    const apiKey = options.apiKey.trim();
    if (options.requiresApiKey && !apiKey) {
      throw new AiError('missing_key', 'API key is required for this endpoint.');
    }
    const model = options.model.trim();
    if (!model) {
      throw new AiError('invalid_config', 'Model name is required.');
    }
    const validated = validateAiBaseUrl(options.baseUrl, {
      allowLocalNetwork: options.allowLocalNetwork,
      allowLocalHttp: options.allowLocalHttp,
    });
    if (!validated.ok) {
      throw new AiError('invalid_url', validated.error);
    }

    const rawTimeout = options.timeoutMs;
    const totalTimeoutMs = Math.max(
      1_000,
      Math.min(Number.isFinite(rawTimeout) ? (rawTimeout as number) : AI_DEFAULT_TIMEOUT_MS, 300_000),
    );
    const deadline = Date.now() + totalTimeoutMs;
    const rawMaxTokens = options.maxTokens;
    let currentMaxTokens = Math.max(
      1,
      Math.floor(Number.isFinite(rawMaxTokens) ? (rawMaxTokens as number) : AI_CHAT_MAX_TOKENS),
    );
    const temperature = options.temperature ?? 0.4;
    let includeTemperature = true;
    const openRouter =
      options.dialect === 'openai-chat' && isOpenRouterHost(validated.normalized);
    let openAiStyle: OpenAiPayloadStyle = { tokenField: 'max_tokens', includeTemperature: true };
    const explicitEffort =
      options.reasoningEffort && options.reasoningEffort !== 'auto'
        ? options.reasoningEffort
        : undefined;
    let thinking: AiThinkingRequestConfig | null = createInitialThinkingConfig(
      options.dialect,
      model,
      explicitEffort,
    );
    const triedThinkingModes = new Set<string>();
    const MAX_PARAM_RETRIES = 4;
    let paramRetries = 0;
    let retriedTruncated = false;
    let truncatedRetryLoweredThinking = false;
    let truncatedAtTokens: number | null = null;
    let reasoningRejected = false;
    let maxTokensCeiling: number | null = null;
    let lastTruncatedError: AiError | null = null;
    let attempt = 0;
    const seenConfigs = new Set<string>();
    const effectiveWireState = (
      tokens: number,
      style: OpenAiPayloadStyle,
      th: AiThinkingRequestConfig | null,
      tempOn: boolean,
    ): { th: AiThinkingRequestConfig | null; tempOn: boolean } => {
      if (options.dialect === 'anthropic' && th) {
        if (th.mode === 'budget' && th.effort !== 'none') {
          if (resolveAnthropicBudgetTokens(th.effort, tokens) === null) {
            return { th: null, tempOn };
          }
          return { th, tempOn: false };
        }
        if (th.mode === 'adaptive') {
          return { th, tempOn: false };
        }
      }
      if (options.dialect === 'openai-chat') {
        return { th, tempOn: tempOn && style.includeTemperature };
      }
      return { th, tempOn };
    };
    const configKey = (
      tokens: number,
      style: OpenAiPayloadStyle,
      th: AiThinkingRequestConfig | null,
      tempOn: boolean,
    ) => {
      const eff = effectiveWireState(tokens, style, th, tempOn);
      return `${tokens}|${style.tokenField}|${eff.tempOn ? '1' : '0'}|${
        eff.th ? `${eff.th.effort}:${eff.th.mode ?? ''}:${eff.th.geminiLevel ?? ''}` : ''
      }`;
    };
    const ensureDeadlineForRetry = (): boolean => {
      if (deadline - Date.now() >= 1_000) return true;
      if (retriedTruncated && lastTruncatedError) throw lastTruncatedError;
      throw new AiError('timeout', 'Request exceeded total timeout deadline.');
    };

    for (;;) {
      const remaining = attempt === 0 ? Math.max(1_000, deadline - Date.now()) : deadline - Date.now();
      if (attempt > 0 && remaining < 1_000) {
        if (retriedTruncated && lastTruncatedError) throw lastTruncatedError;
        throw new AiError('timeout', 'Request exceeded total timeout deadline.');
      }
      attempt += 1;
      const eff = effectiveWireState(currentMaxTokens, openAiStyle, thinking, includeTemperature);
      seenConfigs.add(configKey(currentMaxTokens, openAiStyle, thinking, includeTemperature));
      if (eff.th) {
        triedThinkingModes.add(eff.th.effort);
        if (eff.th.mode) {
          triedThinkingModes.add(eff.th.mode);
          triedThinkingModes.add(`${eff.th.mode}:${eff.th.geminiLevel ?? eff.th.effort}`);
        }
      }
      const built = buildDialectChatRequest({
        dialect: options.dialect,
        baseUrl: validated.normalized,
        apiKey,
        model,
        system: options.system,
        messages: options.messages,
        maxTokens: currentMaxTokens,
        temperature,
        includeTemperature,
        responseFormat: options.responseFormat,
        openAiStyle,
        thinking,
      });

      try {
        const parsed = await this.executeJson({
          ...built,
          timeoutMs: remaining,
          allowLocalNetwork: options.allowLocalNetwork === true,
          apiKey,
          signal: options.signal,
        });
        return parseDialectChatResponse(options.dialect, parsed, {
          allowEmptyResponse: options.allowEmptyResponse,
        });
      } catch (err) {
        if (!(err instanceof AiError)) throw err;
        if (options.signal?.aborted || err.code === 'cancelled') {
          throw new AiError('cancelled', 'Request cancelled.');
        }
        const scrubbed = new AiError(
          err.code,
          err.detail ? scrubAiSecrets(err.detail, [apiKey]).slice(0, 300) : undefined,
          err.status,
        );

        // Reasoning-by-default models can exhaust the entire output token budget before
        // emitting visible text. Retry once with a higher ceiling (and, on OpenRouter when
        // the user left thinking level on 'auto', a `low` effort hint) when >= 10 s remain.
        if (
          scrubbed.code === 'truncated' &&
          !options.allowEmptyResponse &&
          !retriedTruncated &&
          deadline - Date.now() >= 10_000
        ) {
          let nextMax =
            currentMaxTokens < AI_MAX_RETRY_TOKENS
              ? Math.min(AI_MAX_RETRY_TOKENS, currentMaxTokens * 2)
              : currentMaxTokens;
          if (maxTokensCeiling !== null) {
            nextMax = Math.min(nextMax, maxTokensCeiling);
          }
          const lowerToLow =
            openRouter && !explicitEffort && !thinking && !reasoningRejected;
          const nextThinking: AiThinkingRequestConfig | null = lowerToLow
            ? { effort: 'low' }
            : thinking;
          const nextKey = configKey(nextMax, openAiStyle, nextThinking, includeTemperature);
          if (!seenConfigs.has(nextKey)) {
            retriedTruncated = true;
            truncatedRetryLoweredThinking = lowerToLow;
            truncatedAtTokens = currentMaxTokens;
            lastTruncatedError = scrubbed;
            currentMaxTokens = nextMax;
            thinking = nextThinking;
            continue;
          }
        }

        const nextMax = adaptMaxTokensLimit(scrubbed, currentMaxTokens, {
          allow402: openRouter,
        });
        if (nextMax !== null) {
          maxTokensCeiling =
            maxTokensCeiling === null ? nextMax : Math.min(maxTokensCeiling, nextMax);
          const allowsPostTruncated =
            !retriedTruncated ||
            truncatedAtTokens === null ||
            (truncatedRetryLoweredThinking && thinking?.effort === 'low'
              ? nextMax >= truncatedAtTokens
              : nextMax > truncatedAtTokens);
          const nextKey = configKey(nextMax, openAiStyle, thinking, includeTemperature);
          if (allowsPostTruncated && paramRetries < MAX_PARAM_RETRIES && !seenConfigs.has(nextKey)) {
            ensureDeadlineForRetry();
            currentMaxTokens = nextMax;
            paramRetries += 1;
            continue;
          }
          if (retriedTruncated && lastTruncatedError) {
            throw lastTruncatedError;
          }
        }

        // Adapt parameter names (`max_tokens -> max_completion_tokens`) and unsupported
        // `temperature` BEFORE `adaptThinkingOnError`, so errors like "temperature is not
        // supported with reasoning models" drop `temperature` instead of stripping `thinking`.
        if (options.dialect === 'openai-chat') {
          const nextStyle = adaptOpenAiPayloadStyle(scrubbed, openAiStyle);
          if (nextStyle) {
            const nextTemp: boolean = includeTemperature && nextStyle.includeTemperature;
            const nextKey = configKey(currentMaxTokens, nextStyle, thinking, nextTemp);
            if (paramRetries < MAX_PARAM_RETRIES && !seenConfigs.has(nextKey)) {
              ensureDeadlineForRetry();
              openAiStyle = nextStyle;
              includeTemperature = nextTemp;
              paramRetries += 1;
              continue;
            }
          }
        } else if (eff.tempOn && isUnsupportedTemperatureError(scrubbed)) {
          const nextKey = configKey(currentMaxTokens, openAiStyle, thinking, false);
          if (paramRetries < MAX_PARAM_RETRIES && !seenConfigs.has(nextKey)) {
            ensureDeadlineForRetry();
            includeTemperature = false;
            paramRetries += 1;
            continue;
          }
        }

        const thinkingAdapt = adaptThinkingOnError(
          options.dialect,
          scrubbed,
          eff.th,
          triedThinkingModes,
          currentMaxTokens,
        );
        if (thinkingAdapt.handled) {
          const nextThinking = thinkingAdapt.next;
          const droppedRetryLowered =
            truncatedRetryLoweredThinking && thinking !== null && nextThinking === null;
          if (nextThinking === null) reasoningRejected = true;
          const allowsPostTruncated =
            !droppedRetryLowered ||
            truncatedAtTokens === null ||
            currentMaxTokens > truncatedAtTokens;
          const nextKey = configKey(currentMaxTokens, openAiStyle, nextThinking, includeTemperature);
          if (allowsPostTruncated && paramRetries < MAX_PARAM_RETRIES && !seenConfigs.has(nextKey)) {
            ensureDeadlineForRetry();
            thinking = nextThinking;
            if (droppedRetryLowered) truncatedRetryLoweredThinking = false;
            paramRetries += 1;
            continue;
          }
          if (retriedTruncated && droppedRetryLowered && lastTruncatedError) {
            throw lastTruncatedError;
          }
        }

        // Opaque HTTP 400/422 (or unaffordable OpenRouter HTTP 402 with <256 tokens remaining)
        // on a post-truncation retry: drop any retry-added `low` reasoning hint once if the
        // budget is still strictly higher than Attempt 1, otherwise preserve `truncated`.
        if (
          retriedTruncated &&
          lastTruncatedError &&
          openRouter &&
          scrubbed.status === 402 &&
          scrubbed.detail &&
          /token/i.test(scrubbed.detail) &&
          /can only afford/i.test(scrubbed.detail)
        ) {
          throw lastTruncatedError;
        }
        if (retriedTruncated && (scrubbed.status === 400 || scrubbed.status === 422)) {
          if (truncatedRetryLoweredThinking && thinking !== null) {
            reasoningRejected = true;
            truncatedRetryLoweredThinking = false;
            const nextKey = configKey(currentMaxTokens, openAiStyle, null, includeTemperature);
            if (
              (truncatedAtTokens === null || currentMaxTokens > truncatedAtTokens) &&
              paramRetries < MAX_PARAM_RETRIES &&
              !seenConfigs.has(nextKey) &&
              deadline - Date.now() >= 1_000
            ) {
              thinking = null;
              paramRetries += 1;
              continue;
            }
          }
          if (lastTruncatedError) {
            throw lastTruncatedError;
          }
        }

        throw scrubbed;
      }
    }
  }

  async listModels(options: AiClientListModelsOptions): Promise<string[]> {
    const res = await this.listModelsWithMeta(options);
    return res.models;
  }

  async listModelsWithMeta(
    options: AiClientListModelsOptions,
  ): Promise<{ models: string[]; sortOrder: AiModelsSortOrder }> {
    const apiKey = options.apiKey.trim();
    if (options.requiresApiKey && !apiKey) {
      throw new AiError('missing_key', 'API key is required for this endpoint.');
    }
    const validated = validateAiBaseUrl(options.baseUrl, {
      allowLocalNetwork: options.allowLocalNetwork,
      allowLocalHttp: options.allowLocalHttp,
    });
    if (!validated.ok) {
      throw new AiError('invalid_url', validated.error);
    }

    const rawTimeout = options.timeoutMs;
    const totalTimeoutMs = Math.max(
      1_000,
      Math.min(Number.isFinite(rawTimeout) ? (rawTimeout as number) : 30_000, 300_000),
    );
    const deadline = Date.now() + totalTimeoutMs;
    const openRouter =
      options.dialect === 'openai-chat' && isOpenRouterHost(validated.normalized);
    let usedPopularitySort = openRouter;
    let built = buildDialectModelsRequest(options.dialect, validated.normalized, apiKey, {
      sort: openRouter ? 'popularity' : 'default',
    });
    let parsed: unknown;
    try {
      parsed = await this.executeJson({
        ...built,
        timeoutMs: totalTimeoutMs,
        allowLocalNetwork: options.allowLocalNetwork === true,
        apiKey,
        signal: options.signal,
      });
    } catch (err) {
      if (
        usedPopularitySort &&
        err instanceof AiError &&
        err.code === 'bad_request' &&
        err.status === 400
      ) {
        if (options.signal?.aborted) {
          throw new AiError('cancelled', 'Request cancelled.');
        }
        const remaining = deadline - Date.now();
        if (remaining < 1_000) {
          throw new AiError('timeout', 'Request exceeded total timeout deadline.');
        }
        usedPopularitySort = false;
        built = buildDialectModelsRequest(options.dialect, validated.normalized, apiKey, {
          sort: 'default',
        });
        parsed = await this.executeJson({
          ...built,
          timeoutMs: remaining,
          allowLocalNetwork: options.allowLocalNetwork === true,
          apiKey,
          signal: options.signal,
        });
      } else {
        throw err;
      }
    }
    let models: string[];
    try {
      models = parseDialectModelsResponse(options.dialect, parsed, {
        preserveOrder: usedPopularitySort || options.dialect !== 'openai-chat',
      });
    } catch (err) {
      if (err instanceof AiError) {
        throw new AiError(
          err.code,
          err.detail ? scrubAiSecrets(err.detail, [apiKey]).slice(0, 300) : undefined,
          err.status,
        );
      }
      throw err;
    }
    if (models.length === 0) {
      throw new AiError('empty_models', 'Provider returned no selectable models.');
    }
    return { models, sortOrder: usedPopularitySort ? 'popularity' : 'default' };
  }

  async testConnection(
    options: Omit<AiClientGenerateOptions, 'messages' | 'system' | 'responseFormat' | 'reasoningEffort'>,
  ): Promise<{ preview: string; host: string }> {
    const validated = validateAiBaseUrl(options.baseUrl, {
      allowLocalNetwork: options.allowLocalNetwork,
      allowLocalHttp: options.allowLocalHttp,
    });
    if (!validated.ok) {
      throw new AiError('invalid_url', validated.error);
    }
    const res = await this.generate({
      ...options,
      messages: [{ role: 'user', content: 'Reply with the single word OK.' }],
      maxTokens: 16,
      temperature: 0,
      reasoningEffort: 'auto',
      timeoutMs: options.timeoutMs ?? 45_000,
      allowEmptyResponse: true,
    });
    return {
      preview: res.text.trim().slice(0, 40),
      host: validated.host,
    };
  }
}
