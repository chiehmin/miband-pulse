import {
  adaptOpenAiPayloadStyle,
  buildDialectChatRequest,
  buildDialectModelsRequest,
  extractProviderErrorMessage,
  isOpenRouterHost,
  parseDialectChatResponse,
  parseDialectModelsResponse,
  type OpenAiPayloadStyle,
} from './dialects.js';
import {
  AI_DEFAULT_TIMEOUT_MS,
  AI_MAX_REQUEST_BYTES,
  AiError,
  type AiDialect,
  type AiErrorCode,
  type AiGenerateResponse,
  type AiHttpTransport,
  type AiMessage,
  type AiModelsSortOrder,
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

    const totalTimeoutMs = options.timeoutMs ?? AI_DEFAULT_TIMEOUT_MS;
    const deadline = Date.now() + totalTimeoutMs;
    const maxTokens = options.maxTokens ?? 1600;
    const temperature = options.temperature ?? 0.4;
    let openAiStyle: OpenAiPayloadStyle = { tokenField: 'max_tokens', includeTemperature: true };
    let retries = 0;

    for (;;) {
      const remaining = deadline - Date.now();
      if (remaining < 1_000) {
        throw new AiError('timeout', 'Request exceeded total timeout deadline.');
      }
      const built = buildDialectChatRequest({
        dialect: options.dialect,
        baseUrl: validated.normalized,
        apiKey,
        model,
        system: options.system,
        messages: options.messages,
        maxTokens,
        temperature,
        responseFormat: options.responseFormat,
        openAiStyle,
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
        const scrubbed = new AiError(
          err.code,
          err.detail ? scrubAiSecrets(err.detail, [apiKey]).slice(0, 300) : undefined,
          err.status,
        );
        if (options.dialect === 'openai-chat' && retries < 2) {
          const nextStyle = adaptOpenAiPayloadStyle(scrubbed, openAiStyle);
          if (nextStyle) {
            openAiStyle = nextStyle;
            retries += 1;
            continue;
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
    options: Omit<AiClientGenerateOptions, 'messages' | 'system' | 'responseFormat'>,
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
      timeoutMs: options.timeoutMs ?? 45_000,
      allowEmptyResponse: true,
    });
    return {
      preview: res.text.trim().slice(0, 40),
      host: validated.host,
    };
  }
}
