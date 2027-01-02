import { AiError, scrubAiSecrets } from '@miband-pulse/core';
import { ApiAiError } from '../api';
import type { CopyDict } from '../i18n';
import type { AiErrorCode } from '../types';

export function isAiCancelledError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof ApiAiError || err instanceof AiError) {
    return err.code === 'cancelled';
  }
  if (err instanceof Error) {
    return err.name === 'AbortError' || err.message === 'The operation was aborted.';
  }
  return false;
}

export function extractAiErrorCode(err: unknown): AiErrorCode | null {
  if (err instanceof ApiAiError || err instanceof AiError) {
    return err.code;
  }
  if (err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string') {
    return (err as { code: AiErrorCode }).code;
  }
  if (err instanceof Error && err.name === 'AbortError') {
    return 'cancelled';
  }
  return null;
}

// eslint-disable-next-line no-control-regex
const UNSAFE_DISPLAY_CHARS_RE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const MAX_BAD_REQUEST_DETAIL_POINTS = 180;

function sanitizeProviderDetail(raw: string, code: string, fallback: string): string {
  const cleaned = scrubAiSecrets(raw, [])
    .replace(UNSAFE_DISPLAY_CHARS_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || cleaned === code || cleaned === fallback) return '';
  const points = Array.from(cleaned);
  if (points.length <= MAX_BAD_REQUEST_DETAIL_POINTS) return cleaned;
  return `${points.slice(0, MAX_BAD_REQUEST_DETAIL_POINTS - 1).join('').trimEnd()}…`;
}
export function formatAiError(err: unknown, t: CopyDict): string {
  const code = extractAiErrorCode(err);
  const rawMessage = err instanceof Error ? err.message.trim() : '';

  switch (code) {
    case 'unsupported':
      return t.aiErrUnsupported;
    case 'not_configured':
      return t.aiErrNotConfigured;
    case 'consent_required':
      return t.aiErrConsentRequired;
    case 'missing_key':
      return t.aiErrMissingKey;
    case 'invalid_url':
      return t.aiErrInvalidUrl;
    case 'invalid_config':
      return t.aiErrInvalidConfig;
    case 'unauthorized':
      return t.aiErrUnauthorized;
    case 'not_found':
      return t.aiErrNotFound;
    case 'rate_limit':
      return t.aiErrRateLimit;
    case 'timeout':
      return t.aiErrTimeout;
    case 'network':
      return t.aiErrNetwork;
    case 'cancelled':
      return t.aiErrCancelled;
    case 'content_filtered':
      return t.aiErrContentFiltered;
    case 'truncated':
      return t.aiErrTruncated;
    case 'empty':
      return t.aiErrEmpty;
    case 'empty_models':
      return t.aiErrEmptyModels;
    case 'bad_response':
      return t.aiErrBadResponse;
    case 'storage_unavailable':
      return t.aiErrStorageUnavailable;
    case 'bad_request': {
      const detail = sanitizeProviderDetail(rawMessage, code, t.aiErrBadRequest);
      return detail ? `${t.aiErrBadRequest} (${detail})` : t.aiErrBadRequest;
    }
    case 'server':
      return t.aiErrServer;
    default:
      return rawMessage || t.aiErrUnknown;
  }
}
