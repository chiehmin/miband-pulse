export interface AiHttpRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface AiHttpResponse {
  status: number;
  text: string;
}

export interface AiHttpTransport {
  request(request: AiHttpRequest): Promise<AiHttpResponse>;
}

let activeTransport: AiHttpTransport | null = null;

/**
 * Mobile builds register a native transport (`AiHttp`) so AI providers are not
 * blocked by WebView CORS and long-running requests survive the WebView's fetch limits.
 * Web/server builds keep the standard fetch transport.
 */
export function registerAiHttpTransport(transport: AiHttpTransport | null): void {
  activeTransport = transport;
}

async function fetchTransport(request: AiHttpRequest): Promise<AiHttpResponse> {
  const controller = new AbortController();
  let abortedByCaller = false;
  const timer = setTimeout(() => controller.abort(), Math.max(1, request.timeoutMs));
  const onCallerAbort = () => {
    abortedByCaller = true;
    controller.abort();
  };
  if (request.signal) {
    if (request.signal.aborted) {
      clearTimeout(timer);
      throw new Error('Request aborted');
    }
    request.signal.addEventListener('abort', onCallerAbort, { once: true });
  }
  try {
    const bodyless = request.method === 'GET' || request.method === 'HEAD';
    const response = await fetch(request.url, {
      method: request.method,
      headers: request.headers,
      ...(bodyless ? {} : { body: request.body }),
      signal: controller.signal,
      credentials: 'omit',
      cache: 'no-store',
    });
    return { status: response.status, text: await response.text() };
  } catch (err) {
    if (abortedByCaller) throw new Error('Request aborted');
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('Request timed out');
    }
    throw err;
  } finally {
    clearTimeout(timer);
    request.signal?.removeEventListener('abort', onCallerAbort);
  }
}

const fallbackTransport: AiHttpTransport = { request: fetchTransport };

export function getAiHttpTransport(): AiHttpTransport {
  return activeTransport ?? fallbackTransport;
}
