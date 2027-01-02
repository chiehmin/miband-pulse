import {
  AI_MAX_API_KEY_LEN,
  AI_MAX_MODEL_LEN,
  AI_MAX_PROFILE_NAME_LEN,
  getAiProviderPreset,
  isAiDialect,
  isAiProviderPresetId,
  isAiReasoningEffort,
  type AiDialect,
  type AiProfile,
  type AiProviderPresetId,
  type AiReasoningEffort,
} from './types.js';
import { normalizeAiProfileId, validateAiBaseUrl } from './url.js';

const INVALID_API_KEY_CHAR_RE = /[\u0000-\u001f\u007f-\uffff]/;

export function hasInvalidAiApiKeyChars(value: string): boolean {
  return INVALID_API_KEY_CHAR_RE.test(value);
}

export interface NormalizedUpsertAiProfile {
  name: string;
  presetId: AiProviderPresetId;
  dialect: AiDialect;
  baseUrl: string;
  origin: string;
  model: string;
  visionModel: string | null;
  visionProfileId: string | null;
  /** `undefined` = preserve existing profile preference (defaults to `'auto'` on insert). */
  reasoningEffort: AiReasoningEffort | undefined;
  allowLocalNetwork: boolean;
  requiresApiKey: boolean;
  /** `undefined` = keep existing key (only valid if origin unchanged); `string` = replace; `null` = clear. */
  apiKeyAction: { kind: 'keep' } | { kind: 'set'; value: string } | { kind: 'clear' };
  /** `undefined` = preserve existing same-origin consent; `true` = grant; `false` = revoke. */
  consentAccepted: boolean | undefined;
  setActive: boolean;
  enableAi: boolean | undefined;
}

export interface NormalizeAiProfileOptions {
  localNetworkAllowed: boolean;
  localHttpSupported: boolean;
  selfId: string;
}

