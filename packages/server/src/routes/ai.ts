import type { Hono } from 'hono';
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
} from '@miband-pulse/core';
import { createServerAiHttpTransport } from '../ai/httpTransport.js';
import type { AppEnv, RouteDeps } from '../http/types.js';
import { readJsonObject } from '../http/validation.js';
import { AiRepoError } from '../storage/aiRepo.js';

const AI_RATE_WINDOW_MS = 60_000;
const AI_RATE_MAX_PER_USER = 30;

function mapAiErrorStatus(err: AiError): 400 | 401 | 403 | 404 | 422 | 429 | 499 | 502 | 504 {
  switch (err.code) {
    case 'missing_key':
    case 'invalid_url':
    case 'invalid_config':
    case 'not_configured':
    case 'bad_request':
      return 400;
    case 'consent_required':
      return 403;
    case 'unauthorized':
      return 400; // Upstream provider auth failure — do NOT return 401 (would log user out of MiBand Pulse!)
    case 'not_found':
      return 404;
    case 'rate_limit':
      return 429;
    case 'timeout':
      return 504;
    case 'cancelled':
      return 499;
    case 'content_filtered':
      return 422;
    default:
      return 502;
  }
}

export function registerAiRoutes(
  app: Hono<AppEnv>,
  deps: RouteDeps,
  transport: AiHttpTransport = createServerAiHttpTransport(),
): void {
  const { db, config } = deps;
  const client = new AiClient(transport);
  const localNetworkAllowed = Boolean(config.allowAiLocalNetwork);
  const localHttpSupported = localNetworkAllowed;
  const runtimeOpts = { localNetworkAllowed, localHttpSupported };
  const rateBuckets = new Map<string, number[]>();

  function checkAiRateLimit(userId: string): { allowed: true } | { allowed: false; retryAfterSec: number } {
    const now = Date.now();
    const cutoff = now - AI_RATE_WINDOW_MS;
    const fresh = (rateBuckets.get(userId) ?? []).filter((ts) => ts > cutoff);
    if (fresh.length >= AI_RATE_MAX_PER_USER) {
      rateBuckets.set(userId, fresh);
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((fresh[0] + AI_RATE_WINDOW_MS - now) / 1000)),
      };
    }
    fresh.push(now);
    rateBuckets.set(userId, fresh);
    if (rateBuckets.size > 512) {
      for (const [k, list] of rateBuckets.entries()) {
        if (list.length === 0 || list[list.length - 1] <= cutoff) rateBuckets.delete(k);
      }
    }
    return { allowed: true };
  }

  function resolveDraftCredentials(
    userId: string,
    body: Record<string, unknown>,
    opts: { requireModel: boolean },
  ):
    | {
        ok: true;
        dialect: 'openai-chat' | 'anthropic' | 'gemini';
        baseUrl: string;
        origin: string;
        model: string;
        apiKey: string;
        requiresApiKey: boolean;
        allowLocalNetwork: boolean;
      }
    | { ok: false; code: string; error: string; status: 400 | 404 } {
    const rawProfileId = typeof body.profileId === 'string' ? normalizeAiProfileId(body.profileId) : null;
    const existing = rawProfileId ? db.ai.getProfile(userId, rawProfileId) : null;
    if (rawProfileId && !existing && !body.baseUrl) {
      return { ok: false, code: 'not_found', error: 'AI profile not found.', status: 404 };
    }

    const presetId = isAiProviderPresetId(body.presetId)
      ? body.presetId
      : (existing?.presetId ?? null);
    if (!presetId) {
      return { ok: false, code: 'invalid_config', error: 'Invalid AI provider preset.', status: 400 };
    }
    const preset = getAiProviderPreset(presetId);
    const dialect =
      presetId === 'custom' && isAiDialect(body.dialect)
        ? body.dialect
        : presetId === 'custom' && existing
          ? existing.dialect
          : preset.dialect;
    const allowLocalNetwork =
      (body.allowLocalNetwork === true || (body.allowLocalNetwork === undefined && existing?.allowLocalNetwork === true)) &&
      localNetworkAllowed;
    if (body.allowLocalNetwork === true && !localNetworkAllowed) {
      return {
        ok: false,
        code: 'invalid_url',
        error: 'Local/private network AI endpoints are disabled on this server (set ALLOW_AI_LOCAL_NETWORK=true to opt in).',
        status: 400,
      };
    }

    const rawUrl = typeof body.baseUrl === 'string' && body.baseUrl.trim() ? body.baseUrl : existing?.baseUrl;
    const urlRes = validateAiBaseUrl(rawUrl, {
      allowLocalNetwork,
      allowLocalHttp: localHttpSupported && (preset.allowLocalHttp === true || presetId === 'custom'),
    });
    if (!urlRes.ok) {
      return { ok: false, code: 'invalid_url', error: urlRes.error, status: 400 };
    }

    const model =
      typeof body.model === 'string' && body.model.trim()
        ? body.model.trim()
        : (existing?.model ?? '');
    if (opts.requireModel && !model) {
      return { ok: false, code: 'invalid_config', error: 'Model name is required.', status: 400 };
    }
    if (model.length > AI_MAX_MODEL_LEN) {
      return { ok: false, code: 'invalid_config', error: 'Model name is too long.', status: 400 };
    }

    const explicitKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
    if (explicitKey.length > AI_MAX_API_KEY_LEN) {
      return { ok: false, code: 'invalid_config', error: 'API key is too long.', status: 400 };
    }
    if (explicitKey && hasInvalidAiApiKeyChars(explicitKey)) {
      return { ok: false, code: 'invalid_config', error: 'API key contains invalid characters.', status: 400 };
    }
    let apiKey = explicitKey;
    if (!apiKey && existing) {
      // Strictly origin-bound: changing baseUrl origin never reuses the saved key.
      apiKey = db.ai.getDecryptedKeyForOrigin(userId, existing.id, urlRes.origin) ?? '';
    }
    if (preset.requiresApiKey && !apiKey) {
      const originChanged = Boolean(existing && existing.keyOrigin && existing.keyOrigin !== urlRes.origin);
      return {
        ok: false,
        code: 'missing_key',
        error: originChanged
          ? 'Endpoint origin changed. Enter the API key for the new endpoint.'
          : 'API key is required.',
        status: 400,
      };
    }

    return {
      ok: true,
      dialect,
      baseUrl: urlRes.normalized,
      origin: urlRes.origin,
      model,
      apiKey,
      requiresApiKey: preset.requiresApiKey,
      allowLocalNetwork,
    };
  }

  app.get('/api/ai/state', (c) => {
    const userId = c.get('userId');
    return c.json(db.ai.getState(userId, runtimeOpts));
  });

  app.put('/api/ai/state', async (c) => {
    const userId = c.get('userId');
    const parsed = await readJsonObject(c);
    if (!parsed.ok) return c.json({ error: 'Invalid JSON request body.' }, 400);
    if (!db.users.getUserById(userId)) return c.json({ error: 'Unauthorized.' }, 401);
    const body = parsed.data;
    const enabled = typeof body.enabled === 'boolean' ? body.enabled : undefined;
    let activeProfileId: string | null | undefined;
    if (body.activeProfileId === null || body.activeProfileId === '') {
      activeProfileId = null;
    } else if (typeof body.activeProfileId === 'string') {
      const norm = normalizeAiProfileId(body.activeProfileId);
      if (!norm) return c.json({ code: 'invalid_config', error: 'Invalid activeProfileId.' }, 400);
      activeProfileId = norm;
    }
    try {
      return c.json(db.ai.updateState(userId, { enabled, activeProfileId }, runtimeOpts));
    } catch (err) {
      if (err instanceof AiRepoError) return c.json({ code: err.code, error: err.message }, err.status);
      throw err;
    }
  });

  app.put('/api/ai/profiles/:id', async (c) => {
    const userId = c.get('userId');
    const id = normalizeAiProfileId(c.req.param('id') ?? '');
    if (!id) return c.json({ code: 'invalid_config', error: 'Invalid profile ID.' }, 400);
    const parsed = await readJsonObject(c);
    if (!parsed.ok) return c.json({ code: 'bad_request', error: 'Invalid JSON request body.' }, 400);
    if (!db.users.getUserById(userId)) return c.json({ error: 'Unauthorized.' }, 401);
    const normalized = normalizeUpsertAiProfileInput(parsed.data, {
      ...runtimeOpts,
      selfId: id,
    });
    if (!normalized.ok) {
      const code = /url|https|local|private|loopback/i.test(normalized.error)
        ? 'invalid_url'
        : 'invalid_config';
      return c.json({ code, error: normalized.error }, 400);
    }
    try {
      const res = db.ai.upsertProfile(userId, id, normalized.value, runtimeOpts);
      return c.json({ ok: true, ...res });
    } catch (err) {
      if (err instanceof AiRepoError) return c.json({ code: err.code, error: err.message }, err.status);
      throw err;
    }
  });

  app.patch('/api/ai/profiles/:id', async (c) => {
    const userId = c.get('userId');
    const id = normalizeAiProfileId(c.req.param('id') ?? '');
    if (!id) return c.json({ code: 'invalid_config', error: 'Invalid profile ID.' }, 400);
    const parsed = await readJsonObject(c);
    if (!parsed.ok) return c.json({ code: 'bad_request', error: 'Invalid JSON request body.' }, 400);
    if (!db.users.getUserById(userId)) return c.json({ error: 'Unauthorized.' }, 401);
    const rawEffort = parsed.data.reasoningEffort;
    const reasoningEffort =
      rawEffort === null || rawEffort === ''
        ? 'auto'
        : isAiReasoningEffort(rawEffort)
          ? rawEffort
          : null;
    if (!reasoningEffort) {
      return c.json({ code: 'invalid_config', error: 'Invalid reasoningEffort.' }, 400);
    }
    try {
      const res = db.ai.updateProfileReasoningEffort(userId, id, reasoningEffort, runtimeOpts);
      return c.json({ ok: true, ...res });
    } catch (err) {
      if (err instanceof AiRepoError) return c.json({ code: err.code, error: err.message }, err.status);
      throw err;
    }
  });

  app.delete('/api/ai/profiles/:id/key', (c) => {
    const userId = c.get('userId');
    const id = normalizeAiProfileId(c.req.param('id') ?? '');
    if (!id) return c.json({ code: 'invalid_config', error: 'Invalid profile ID.' }, 400);
    try {
      return c.json({ ok: true, state: db.ai.clearProfileKey(userId, id, runtimeOpts) });
    } catch (err) {
      if (err instanceof AiRepoError) return c.json({ code: err.code, error: err.message }, err.status);
      throw err;
    }
  });

  app.delete('/api/ai/profiles/:id', (c) => {
    const userId = c.get('userId');
    const id = normalizeAiProfileId(c.req.param('id') ?? '');
    if (!id) return c.json({ code: 'invalid_config', error: 'Invalid profile ID.' }, 400);
    try {
      return c.json({ ok: true, state: db.ai.deleteProfile(userId, id, runtimeOpts) });
    } catch (err) {
      if (err instanceof AiRepoError) return c.json({ code: err.code, error: err.message }, err.status);
      throw err;
    }
  });

  app.post('/api/ai/test', async (c) => {
    const userId = c.get('userId');
    const limit = checkAiRateLimit(userId);
    if (!limit.allowed) {
      c.header('Retry-After', String(limit.retryAfterSec));
      return c.json({ code: 'rate_limit', error: 'Too many AI requests. Please wait a moment.' }, 429);
    }
    const parsed = await readJsonObject(c);
    if (!parsed.ok) return c.json({ error: 'Invalid JSON request body.' }, 400);
    if (!db.users.getUserById(userId)) return c.json({ error: 'Unauthorized.' }, 401);

    const resolved = resolveDraftCredentials(userId, parsed.data, { requireModel: true });
    if (!resolved.ok) return c.json({ code: resolved.code, error: resolved.error }, resolved.status);
    try {
      const out = await client.testConnection({
        ...resolved,
        allowLocalHttp: localHttpSupported,
        signal: c.req.raw.signal,
      });
      return c.json({ ok: true, preview: out.preview, dialect: resolved.dialect, host: out.host });
    } catch (err) {
      if (err instanceof AiError) {
        return c.json({ code: err.code, error: err.detail || err.message, status: err.status }, mapAiErrorStatus(err) as 400);
      }
      throw err;
    }
  });

  app.post('/api/ai/models', async (c) => {
    const userId = c.get('userId');
    const limit = checkAiRateLimit(userId);
    if (!limit.allowed) {
      c.header('Retry-After', String(limit.retryAfterSec));
      return c.json({ code: 'rate_limit', error: 'Too many AI requests. Please wait a moment.' }, 429);
    }
    const parsed = await readJsonObject(c);
    if (!parsed.ok) return c.json({ error: 'Invalid JSON request body.' }, 400);
    if (!db.users.getUserById(userId)) return c.json({ error: 'Unauthorized.' }, 401);

    const resolved = resolveDraftCredentials(userId, parsed.data, { requireModel: false });
    if (!resolved.ok) return c.json({ code: resolved.code, error: resolved.error }, resolved.status);
    try {
      const out = await client.listModelsWithMeta({
        ...resolved,
        allowLocalHttp: localHttpSupported,
        signal: c.req.raw.signal,
      });
      return c.json({ ok: true, models: out.models, sortOrder: out.sortOrder });
    } catch (err) {
      if (err instanceof AiError) {
        return c.json({ code: err.code, error: err.detail || err.message, status: err.status }, mapAiErrorStatus(err) as 400);
      }
      throw err;
    }
  });

  app.get('/api/ai/chat', (c) => {
    const userId = c.get('userId');
    return c.json({ messages: db.ai.listChatMessages(userId) });
  });

  app.delete('/api/ai/chat', async (c) => {
    const userId = c.get('userId');
    const parsed = await readJsonObject(c);
    if (!parsed.ok || parsed.data.confirm !== true) {
      return c.json({ error: 'Confirmation required: pass {"confirm": true}.' }, 400);
    }
    if (!db.users.getUserById(userId)) return c.json({ error: 'Unauthorized.' }, 401);
    const deleted = db.ai.clearChatMessages(userId);
    return c.json({ ok: true, deleted });
  });

  app.post('/api/ai/chat', async (c) => {
    const userId = c.get('userId');
    const limit = checkAiRateLimit(userId);
    if (!limit.allowed) {
      c.header('Retry-After', String(limit.retryAfterSec));
      return c.json({ code: 'rate_limit', error: 'Too many AI requests. Please wait a moment.' }, 429);
    }
    const parsed = await readJsonObject(c);
    if (!parsed.ok) return c.json({ error: 'Invalid JSON request body.' }, 400);
    if (!db.users.getUserById(userId)) return c.json({ error: 'Unauthorized.' }, 401);

    const question = typeof parsed.data.question === 'string' ? parsed.data.question.trim() : '';
    if (!question || question.length > AI_MAX_CHAT_INPUT_LENGTH) {
      return c.json({ code: 'bad_request', error: `Question must be 1–${AI_MAX_CHAT_INPUT_LENGTH} characters.` }, 400);
    }
    const lang = typeof parsed.data.lang === 'string' ? parsed.data.lang.trim() : 'en';
    const rawSnapshot = parsed.data.snapshot;
    if (!rawSnapshot || typeof rawSnapshot !== 'object' || Array.isArray(rawSnapshot)) {
      return c.json({ code: 'bad_request', error: 'Health snapshot object is required.' }, 400);
    }
    const snapshotJson = JSON.stringify(rawSnapshot);
    if (snapshotJson.length > AI_MAX_SNAPSHOT_CHARS) {
      return c.json({ code: 'bad_request', error: 'Health snapshot exceeds maximum size.' }, 400);
    }

    const state = db.ai.getState(userId, runtimeOpts);
    if (!state.enabled) {
      return c.json({ code: 'not_configured', error: 'AI assistant is disabled.' }, 400);
    }
    const requestedId = typeof parsed.data.profileId === 'string' ? normalizeAiProfileId(parsed.data.profileId) : null;
    const profile = requestedId
      ? state.profiles.find((p) => p.id === requestedId) ?? null
      : state.profiles.find((p) => p.id === state.activeProfileId) ?? null;
    if (!profile) {
      return c.json({ code: 'not_configured', error: 'AI assistant is not configured.' }, 400);
    }
    if (!isAiProfileConsentedForOrigin(profile)) {
      return c.json({ code: 'consent_required', error: 'Consent is required for this AI endpoint.' }, 403);
    }
    const apiKey = db.ai.getDecryptedKeyForOrigin(userId, profile.id, profile.origin) ?? '';
    if (!isAiProfileReady(profile) || (profile.requiresApiKey && !apiKey)) {
      return c.json({ code: 'missing_key', error: 'API key is missing for this AI endpoint.' }, 400);
    }
    const preset = getAiProviderPreset(profile.presetId);
    const epochAtStart = db.ai.getChatEpoch(userId);
    const history = selectRecentCompletedPairs(db.ai.listChatMessages(userId));
    const system = buildHealthChatSystemPrompt(lang, snapshotJson);

    try {
      const result = await client.generate({
        dialect: profile.dialect,
        baseUrl: profile.baseUrl,
        apiKey,
        requiresApiKey: profile.requiresApiKey,
        allowLocalNetwork: profile.allowLocalNetwork && localNetworkAllowed,
        allowLocalHttp: localHttpSupported && (preset.allowLocalHttp === true || profile.presetId === 'custom'),
        model: profile.model,
        system,
        messages: [...history, { role: 'user', content: question }],
        maxTokens: AI_CHAT_MAX_TOKENS,
        temperature: 0.4,
        reasoningEffort: profile.reasoningEffort,
        signal: c.req.raw.signal,
      });
      if (c.req.raw.signal.aborted) {
        return c.json({ code: 'cancelled', error: 'Request cancelled.' }, 499 as 400);
      }
      if (!db.users.getUserById(userId)) {
        return c.json({ error: 'Unauthorized.' }, 401);
      }
      const trimmedAnswer =
        result.text.length > AI_MAX_CHAT_ANSWER_LENGTH
          ? `${result.text.slice(0, AI_MAX_CHAT_ANSWER_LENGTH - 1)}…`
          : result.text;
      const stored = db.ai.appendChatTurnIfEpoch(userId, epochAtStart, {
        question,
        answer: trimmedAnswer,
        profileId: profile.id,
        model: profile.model,
      });
      if (!stored) {
        return c.json({ code: 'cancelled', error: 'Conversation was cleared while generating.' }, 409);
      }
      return c.json({ ok: true, ...stored, finishReason: result.finishReason });
    } catch (err) {
      if (err instanceof AiError) {
        return c.json({ code: err.code, error: err.detail || err.message, status: err.status }, mapAiErrorStatus(err) as 400);
      }
      throw err;
    }
  });

  app.post('/api/ai/estimate-meal', async (c) => {
    const userId = c.get('userId');
    const limit = checkAiRateLimit(userId);
    if (!limit.allowed) {
      c.header('Retry-After', String(limit.retryAfterSec));
      return c.json({ code: 'rate_limit', error: 'Too many AI requests. Please wait a moment.' }, 429);
    }
    const parsed = await readJsonObject(c);
    if (!parsed.ok) return c.json({ error: 'Invalid JSON request body.' }, 400);
    if (!db.users.getUserById(userId)) return c.json({ error: 'Unauthorized.' }, 401);

    const lang = typeof parsed.data.lang === 'string' ? parsed.data.lang.trim() : 'en';
    let jpegBase64: string | null = null;
    if (typeof parsed.data.photoDataUrl === 'string' && parsed.data.photoDataUrl.trim()) {
      const decoded = parseJpegDataUrl(parsed.data.photoDataUrl, MEAL_MAX_PHOTO_BYTES);
      if (!decoded) return c.json({ code: 'bad_request', error: 'Invalid JPEG photoDataUrl.' }, 400);
      jpegBase64 = decoded.base64;
    } else if (typeof parsed.data.mealId === 'string') {
      const mealId = normalizeMealId(parsed.data.mealId);
      if (!mealId) return c.json({ code: 'bad_request', error: 'Invalid mealId.' }, 400);
      const found = db.meals.getPhotoBytes(userId, mealId, 'full');
      if (!found) return c.json({ code: 'not_found', error: 'Meal photo not found.' }, 404);
      if (found.bytes.byteLength > MEAL_MAX_PHOTO_BYTES) {
        return c.json({ code: 'bad_request', error: 'Meal photo exceeds maximum size.' }, 400);
      }
      jpegBase64 = Buffer.from(found.bytes).toString('base64');
    } else {
      return c.json({ code: 'bad_request', error: 'Provide photoDataUrl or mealId.' }, 400);
    }

    const state = db.ai.getState(userId, runtimeOpts);
    if (!state.enabled) {
      return c.json({ code: 'not_configured', error: 'AI assistant is disabled.' }, 400);
    }
    const requestedId = typeof parsed.data.profileId === 'string' ? normalizeAiProfileId(parsed.data.profileId) : null;
    const target = resolveActiveVisionTarget(state.profiles, requestedId ?? state.activeProfileId);
    if (!target) {
      return c.json({ code: 'not_configured', error: 'No consented vision-capable AI model is configured.' }, 400);
    }
    const { profile, model } = target;
    const apiKey = db.ai.getDecryptedKeyForOrigin(userId, profile.id, profile.origin) ?? '';
    if (profile.requiresApiKey && !apiKey) {
      return c.json({ code: 'missing_key', error: 'API key is missing for the vision AI endpoint.' }, 400);
    }
    const preset = getAiProviderPreset(profile.presetId);
    const { system, userText } = buildMealVisionPrompt(lang);

    try {
      const result = await client.generate({
        dialect: profile.dialect,
        baseUrl: profile.baseUrl,
        apiKey,
        requiresApiKey: profile.requiresApiKey,
        allowLocalNetwork: profile.allowLocalNetwork && localNetworkAllowed,
        allowLocalHttp: localHttpSupported && (preset.allowLocalHttp === true || profile.presetId === 'custom'),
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
        signal: c.req.raw.signal,
      });
      const estimate = parseMealEstimateResponse(result.text, {
        model,
        presetId: profile.presetId,
        nowSec: Math.floor(Date.now() / 1000),
      });
      if (!estimate) {
        const truncated = result.finishReason === 'length';
        return c.json(
          {
            code: truncated ? 'truncated' : 'bad_response',
            error: truncated
              ? 'AI exhausted token budget before completing the meal estimate.'
              : 'AI returned an unparseable meal estimate.',
          },
          502,
        );
      }
      return c.json({ ok: true, estimate });
    } catch (err) {
      if (err instanceof AiError) {
        return c.json({ code: err.code, error: err.detail || err.message, status: err.status }, mapAiErrorStatus(err) as 400);
      }
      throw err;
    }
  });
}
