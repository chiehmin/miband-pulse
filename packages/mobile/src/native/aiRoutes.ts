import {
  AI_CHAT_MAX_TOKENS,
  AI_MAX_API_KEY_LEN,
  AI_MAX_CHAT_ANSWER_LENGTH,
  AI_MAX_CHAT_INPUT_LENGTH,
  AI_MAX_MODEL_LEN,
  AI_MAX_SNAPSHOT_CHARS,
  AI_MEAL_ESTIMATE_MAX_TOKENS,
  AI_MEAL_ESTIMATE_TIMEOUT_MS,
  AiClient,
  AiError,
  buildHealthChatSystemPrompt,
  buildMealVisionPrompt,
  getAiProviderPreset,
  hasInvalidAiApiKeyChars,
  isAiDialect,
  isAiProfileConsentedForOrigin,
  isAiProfileReady,
  isAiProviderPresetId,
  isAiReasoningEffort,
  MEAL_ESTIMATE_RESPONSE_FORMAT,
  MEAL_MAX_PHOTO_BYTES,
  normalizeAiProfileId,
  normalizeMealId,
  normalizeUpsertAiProfileInput,
  parseJpegDataUrl,
  parseMealEstimateResponse,
  resolveActiveVisionTarget,
  selectRecentCompletedPairs,
  validateAiBaseUrl,
  type AiHttpTransport,
  type MobilePlatform,
} from '@miband-pulse/core';
import type { MobileAiRuntimeOptions, MobileAiStore } from './aiStore';
import type { MobileMealStore } from './mealStore';

export interface MobileAiRouteHandler {
  handle(
    method: string,
    path: string,
    body: Record<string, unknown>,
    signal?: AbortSignal | null,
  ): Promise<{ handled: true; value: unknown } | { handled: false }>;
  abortAll(): void;
}