export function normalizeUpsertAiProfileInput(
  raw: Record<string, unknown>,
  options: NormalizeAiProfileOptions,
): { ok: true; value: NormalizedUpsertAiProfile } | { ok: false; error: string } {
  const presetId = isAiProviderPresetId(raw.presetId) ? raw.presetId : null;
  if (!presetId) {
    return { ok: false, error: 'Invalid AI provider preset.' };
  }
  const preset = getAiProviderPreset(presetId);

  let dialect: AiDialect = preset.dialect;
  if (raw.dialect !== undefined) {
    if (!isAiDialect(raw.dialect)) {
      return { ok: false, error: 'Invalid AI protocol dialect.' };
    }
    if (presetId === 'custom') {
      dialect = raw.dialect;
    } else if (raw.dialect !== preset.dialect) {
      return { ok: false, error: `Preset "${preset.label}" requires dialect "${preset.dialect}".` };
    }
  }

  const rawName = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (rawName.length > AI_MAX_PROFILE_NAME_LEN) {
    return { ok: false, error: `Profile name exceeds ${AI_MAX_PROFILE_NAME_LEN} characters.` };
  }
  const name = rawName || preset.label;

  const allowLocalNetwork =
    raw.allowLocalNetwork === true && options.localNetworkAllowed;
  if (raw.allowLocalNetwork === true && !options.localNetworkAllowed) {
    return { ok: false, error: 'Local/private network AI endpoints are disabled in this runtime.' };
  }

  const urlRes = validateAiBaseUrl(raw.baseUrl, {
    allowLocalNetwork,
    allowLocalHttp: options.localHttpSupported && (preset.allowLocalHttp === true || presetId === 'custom'),
  });
  if (!urlRes.ok) {
    return { ok: false, error: urlRes.error };
  }

  const model = typeof raw.model === 'string' ? raw.model.trim() : '';
  if (!model || model.length > AI_MAX_MODEL_LEN) {
    return { ok: false, error: 'Enter a valid chat model name.' };
  }

  let visionModel: string | null = null;
  if (raw.visionModel !== undefined && raw.visionModel !== null && raw.visionModel !== '') {
    if (typeof raw.visionModel !== 'string') {
      return { ok: false, error: 'Invalid visionModel.' };
    }
    const vm = raw.visionModel.trim();
    if (vm.length > AI_MAX_MODEL_LEN) {
      return { ok: false, error: 'Vision model name is too long.' };
    }
    visionModel = vm || null;
  }

  let visionProfileId: string | null = null;
  if (raw.visionProfileId !== undefined && raw.visionProfileId !== null && raw.visionProfileId !== '') {
    const normalizedVp = normalizeAiProfileId(raw.visionProfileId);
    if (!normalizedVp) {
      return { ok: false, error: 'Invalid visionProfileId.' };
    }
    if (normalizedVp !== options.selfId) {
      visionProfileId = normalizedVp;
    }
  }

  let reasoningEffort: AiReasoningEffort | undefined;
  if (raw.reasoningEffort !== undefined) {
    if (raw.reasoningEffort === null || raw.reasoningEffort === '') {
      reasoningEffort = 'auto';
    } else if (isAiReasoningEffort(raw.reasoningEffort)) {
      reasoningEffort = raw.reasoningEffort;
    } else {
      return { ok: false, error: 'Invalid reasoningEffort.' };
    }
  }

  let apiKeyAction: NormalizedUpsertAiProfile['apiKeyAction'] = { kind: 'keep' };
  if (raw.apiKey !== undefined) {
    if (raw.apiKey === null) {
      apiKeyAction = { kind: 'clear' };
    } else if (typeof raw.apiKey === 'string') {
      const trimmedKey = raw.apiKey.trim();
      if (trimmedKey.length > AI_MAX_API_KEY_LEN) {
        return { ok: false, error: 'API key is too long.' };
      }
      if (trimmedKey && hasInvalidAiApiKeyChars(trimmedKey)) {
        return { ok: false, error: 'API key contains invalid characters.' };
      }
      apiKeyAction = trimmedKey ? { kind: 'set', value: trimmedKey } : { kind: 'keep' };
    } else {
      return { ok: false, error: 'Invalid apiKey.' };
    }
  }

  return {
    ok: true,
    value: {
      name,
      presetId,
      dialect,
      baseUrl: urlRes.normalized,
      origin: urlRes.origin,
      model,
      visionModel,
      visionProfileId,
      reasoningEffort,
      allowLocalNetwork,
      requiresApiKey: preset.requiresApiKey,
      apiKeyAction,
      consentAccepted: typeof raw.consentAccepted === 'boolean' ? raw.consentAccepted : undefined,
      setActive: raw.setActive === true,
      enableAi: typeof raw.enableAi === 'boolean' ? raw.enableAi : undefined,
    },
  };
}

export function isAiProfileConsentedForOrigin(
  profile: Pick<AiProfile, 'origin' | 'consentedAt' | 'consentedOrigin'>,
): boolean {
  return Boolean(
    profile.consentedAt &&
      profile.consentedAt > 0 &&
      profile.consentedOrigin &&
      profile.consentedOrigin === profile.origin,
  );
}

export function isAiProfileReady(profile: AiProfile): boolean {
  if (!profile.baseUrl || !profile.model) return false;
  if (!isAiProfileConsentedForOrigin(profile)) return false;
  if (profile.requiresApiKey) {
    return profile.hasApiKey && profile.keyOrigin === profile.origin;
  }
  return true;
}

export interface ResolvedVisionTarget {
  profile: AiProfile;
  model: string;
}

/**
 * Resolves the active profile/model for meal-photo estimation.
 * Uses the active profile's single configured `model` whenever it is ready
 * (legacy `visionModel` / `visionProfileId` fields remain stored for DB
 * compatibility but are no longer applied).
 */
export function resolveActiveVisionTarget(
  profiles: readonly AiProfile[],
  activeProfileId: string | null,
): ResolvedVisionTarget | null {
  if (!activeProfileId) return null;
  const active = profiles.find((p) => p.id === activeProfileId);
  if (!active || !isAiProfileReady(active)) return null;
  const model = active.model.trim();
  return model ? { profile: active, model } : null;
}
