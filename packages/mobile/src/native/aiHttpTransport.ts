import { Capacitor, registerPlugin } from '@capacitor/core';
import {
  AI_MAX_RESPONSE_BYTES,
  AiError,
  type AiHttpRequest,
  type AiHttpResponse,
  type AiHttpTransport,
} from '@miband-pulse/core';

interface AiHttpNativeRequest {
  requestId: string;
  url: string;
  method: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  allowLocalNetwork?: boolean;
}

interface AiHttpNativeResponse {
  status: number;
  data: string;
}

interface AiHttpNativePlugin {
  request(options: AiHttpNativeRequest): Promise<AiHttpNativeResponse>;
  cancel(options: { requestId: string }): Promise<{ cancelled: boolean }>;
}

const AiHttp = registerPlugin<AiHttpNativePlugin>('AiHttp');

let requestCounter = 0;
function nextRequestId(): string {
  requestCounter += 1;
  return `ai-${Date.now().toString(36)}-${requestCounter.toString(36)}`;
}

async function readBoundedText(response: Response): Promise<string> {
  const declared = Number(response.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > AI_MAX_RESPONSE_BYTES) {
    throw new AiError('bad_response', 'AI response exceeded maximum allowed size.');
  }
  const reader = response.body?.getReader();
  if (!reader) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > AI_MAX_RESPONSE_BYTES) {
      throw new AiError('bad_response', 'AI response exceeded maximum allowed size.');
    }
    return text;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > AI_MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new AiError('bad_response', 'AI response exceeded maximum allowed size.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

/**
 * Native `AiHttp` transport (Android OkHttp & iOS ephemeral URLSession) with true
 * per-request cancellation via `AbortSignal` -> `AiHttp.cancel({ requestId })`.
 * Fails closed on native platforms if `AiHttp` is unavailable rather than falling back
 * to CORS-restricted `fetch`.
 */
export function createMobileAiHttpTransport(): AiHttpTransport {
  if (Capacitor.isNativePlatform()) {
    return {
      async request(req: AiHttpRequest): Promise<AiHttpResponse> {
        if (!Capacitor.isPluginAvailable('AiHttp')) {
          throw new AiError('network', 'Native AiHttp plugin is unavailable.');
        }
        if (req.signal?.aborted) {
          throw new AiError('cancelled', 'Request cancelled.');
        }
        const requestId = nextRequestId();
        const rawTimeout = req.timeoutMs;
        const timeoutMs = Math.max(
          1_000,
          Math.min(Number.isFinite(rawTimeout) ? rawTimeout : 120_000, 300_000),
        );
        const watchdogMs = timeoutMs + 3_000;
        const now = () =>
          typeof performance !== 'undefined' && typeof performance.now === 'function'
            ? performance.now()
            : Date.now();
        const deadlineAt = now() + watchdogMs;
        let settled = false;
        let watchdogTimer: ReturnType<typeof setTimeout> | null = null;
        let onAbort: (() => void) | null = null;
        let onVisibility: (() => void) | null = null;

        const safeCancelNative = () => {
          try {
            void Promise.resolve(AiHttp.cancel({ requestId })).catch(() => undefined);
          } catch {
            // ignore synchronous cancel errors
          }
        };

        try {
          const res = await new Promise<AiHttpNativeResponse>((resolve, reject) => {
            const settleResolve = (value: AiHttpNativeResponse) => {
              if (settled) return;
              settled = true;
              resolve(value);
            };
            const settleReject = (err: unknown) => {
              if (settled) return;
              settled = true;
              reject(err);
            };
            const triggerTimeout = () => {
              if (settled) return;
              settleReject(new AiError('timeout', 'Request timed out.'));
              safeCancelNative();
            };
            const armWatchdog = (delayMs: number) => {
              if (watchdogTimer !== null) clearTimeout(watchdogTimer);
              watchdogTimer = setTimeout(triggerTimeout, Math.max(0, Math.ceil(delayMs)));
            };
            onAbort = () => {
              if (settled) return;
              settleReject(new AiError('cancelled', 'Request cancelled.'));
              safeCancelNative();
            };
            req.signal?.addEventListener('abort', onAbort, { once: true });
            armWatchdog(watchdogMs);
            if (typeof document !== 'undefined') {
              onVisibility = () => {
                if (settled || document.visibilityState !== 'visible') return;
                const remaining = deadlineAt - now();
                if (remaining <= 0) {
                  triggerTimeout();
                } else {
                  armWatchdog(remaining);
                }
              };
              document.addEventListener('visibilitychange', onVisibility);
            }
            try {
              Promise.resolve(
                AiHttp.request({
                  requestId,
                  url: req.url,
                  method: req.method,
                  headers: req.headers,
                  body: req.method === 'POST' ? (req.body ?? '') : undefined,
                  timeoutMs,
                  allowLocalNetwork: req.allowLocalNetwork === true,
                }),
              ).then(settleResolve, settleReject);
            } catch (syncErr) {
              settleReject(syncErr);
            }
          });
          return {
            status: Number(res.status ?? 0),
            text: typeof res.data === 'string' ? res.data : '',
          };
        } catch (err) {
          if (req.signal?.aborted) {
            throw new AiError('cancelled', 'Request cancelled.');
          }
          if (err instanceof AiError) {
            throw err;
          }
          const msg = err instanceof Error ? err.message : String(err);
          const tagMatch = /^(?:AiHttp request failed:\s*)?\[(cancelled|invalid_url|bad_response|timeout)\]\s*/.exec(msg);
          const tag = tagMatch?.[1] ?? null;
          const detail = tagMatch ? msg.slice(tagMatch[0].length) : msg;
          if (tag === 'cancelled') {
            throw new AiError('cancelled', 'Request cancelled.');
          }
          if (tag === 'invalid_url') {
            throw new AiError('invalid_url', detail);
          }
          if (tag === 'bad_response') {
            throw new AiError('bad_response', detail);
          }
          if (tag === 'timeout') {
            throw new AiError('timeout', 'Request timed out.');
          }
          throw err;
        } finally {
          settled = true;
          if (watchdogTimer !== null) clearTimeout(watchdogTimer);
          if (onAbort) req.signal?.removeEventListener('abort', onAbort);
          if (onVisibility && typeof document !== 'undefined') {
            document.removeEventListener('visibilitychange', onVisibility);
          }
        }
      },
    };
  }

  // Non-native fallback (browser preview / dev) with `redirect: 'error'` and 2 MiB body cap.
  return {
    async request(req: AiHttpRequest): Promise<AiHttpResponse> {
      const controller = new AbortController();
      let callerAborted = false;
      const timer = setTimeout(() => controller.abort(), Math.max(1_000, req.timeoutMs));
      const onAbort = () => {
        callerAborted = true;
        controller.abort();
      };
      if (req.signal) {
        if (req.signal.aborted) {
          clearTimeout(timer);
          throw new AiError('cancelled', 'Request cancelled.');
        }
        req.signal.addEventListener('abort', onAbort, { once: true });
      }
      try {
        const res = await fetch(req.url, {
          method: req.method,
          headers: req.headers,
          ...(req.method === 'POST' ? { body: req.body ?? '' } : {}),
          signal: controller.signal,
          credentials: 'omit',
          cache: 'no-store',
          redirect: 'error',
        });
        return { status: res.status, text: await readBoundedText(res) };
      } catch (err) {
        if (callerAborted) throw new AiError('cancelled', 'Request cancelled.');
        if (err instanceof Error && err.name === 'AbortError') {
          throw new AiError('timeout', 'Request timed out.');
        }
        throw err;
      } finally {
        clearTimeout(timer);
        req.signal?.removeEventListener('abort', onAbort);
      }
    },
  };
}