function safeDecodeSegment(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

export function createMobileAiRouteHandler(options: {
  aiStore: MobileAiStore;
  aiTransport: AiHttpTransport;
  mealStore: MobileMealStore;
  platform: MobilePlatform;
}): MobileAiRouteHandler {
  const { aiStore, aiTransport, mealStore, platform } = options;
  const client = new AiClient(aiTransport);
  // On native Android/iOS, ATS & usesCleartextTraffic="false" require HTTPS;
  // private HTTPS hosts (e.g. Tailscale/LAN proxy) remain opt-in per profile.
  const runtimeOpts: MobileAiRuntimeOptions = {
    localNetworkAllowed: true,
    localHttpSupported: platform === 'web',
  };
  const activeControllers = new Set<AbortController>();

  async function withManagedAbort<T>(
    callerSignal: AbortSignal | null | undefined,
    fn: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const ctrl = new AbortController();
    const onCallerAbort = () => ctrl.abort();
    if (callerSignal) {
      if (callerSignal.aborted) {
        ctrl.abort();
        throw new AiError('cancelled', 'Request cancelled.');
      }
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
    activeControllers.add(ctrl);
    try {
      return await fn(ctrl.signal);
    } finally {
      activeControllers.delete(ctrl);
      callerSignal?.removeEventListener('abort', onCallerAbort);
    }
  }

  function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) {
      void promise.catch(() => undefined);
      return Promise.reject(new AiError('cancelled', 'Request cancelled.'));
    }
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(new AiError('cancelled', 'Request cancelled.'));
      signal.addEventListener('abort', onAbort, { once: true });
      promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
    });
  }

  async function resolveDraftCredentials(
    body: Record<string, unknown>,
    opts: { requireModel: boolean },
    signal: AbortSignal,
  ) {
    if (signal.aborted) throw new AiError('cancelled', 'Request cancelled.');
    const rawProfileId = typeof body.profileId === 'string' ? normalizeAiProfileId(body.profileId) : null;
    const existing = rawProfileId ? await raceWithAbort(aiStore.getProfile(rawProfileId), signal) : null;
    if (signal.aborted) throw new AiError('cancelled', 'Request cancelled.');
    if (rawProfileId && !existing && !body.baseUrl) {
      throw new AiError('not_found', 'AI profile not found.');
    }
    const presetId = isAiProviderPresetId(body.presetId)
      ? body.presetId
      : (existing?.presetId ?? null);
    if (!presetId) throw new AiError('invalid_config', 'Invalid AI provider preset.');
    const preset = getAiProviderPreset(presetId);
    const dialect =
      presetId === 'custom' && isAiDialect(body.dialect)
        ? body.dialect
        : presetId === 'custom' && existing
          ? existing.dialect
          : preset.dialect;
    const allowLocalNetwork =
      body.allowLocalNetwork === true ||
      (body.allowLocalNetwork === undefined && existing?.allowLocalNetwork === true);

    const rawUrl =
      typeof body.baseUrl === 'string' && body.baseUrl.trim() ? body.baseUrl : existing?.baseUrl;
    const urlRes = validateAiBaseUrl(rawUrl, {
      allowLocalNetwork,
      allowLocalHttp:
        runtimeOpts.localHttpSupported && (preset.allowLocalHttp === true || presetId === 'custom'),
    });
    if (!urlRes.ok) throw new AiError('invalid_url', urlRes.error);

    const model =
      typeof body.model === 'string' && body.model.trim()
        ? body.model.trim()
        : (existing?.model ?? '');
    if (opts.requireModel && !model) {
      throw new AiError('invalid_config', 'Model name is required.');
    }
    if (model.length > AI_MAX_MODEL_LEN) {
      throw new AiError('invalid_config', 'Model name is too long.');
    }

    let apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
    if (apiKey.length > AI_MAX_API_KEY_LEN) {
      throw new AiError('invalid_config', 'API key is too long.');
    }
    if (apiKey && hasInvalidAiApiKeyChars(apiKey)) {
      throw new AiError('invalid_config', 'API key contains invalid characters.');
    }
    if (!apiKey && existing) {
      if (signal.aborted) throw new AiError('cancelled', 'Request cancelled.');
      apiKey = (await raceWithAbort(aiStore.getKeyForOrigin(existing.id, urlRes.origin), signal)) ?? '';
      if (signal.aborted) throw new AiError('cancelled', 'Request cancelled.');
    }
    if (preset.requiresApiKey && !apiKey) {
      const originChanged = Boolean(existing && existing.keyOrigin && existing.keyOrigin !== urlRes.origin);
      throw new AiError(
        'missing_key',
        originChanged
          ? 'Endpoint origin changed. Enter the API key for the new endpoint.'
          : 'API key is required.',
      );
    }
    return {
      dialect,
      baseUrl: urlRes.normalized,
      origin: urlRes.origin,
      model,
      apiKey,
      requiresApiKey: preset.requiresApiKey,
      allowLocalNetwork,
    };
  }

  return {
    abortAll() {
      for (const ctrl of [...activeControllers]) {
        ctrl.abort();
      }
      activeControllers.clear();
    },

    async handle(method, path, body, signal) {
      if (path !== '/api/ai' && !path.startsWith('/api/ai/')) {
        return { handled: false };
      }

      if (method === 'GET' && path === '/api/ai/state') {
        return { handled: true, value: await aiStore.getState(runtimeOpts) };
      }
      if (method === 'PUT' && path === '/api/ai/state') {
        const enabled = typeof body.enabled === 'boolean' ? body.enabled : undefined;
        let activeProfileId: string | null | undefined;
        if (body.activeProfileId === null || body.activeProfileId === '') {
          activeProfileId = null;
        } else if (typeof body.activeProfileId === 'string') {
          const norm = normalizeAiProfileId(body.activeProfileId);
          if (!norm) throw new AiError('invalid_config', 'Invalid activeProfileId.');
          activeProfileId = norm;
        }
        return { handled: true, value: await aiStore.updateState({ enabled, activeProfileId }, runtimeOpts) };
      }

      if (path.startsWith('/api/ai/profiles/')) {
        const tail = path.slice('/api/ai/profiles/'.length);
        if (method === 'DELETE' && tail.endsWith('/key')) {
          const decoded = safeDecodeSegment(tail.slice(0, -4));
          const id = decoded ? normalizeAiProfileId(decoded) : null;
          if (!id) throw new AiError('invalid_config', 'Invalid profile ID.');
          return { handled: true, value: { ok: true, state: await aiStore.clearProfileKey(id, runtimeOpts) } };
        }
        if (!tail.includes('/')) {
          const decoded = safeDecodeSegment(tail);
          const id = decoded ? normalizeAiProfileId(decoded) : null;
          if (!id) throw new AiError('invalid_config', 'Invalid profile ID.');
          if (method === 'PUT') {
            const normalized = normalizeUpsertAiProfileInput(body, { ...runtimeOpts, selfId: id });
            if (!normalized.ok) {
              const code = /url|https|local|private|loopback/i.test(normalized.error)
                ? 'invalid_url'
                : 'invalid_config';
              throw new AiError(code, normalized.error);
            }
            const res = await aiStore.upsertProfile(id, normalized.value, runtimeOpts);
            return { handled: true, value: { ok: true, ...res } };
          }
          if (method === 'PATCH') {
            const rawEffort = body.reasoningEffort;
            const reasoningEffort =
              rawEffort === null || rawEffort === ''
                ? 'auto'
                : isAiReasoningEffort(rawEffort)
                  ? rawEffort
                  : null;
            if (!reasoningEffort) {
              throw new AiError('invalid_config', 'Invalid reasoningEffort.');
            }
            const res = await aiStore.updateProfileReasoningEffort(id, reasoningEffort, runtimeOpts);
            return { handled: true, value: { ok: true, ...res } };
          }
          if (method === 'DELETE') {
            return { handled: true, value: { ok: true, state: await aiStore.deleteProfile(id, runtimeOpts) } };
          }
        }
      }

      if (method === 'POST' && path === '/api/ai/test') {
        const result = await withManagedAbort(signal, async (sig) => {
          const resolved = await resolveDraftCredentials(body, { requireModel: true }, sig);
          const out = await client.testConnection({
            ...resolved,
            allowLocalHttp: runtimeOpts.localHttpSupported,
            signal: sig,
          });
          return { ok: true, preview: out.preview, dialect: resolved.dialect, host: out.host };
        });
        return { handled: true, value: result };
      }

      if (method === 'POST' && path === '/api/ai/models') {
        const out = await withManagedAbort(signal, async (sig) => {
          const resolved = await resolveDraftCredentials(body, { requireModel: false }, sig);
          return client.listModelsWithMeta({
            ...resolved,
            allowLocalHttp: runtimeOpts.localHttpSupported,
            signal: sig,
          });
        });
        return { handled: true, value: { ok: true, models: out.models, sortOrder: out.sortOrder } };
      }

      if (method === 'GET' && path === '/api/ai/chat') {
        return { handled: true, value: { messages: await aiStore.listChatMessages() } };
      }

      if (method === 'DELETE' && path === '/api/ai/chat') {
        if (body.confirm !== true) {
          throw new Error('Confirmation required: pass {"confirm": true}.');
        }
        const deleted = await aiStore.clearChatMessages();
        return { handled: true, value: { ok: true, deleted } };
      }

      if (method === 'POST' && path === '/api/ai/chat') {
        const question = typeof body.question === 'string' ? body.question.trim() : '';
        if (!question || question.length > AI_MAX_CHAT_INPUT_LENGTH) {
          throw new AiError('bad_request', `Question must be 1–${AI_MAX_CHAT_INPUT_LENGTH} characters.`);
        }
        const lang = typeof body.lang === 'string' ? body.lang.trim() : 'en';
        const rawSnapshot = body.snapshot;
        if (!rawSnapshot || typeof rawSnapshot !== 'object' || Array.isArray(rawSnapshot)) {
          throw new AiError('bad_request', 'Health snapshot object is required.');
        }
        const snapshotJson = JSON.stringify(rawSnapshot);
        if (snapshotJson.length > AI_MAX_SNAPSHOT_CHARS) {
          throw new AiError('bad_request', 'Health snapshot exceeds maximum size.');
        }
        const state = await aiStore.getState(runtimeOpts);
        if (!state.enabled) throw new AiError('not_configured', 'AI assistant is disabled.');
        const requestedId = typeof body.profileId === 'string' ? normalizeAiProfileId(body.profileId) : null;
        const profile = requestedId
          ? state.profiles.find((p) => p.id === requestedId) ?? null
          : state.profiles.find((p) => p.id === state.activeProfileId) ?? null;
        if (!profile) throw new AiError('not_configured', 'AI assistant is not configured.');
        if (!isAiProfileConsentedForOrigin(profile)) {
          throw new AiError('consent_required', 'Consent is required for this AI endpoint.');
        }
        const apiKey = (await aiStore.getKeyForOrigin(profile.id, profile.origin)) ?? '';
        if (!isAiProfileReady(profile) || (profile.requiresApiKey && !apiKey)) {
          throw new AiError('missing_key', 'API key is missing for this AI endpoint.');
        }
        const preset = getAiProviderPreset(profile.presetId);
        const epochAtStart = aiStore.getChatEpoch();
        const history = selectRecentCompletedPairs(await aiStore.listChatMessages());
        const system = buildHealthChatSystemPrompt(lang, snapshotJson);

        const result = await withManagedAbort(signal, (sig) =>
          client.generate({
            dialect: profile.dialect,
            baseUrl: profile.baseUrl,
            apiKey,
            requiresApiKey: profile.requiresApiKey,
            allowLocalNetwork: profile.allowLocalNetwork,
            allowLocalHttp:
              runtimeOpts.localHttpSupported &&
              (preset.allowLocalHttp === true || profile.presetId === 'custom'),
            model: profile.model,
            system,
            messages: [...history, { role: 'user', content: question }],
            maxTokens: AI_CHAT_MAX_TOKENS,
            temperature: 0.4,
            reasoningEffort: profile.reasoningEffort,
            signal: sig,
          }),
        );
        if (signal?.aborted) {
          throw new AiError('cancelled', 'Request cancelled.');
        }
        const trimmedAnswer =
          result.text.length > AI_MAX_CHAT_ANSWER_LENGTH
            ? `${result.text.slice(0, AI_MAX_CHAT_ANSWER_LENGTH - 1)}…`
            : result.text;
        const stored = await aiStore.appendChatTurnIfEpoch(
          epochAtStart,
          {
            question,
            answer: trimmedAnswer,
            profileId: profile.id,
            model: profile.model,
          },
          Date.now(),
          () => Boolean(signal?.aborted),
        );
        if (!stored) {
          throw new AiError('cancelled', 'Conversation was cleared while generating.');
        }
        return { handled: true, value: { ok: true, ...stored, finishReason: result.finishReason } };
      }

      if (method === 'POST' && path === '/api/ai/estimate-meal') {
        const lang = typeof body.lang === 'string' ? body.lang.trim() : 'en';
        let jpegBase64: string | null = null;
        if (typeof body.photoDataUrl === 'string' && body.photoDataUrl.trim()) {
          const decoded = parseJpegDataUrl(body.photoDataUrl, MEAL_MAX_PHOTO_BYTES);
          if (!decoded) throw new AiError('bad_request', 'Invalid JPEG photoDataUrl.');
          jpegBase64 = decoded.base64;
        } else if (typeof body.mealId === 'string') {
          const mealId = normalizeMealId(body.mealId);
          if (!mealId) throw new AiError('bad_request', 'Invalid mealId.');
          const rawBase64 = (await mealStore.getPhotoBase64?.(mealId)) ?? null;
          if (!rawBase64) throw new AiError('not_found', 'Meal photo not found.');
          const decoded = parseJpegDataUrl(`data:image/jpeg;base64,${rawBase64}`, MEAL_MAX_PHOTO_BYTES);
          if (!decoded) throw new AiError('bad_request', 'Stored meal photo is invalid or exceeds maximum size.');
          jpegBase64 = decoded.base64;
        } else {
          throw new AiError('bad_request', 'Provide photoDataUrl or mealId.');
        }

        const state = await aiStore.getState(runtimeOpts);
        if (!state.enabled) throw new AiError('not_configured', 'AI assistant is disabled.');
        const requestedId = typeof body.profileId === 'string' ? normalizeAiProfileId(body.profileId) : null;
        const target = resolveActiveVisionTarget(state.profiles, requestedId ?? state.activeProfileId);
        if (!target) {
          throw new AiError('not_configured', 'No consented vision-capable AI model is configured.');
        }
        const { profile, model } = target;
        const apiKey = (await aiStore.getKeyForOrigin(profile.id, profile.origin)) ?? '';
        if (profile.requiresApiKey && !apiKey) {
          throw new AiError('missing_key', 'API key is missing for the vision AI endpoint.');
        }
        const preset = getAiProviderPreset(profile.presetId);
        const { system, userText } = buildMealVisionPrompt(lang);

        const result = await withManagedAbort(signal, (sig) =>
          client.generate({
            dialect: profile.dialect,
            baseUrl: profile.baseUrl,
            apiKey,
            requiresApiKey: profile.requiresApiKey,
            allowLocalNetwork: profile.allowLocalNetwork,
            allowLocalHttp:
              runtimeOpts.localHttpSupported &&
              (preset.allowLocalHttp === true || profile.presetId === 'custom'),
            model,
            system,
            messages: [
              {
                role: 'user',
                content: [
                  { type: 'image', mimeType: 'image/jpeg', base64: jpegBase64 },
                  { type: 'text', text: userText },
                ],
              },
            ],
            maxTokens: AI_MEAL_ESTIMATE_MAX_TOKENS,
            temperature: 0.2,
            reasoningEffort: profile.reasoningEffort,
            responseFormat: preset.supportsJsonSchema ? MEAL_ESTIMATE_RESPONSE_FORMAT : 'text',
            timeoutMs: AI_MEAL_ESTIMATE_TIMEOUT_MS,
            signal: sig,
          }),
        );
        const estimate = parseMealEstimateResponse(result.text, {
          model,
          presetId: profile.presetId,
          nowSec: Math.floor(Date.now() / 1000),
        });
        if (!estimate) {
          throw new AiError(
            result.finishReason === 'length' ? 'truncated' : 'bad_response',
            result.finishReason === 'length'
              ? 'AI exhausted token budget before completing the meal estimate.'
              : 'AI returned an unparseable meal estimate.',
          );
        }
        return { handled: true, value: { ok: true, estimate } };
      }

      throw new Error(`Unsupported standalone AI route: ${method} ${path}`);
    },
  };
}
