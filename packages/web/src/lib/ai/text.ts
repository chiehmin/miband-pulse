import type { CopyDict } from '../i18n';
import { AiError } from './client';
import type { AiProviderId } from './types';

export function getAiProviderLabel(provider: AiProviderId, t: CopyDict): string {
  switch (provider) {
    case 'deepseek':
      return t.aiProviderDeepSeek;
    case 'openai':
      return t.aiProviderOpenAI;
    case 'openrouter':
      return t.aiProviderOpenRouter;
    case 'moonshot':
      return t.aiProviderMoonshot;
    case 'custom':
    default:
      return t.aiProviderCustom;
  }
}

export function getAiErrorMessage(error: unknown, t: CopyDict): string {
  if (!(error instanceof AiError)) {
    const message = error instanceof Error ? error.message : String(error ?? '');
    return message.trim()
      ? `${t.aiErrUnknown} ${message.trim().slice(0, 200)}`
      : t.aiErrUnknown;
  }
  let base: string;
  switch (error.code) {
    case 'missing_key':
      base = t.aiErrMissingKey;
      break;
    case 'invalid_url':
      base = t.aiErrInvalidUrl;
      break;
    case 'invalid_config':
      base = t.aiErrInvalidConfig;
      break;
    case 'unauthorized':
      base = t.aiErrUnauthorized;
      break;
    case 'rate_limit':
      base = t.aiErrRateLimit;
      break;
    case 'server':
      base = t.aiErrServer;
      break;
    case 'bad_request':
      base = `${t.aiErrBadRequest}`;
      break;
    case 'network':
      base = t.aiErrNetwork;
      break;
    case 'timeout':
      base = t.aiErrTimeout;
      break;
    case 'cancelled':
      base = t.aiErrCancelled;
      break;
    case 'empty':
    case 'bad_response':
      base = t.aiErrEmpty;
      break;
    case 'empty_models':
      base = t.aiErrEmptyModels;
      break;
    default:
      base = t.aiErrUnknown;
      break;
  }
  const detail = error.detail?.trim();
  if (detail && detail !== base) {
    return `${base} (${detail.slice(0, 240)})`;
  }
  return base;
}
