import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import type { Readable } from 'node:stream';
import zlib from 'node:zlib';
import {
  AI_MAX_RESPONSE_BYTES,
  AiError,
  isLoopbackHostname,
  isLoopbackIp,
  isPrivateOrReservedIp,
  type AiHttpRequest,
  type AiHttpResponse,
  type AiHttpTransport,
} from '@miband-pulse/core';

function stripZone(addr: string): string {
  const idx = addr.indexOf('%');
  return idx >= 0 ? addr.slice(0, idx) : addr;
}

function createSafeLookup(
  allowLocalNetwork: boolean,
  requireLoopback: boolean,
): http.RequestOptions['lookup'] {
  return (hostname, options, callback) => {
    const wantAll = Boolean(options && typeof options === 'object' && options.all === true);
    const family =
      options && typeof options === 'object' && typeof options.family === 'number'
        ? options.family
        : 0;
    const replyErr = (err: NodeJS.ErrnoException) => {
      if (wantAll) {
        (callback as (e: NodeJS.ErrnoException | null, a: dns.LookupAddress[]) => void)(err, []);
      } else {
        (callback as (e: NodeJS.ErrnoException | null, a: string, f: number) => void)(err, '', 0);
      }
    };
    dns.lookup(
      hostname,
      { all: true, family: family === 4 || family === 6 ? family : 0 },
      (err, addresses) => {
        if (err) {
          replyErr(err);
          return;
        }
        if (!addresses || addresses.length === 0) {
          replyErr(
            Object.assign(new Error('DNS lookup returned no addresses.'), { code: 'ENOTFOUND' }),
          );
          return;
        }
        for (const entry of addresses) {
          const clean = stripZone(entry.address);
          if (isIP(clean) === 0) {
            replyErr(
              Object.assign(new Error('DNS lookup returned an invalid IP address.'), {
                code: 'ERR_AI_SSRF_BLOCKED',
              }),
            );
            return;
          }
          if (requireLoopback) {
            if (!isLoopbackIp(entry.address)) {
              replyErr(
                Object.assign(new Error('HTTP AI requests are restricted to loopback addresses.'), {
                  code: 'ERR_AI_SSRF_BLOCKED',
                }),
              );
              return;
            }
          } else if (!allowLocalNetwork && isPrivateOrReservedIp(entry.address)) {
            replyErr(
              Object.assign(new Error('Blocked connection to private or loopback IP address.'), {
                code: 'ERR_AI_SSRF_BLOCKED',
              }),
            );
            return;
          }
        }
        if (wantAll) {
          (callback as (e: NodeJS.ErrnoException | null, a: dns.LookupAddress[]) => void)(
            null,
            addresses,
          );
        } else {
          (callback as (e: NodeJS.ErrnoException | null, a: string, f: number) => void)(
            null,
            addresses[0].address,
            addresses[0].family,
          );
        }
      },
    );
  };
}

/**
 * SSRF-hardened Node HTTP/HTTPS transport for server-side BYOK AI proxying.
 * - Uses `agent: false` so pooled sockets are never shared across users or
 *   `allowLocalNetwork` policies, forcing a fresh DNS validation on every request.
 * - Validates IP literals upfront (Node skips `lookup` for literals) and validates every
 *   resolved IP inside `lookup` (blocking DNS rebinding while preserving TLS SNI for DNS
 *   names and omitting `servername` for IP literals per RFC 6066).
 * - Cleartext HTTP is restricted strictly to loopback hostnames whose resolved IPs are all
 *   loopback (even when `allowLocalNetwork === true`).
 * - Never follows HTTP redirects and enforces `AI_MAX_RESPONSE_BYTES` (2 MiB) on emitted
 *   decoded response bytes (Node zlib stream constructors ignore `maxOutputLength`, so the
 *   streaming byte counter is the active cap).
 */
