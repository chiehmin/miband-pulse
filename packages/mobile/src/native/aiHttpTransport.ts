import { Capacitor, registerPlugin } from '@capacitor/core';

interface AiHttpNativeRequest {
  url: string;
  method: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
}

interface AiHttpNativeResponse {
  status: number;
  data: string;
}

interface AiHttpNativePlugin {
  request(options: AiHttpNativeRequest): Promise<AiHttpNativeResponse>;
}

const AiHttp = registerPlugin<AiHttpNativePlugin>('AiHttp');

export function isNativeAiHttpAvailable(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('AiHttp');
}

/**
 * CORS-free transport for OpenAI-compatible endpoints. The native plugin only
 * allows HTTPS GET and POST requests and does not follow redirects.
 */
export function createNativeAiHttpTransport() {
  return {
    async request(request: {
      url: string;
      method: string;
      headers: Record<string, string>;
      body: string;
      timeoutMs: number;
    }): Promise<{ status: number; text: string }> {
      const res = await AiHttp.request({
        url: request.url,
        method: request.method,
        headers: request.headers,
        body: request.method === 'POST' ? request.body : undefined,
        timeoutMs: request.timeoutMs,
      });
      return { status: res.status, text: typeof res.data === 'string' ? res.data : '' };
    },
  };
}