export function createServerAiHttpTransport(): AiHttpTransport {
  return {
    request(req: AiHttpRequest): Promise<AiHttpResponse> {
      return new Promise<AiHttpResponse>((resolve, reject) => {
        if (req.signal?.aborted) {
          reject(new AiError('cancelled', 'Request cancelled.'));
          return;
        }
        let parsed: URL;
        try {
          parsed = new URL(req.url);
        } catch {
          reject(new AiError('invalid_url', 'Invalid AI request URL.'));
          return;
        }
        const isHttps = parsed.protocol === 'https:';
        const isHttp = parsed.protocol === 'http:';
        if (!isHttps && !isHttp) {
          reject(new AiError('invalid_url', 'Unsupported URL protocol.'));
          return;
        }
        const allowLocalNetwork = req.allowLocalNetwork === true;
        const bareHost = parsed.hostname.replace(/^\[|\]$/g, '');
        if (!bareHost) {
          reject(new AiError('invalid_url', 'Invalid AI request URL.'));
          return;
        }
        const ipVersion = isIP(stripZone(bareHost));

        if (isHttp) {
          if (!allowLocalNetwork || !isLoopbackHostname(bareHost)) {
            reject(new AiError('invalid_url', 'HTTP AI requests are restricted to loopback hosts.'));
            return;
          }
          if (ipVersion !== 0 && !isLoopbackIp(bareHost)) {
            reject(new AiError('invalid_url', 'HTTP AI requests are restricted to loopback hosts.'));
            return;
          }
        } else if (ipVersion !== 0 && !allowLocalNetwork && isPrivateOrReservedIp(bareHost)) {
          reject(new AiError('invalid_url', 'Blocked connection to private or loopback IP address.'));
          return;
        }

        const headers: Record<string, string> = {
          ...req.headers,
          'Accept-Encoding': 'identity',
        };
        const payload = req.method === 'POST' && req.body ? Buffer.from(req.body, 'utf8') : null;
        if (payload) {
          headers['Content-Length'] = String(payload.byteLength);
        }

        const mod = isHttps ? https : http;
        let settled = false;
        let timedOut = false;
        let aborted = false;
        let clientReq: http.ClientRequest | null = null;
        let activeRes: http.IncomingMessage | null = null;
        let activeStream: Readable | null = null;

        const destroyAll = () => {
          if (activeStream && activeStream !== activeRes) {
            activeStream.destroy();
          }
          activeRes?.destroy();
          clientReq?.destroy();
        };

        const finishReject = (err: unknown) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          req.signal?.removeEventListener('abort', onAbort);
          destroyAll();
          reject(err);
        };
        const finishResolve = (res: AiHttpResponse) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          req.signal?.removeEventListener('abort', onAbort);
          resolve(res);
        };

        const handleError = (err: unknown) => {
          if (aborted) {
            finishReject(new AiError('cancelled', 'Request cancelled.'));
            return;
          }
          if (timedOut) {
            finishReject(new AiError('timeout', 'Request timed out.'));
            return;
          }
          const code = (err as NodeJS.ErrnoException | null)?.code;
          if (code === 'ERR_AI_SSRF_BLOCKED') {
            finishReject(
              new AiError('invalid_url', 'Blocked connection to private or loopback IP address.'),
            );
            return;
          }
          if (code === 'ERR_BUFFER_TOO_LARGE') {
            finishReject(new AiError('bad_response', 'AI response exceeded maximum allowed size.'));
            return;
          }
          if (code === 'ERR_INVALID_CHAR') {
            finishReject(new AiError('invalid_config', 'AI request header contains invalid characters.'));
            return;
          }
          finishReject(err);
        };

        const onAbort = () => {
          aborted = true;
          finishReject(new AiError('cancelled', 'Request cancelled.'));
        };
        req.signal?.addEventListener('abort', onAbort, { once: true });

        const timer = setTimeout(() => {
          timedOut = true;
          finishReject(new AiError('timeout', 'Request timed out.'));
        }, Math.max(1_000, req.timeoutMs));

        try {
          clientReq = mod.request(
            {
              protocol: parsed.protocol,
              hostname: bareHost,
              port: parsed.port || undefined,
              path: `${parsed.pathname}${parsed.search}`,
              method: req.method,
              headers,
              agent: false,
              servername: isHttps && ipVersion === 0 ? bareHost : undefined,
              lookup: createSafeLookup(allowLocalNetwork, isHttp),
            },
            (res) => {
              activeRes = res;
              const status = res.statusCode ?? 0;
              if (status >= 300 && status < 400) {
                finishReject(
                  new AiError('bad_response', 'Redirects are disabled for AI endpoints.'),
                );
                return;
              }
              const declaredLen = Number(res.headers['content-length'] ?? '0');
              if (Number.isFinite(declaredLen) && declaredLen > AI_MAX_RESPONSE_BYTES) {
                finishReject(
                  new AiError('bad_response', 'AI response exceeded maximum allowed size.'),
                );
                return;
              }

              const encoding = String(res.headers['content-encoding'] ?? '').trim().toLowerCase();
              let stream: Readable = res;
              if (encoding === 'gzip') {
                const gunzip = zlib.createGunzip();
                res.on('error', handleError);
                stream = res.pipe(gunzip);
              } else if (encoding === 'deflate') {
                const inflate = zlib.createInflate();
                res.on('error', handleError);
                stream = res.pipe(inflate);
              } else if (encoding === 'br') {
                const brotli = zlib.createBrotliDecompress();
                res.on('error', handleError);
                stream = res.pipe(brotli);
              }
              activeStream = stream;

              const chunks: Buffer[] = [];
              let totalBytes = 0;

              stream.on('data', (chunk: Buffer | string) => {
                const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
                totalBytes += buf.byteLength;
                if (totalBytes > AI_MAX_RESPONSE_BYTES) {
                  finishReject(
                    new AiError('bad_response', 'AI response exceeded maximum allowed size.'),
                  );
                  return;
                }
                chunks.push(buf);
              });

              stream.on('end', () => {
                finishResolve({
                  status,
                  text: Buffer.concat(chunks, totalBytes).toString('utf8'),
                });
              });

              stream.on('error', handleError);
            },
          );

          clientReq.on('error', handleError);
          if (payload) {
            clientReq.write(payload);
          }
          clientReq.end();
        } catch (err) {
          handleError(err);
        }
      });
    },
  };
}
