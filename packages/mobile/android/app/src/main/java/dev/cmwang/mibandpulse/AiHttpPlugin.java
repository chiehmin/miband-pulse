package dev.cmwang.mibandpulse;

import androidx.annotation.NonNull;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InterruptedIOException;
import java.net.ConnectException;
import java.net.Inet4Address;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import javax.net.ssl.SSLException;
import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.ConnectionPool;
import okhttp3.CookieJar;
import okhttp3.Dispatcher;
import okhttp3.Dns;
import okhttp3.HttpUrl;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;

/**
 * CORS-free, SSRF-hardened, cancellable HTTPS transport for user-configured BYOK AI endpoints.
 *
 * Supports GET and POST only, HTTPS only, no redirects, no cookies, strict header allowlist
 * (covering OpenAI-compatible, Anthropic, and Gemini headers) with control-character rejection,
 * JSON-only POST Content-Type, 2 MiB request/response caps (accommodating compressed meal photos),
 * isolated connection pools for public vs. `allowLocalNetwork` calls, DNS-rebinding-safe
 * private/loopback IP blocking on public calls, and race-safe cancellation via `requestId`.
 */
@CapacitorPlugin(name = "AiHttp")
public class AiHttpPlugin extends Plugin {

    private static final int MAX_REQUEST_BYTES = 2 * 1024 * 1024;
    private static final int MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
    private static final int MIN_TIMEOUT_MS = 1_000;
    private static final int MAX_TIMEOUT_MS = 300_000;
    private static final int MAX_PENDING_CANCEL_IDS = 128;
    private static final MediaType JSON_MEDIA_TYPE = MediaType.get("application/json; charset=utf-8");

    private static final Set<String> ALLOWED_HEADERS = new HashSet<>(
        Arrays.asList(
            "authorization",
            "x-api-key",
            "anthropic-version",
            "x-goog-api-key",
            "content-type",
            "accept",
            "x-title",
            "http-referer"
        )
    );

    private static final Dns PUBLIC_ONLY_DNS = hostname -> {
        List<InetAddress> addresses = Dns.SYSTEM.lookup(hostname);
        if (addresses.isEmpty()) {
            throw new UnknownHostException("DNS lookup returned no addresses.");
        }
        for (InetAddress addr : addresses) {
            if (isPrivateOrReservedAddress(addr)) {
                throw new UnknownHostException("[ssrf] Blocked private or loopback IP address.");
            }
        }
        return addresses;
    };

    private static final OkHttpClient PUBLIC_BASE_CLIENT = createBaseClient(PUBLIC_ONLY_DNS);
    private static final OkHttpClient LOCAL_BASE_CLIENT = createBaseClient(Dns.SYSTEM);

    private static final class CallEntry {
        final Call call;
        volatile boolean cancelledByUser;

        CallEntry(Call call) {
            this.call = call;
        }
    }

    private final Object callLock = new Object();
    private final Map<String, CallEntry> activeCalls = new HashMap<>();
    private final LinkedHashSet<String> pendingCancelledIds = new LinkedHashSet<>();

    private static OkHttpClient createBaseClient(Dns dns) {
        Dispatcher dispatcher = new Dispatcher();
        dispatcher.setMaxRequestsPerHost(4);
        return new OkHttpClient.Builder()
            .dispatcher(dispatcher)
            .connectionPool(new ConnectionPool(5, 5, TimeUnit.MINUTES))
            .dns(dns)
            .cookieJar(CookieJar.NO_COOKIES)
            .followRedirects(false)
            .followSslRedirects(false)
            .build();
    }

    private static boolean hasControlChars(String value) {
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if (c < 0x20 || c == 0x7f) return true;
        }
        return false;
    }

    private static boolean isPrivateOrReservedIpv4(byte[] b) {
        int a = b[0] & 0xff;
        int b1 = b[1] & 0xff;
        int b2 = b[2] & 0xff;
        if (a == 0 || a == 10 || a == 127) return true;
        if (a == 100 && b1 >= 64 && b1 <= 127) return true; // CGNAT
        if (a == 169 && b1 == 254) return true; // link-local / metadata
        if (a == 172 && b1 >= 16 && b1 <= 31) return true;
        if (a == 192 && b1 == 0 && (b2 == 0 || b2 == 2)) return true;
        if (a == 192 && b1 == 88 && b2 == 99) return true; // deprecated 6to4 relay anycast
        if (a == 192 && b1 == 168) return true;
        if (a == 198 && (b1 == 18 || b1 == 19)) return true;
        if (a == 198 && b1 == 51 && b2 == 100) return true;
        if (a == 203 && b1 == 0 && b2 == 113) return true;
        return a >= 224;
    }

    private static boolean isPrivateOrReservedAddress(InetAddress addr) {
        if (
            addr.isAnyLocalAddress() ||
            addr.isLoopbackAddress() ||
            addr.isLinkLocalAddress() ||
            addr.isSiteLocalAddress() ||
            addr.isMulticastAddress()
        ) {
            return true;
        }
        byte[] raw = addr.getAddress();
        if (addr instanceof Inet4Address && raw.length == 4) {
            return isPrivateOrReservedIpv4(raw);
        }
        if (addr instanceof Inet6Address && raw.length == 16) {
            int g0 = ((raw[0] & 0xff) << 8) | (raw[1] & 0xff);
            int g1 = ((raw[2] & 0xff) << 8) | (raw[3] & 0xff);
            int g2 = ((raw[4] & 0xff) << 8) | (raw[5] & 0xff);
            int g3 = ((raw[6] & 0xff) << 8) | (raw[7] & 0xff);
            int g4 = ((raw[8] & 0xff) << 8) | (raw[9] & 0xff);
            int g5 = ((raw[10] & 0xff) << 8) | (raw[11] & 0xff);
            // fc00::/7 ULA, fe80::/10 link-local, fec0::/10 site-local, ff00::/8 multicast
            if ((g0 & 0xfe00) == 0xfc00 || (g0 & 0xffc0) == 0xfe80 || (g0 & 0xffc0) == 0xfec0) {
                return true;
            }
            if ((g0 & 0xff00) == 0xff00) return true;
            // 100::/64 discard-only
            if (g0 == 0x0100 && g1 == 0 && g2 == 0 && g3 == 0) return true;
            // 2001:0000::/32 Teredo, 2001:0002::/48 benchmarking, 2001:0010::/28 ORCHID,
            // 2001:0020::/28 ORCHIDv2, 2001:db8::/32 documentation
            if (g0 == 0x2001) {
                if (g1 == 0x0000 || g1 == 0x0db8) return true;
                if (g1 == 0x0002 && g2 == 0x0000) return true;
                if ((g1 & 0xfff0) == 0x0010 || (g1 & 0xfff0) == 0x0020) return true;
            }
            // 2002::/16 6to4
            if (g0 == 0x2002) {
                byte[] v4 = new byte[] { raw[2], raw[3], raw[4], raw[5] };
                return isPrivateOrReservedIpv4(v4);
            }
            // 64:ff9b::/96 & 64:ff9b:1::/48 NAT64
            if (g0 == 0x0064 && g1 == 0xff9b) {
                if (g2 == 0x0001) return true;
                if (g2 == 0 && g3 == 0 && g4 == 0 && g5 == 0) {
                    byte[] v4 = new byte[] { raw[12], raw[13], raw[14], raw[15] };
                    return isPrivateOrReservedIpv4(v4);
                }
            }
            // ::ffff:0:0:0/96 IPv4-translated (RFC 2765)
            if (g0 == 0 && g1 == 0 && g2 == 0 && g3 == 0 && g4 == 0xffff && g5 == 0) {
                byte[] v4 = new byte[] { raw[12], raw[13], raw[14], raw[15] };
                return isPrivateOrReservedIpv4(v4);
            }
            // ::ffff:0:0/96 IPv4-mapped & ::0:0/96 IPv4-compatible
            if (g0 == 0 && g1 == 0 && g2 == 0 && g3 == 0 && g4 == 0 && (g5 == 0 || g5 == 0xffff)) {
                byte[] v4 = new byte[] { raw[12], raw[13], raw[14], raw[15] };
                return isPrivateOrReservedIpv4(v4);
            }
            return false;
        }
        // Fail closed on unrecognized InetAddress shapes.
        return true;
    }

    private static String classifyIoExceptionPrefix(
        IOException ex,
        boolean wasCancelledByUser,
        boolean wasCallCanceled
    ) {
        if (wasCancelledByUser) return "[cancelled] ";
        String msg = ex.getMessage();
        if (msg != null && msg.contains("[bad_response]")) return "";
        if (msg != null && msg.contains("[ssrf]")) return "[invalid_url] ";
        if (ex instanceof SocketTimeoutException) return "[timeout] ";
        // OkHttp's callTimeout invokes cancel() on timeout, so inspect timeout before isCanceled().
        if (ex instanceof InterruptedIOException) {
            if (msg != null && msg.toLowerCase(Locale.ROOT).contains("timeout")) {
                return "[timeout] ";
            }
        }
        if (wasCallCanceled) return "[cancelled] ";
        if (
            ex instanceof InterruptedIOException ||
            ex instanceof UnknownHostException ||
            ex instanceof ConnectException ||
            ex instanceof SocketException ||
            ex instanceof SSLException
        ) {
            return "[network] ";
        }
        return "";
    }

    private static byte[] readBoundedBytes(ResponseBody body) throws IOException {
        if (body == null) return new byte[0];
        long contentLength = body.contentLength();
        if (contentLength > MAX_RESPONSE_BYTES) {
            throw new IOException("[bad_response] Response body exceeded maximum allowed size.");
        }
        try (InputStream in = body.byteStream(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int total = 0;
            int read;
            while ((read = in.read(buffer)) != -1) {
                total += read;
                if (total > MAX_RESPONSE_BYTES) {
                    throw new IOException("[bad_response] Response body exceeded maximum allowed size.");
                }
                out.write(buffer, 0, read);
            }
            return out.toByteArray();
        }
    }

    @Override
    protected void handleOnDestroy() {
        List<CallEntry> entries;
        synchronized (callLock) {
            entries = new ArrayList<>(activeCalls.values());
            activeCalls.clear();
            pendingCancelledIds.clear();
        }
        for (CallEntry entry : entries) {
            entry.cancelledByUser = true;
            entry.call.cancel();
        }
        super.handleOnDestroy();
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        String requestId = call.getString("requestId");
        CallEntry toCancel = null;
        if (requestId != null && !requestId.isEmpty() && requestId.length() <= 64) {
            synchronized (callLock) {
                toCancel = activeCalls.remove(requestId);
                if (toCancel != null) {
                    toCancel.cancelledByUser = true;
                } else if (!pendingCancelledIds.contains(requestId)) {
                    if (pendingCancelledIds.size() >= MAX_PENDING_CANCEL_IDS) {
                        Iterator<String> it = pendingCancelledIds.iterator();
                        if (it.hasNext()) {
                            it.next();
                            it.remove();
                        }
                    }
                    pendingCancelledIds.add(requestId);
                }
            }
        }
        if (toCancel != null) {
            toCancel.call.cancel();
        }
        JSObject result = new JSObject();
        result.put("cancelled", true);
        call.resolve(result);
    }

    @PluginMethod
    public void request(PluginCall call) {
        final String providedId = call.getString("requestId");
        final String requestId = (providedId != null && !providedId.isEmpty() && providedId.length() <= 64)
            ? providedId
            : UUID.randomUUID().toString();

        synchronized (callLock) {
            if (pendingCancelledIds.remove(requestId)) {
                call.reject("AiHttp request failed: [cancelled] Request cancelled.");
                return;
            }
        }

        final String urlString = call.getString("url");
        if (urlString == null || urlString.isEmpty()) {
            call.reject("[invalid_url] Missing required url parameter.");
            return;
        }
        final HttpUrl parsedUrl = HttpUrl.parse(urlString);
        if (parsedUrl == null || !"https".equalsIgnoreCase(parsedUrl.scheme())) {
            call.reject("[invalid_url] AiHttp only allows HTTPS endpoints.");
            return;
        }
        if (
            !parsedUrl.encodedUsername().isEmpty() ||
            !parsedUrl.encodedPassword().isEmpty() ||
            parsedUrl.encodedFragment() != null
        ) {
            call.reject("[invalid_url] URL must not contain credentials or fragments.");
            return;
        }

        final String rawMethod = call.getString("method", "POST");
        final String method = rawMethod != null ? rawMethod.toUpperCase(Locale.ROOT) : "POST";
        if (!"POST".equals(method) && !"GET".equals(method)) {
            call.reject("AiHttp only supports GET and POST requests.");
            return;
        }

        String body = call.getString("body");
        if (body == null) body = "";
        if ("GET".equals(method) && !body.isEmpty()) {
            call.reject("AiHttp GET requests cannot include a body.");
            return;
        }
        final byte[] payload = body.getBytes(StandardCharsets.UTF_8);
        if (payload.length > MAX_REQUEST_BYTES) {
            call.reject("Request body exceeded maximum allowed size.");
            return;
        }

        final JSObject reqHeaders = call.getObject("headers", new JSObject());
        final Integer rawTimeout = call.getInt("timeoutMs", 120_000);
        final int timeoutMs = rawTimeout != null && rawTimeout > 0
            ? Math.max(MIN_TIMEOUT_MS, Math.min(rawTimeout, MAX_TIMEOUT_MS))
            : 120_000;
        final boolean allowLocalNetwork = Boolean.TRUE.equals(call.getBoolean("allowLocalNetwork", false));

        try {
            Request.Builder requestBuilder = new Request.Builder().url(parsedUrl);
            if (reqHeaders != null) {
                Iterator<String> keys = reqHeaders.keys();
                while (keys.hasNext()) {
                    String key = keys.next();
                    String value = reqHeaders.getString(key);
                    if (value == null) continue;
                    String lower = key.toLowerCase(Locale.ROOT);
                    if (!ALLOWED_HEADERS.contains(lower)) continue;
                    if (hasControlChars(key) || hasControlChars(value)) {
                        call.reject("AiHttp header contains invalid control characters.");
                        return;
                    }
                    if ("content-type".equals(lower)) {
                        String essence = value.split(";", -1)[0].trim().toLowerCase(Locale.ROOT);
                        if (!"application/json".equals(essence)) {
                            call.reject("AiHttp only allows application/json Content-Type.");
                            return;
                        }
                    }
                    requestBuilder.header(key, value);
                }
            }
            requestBuilder.method(
                method,
                "POST".equals(method) ? RequestBody.create(payload, JSON_MEDIA_TYPE) : null
            );

            OkHttpClient base = allowLocalNetwork ? LOCAL_BASE_CLIENT : PUBLIC_BASE_CLIENT;
            OkHttpClient client = base.newBuilder()
                .connectTimeout(Math.min(timeoutMs, 10_000), TimeUnit.MILLISECONDS)
                .readTimeout(timeoutMs, TimeUnit.MILLISECONDS)
                .writeTimeout(timeoutMs, TimeUnit.MILLISECONDS)
                .callTimeout(timeoutMs, TimeUnit.MILLISECONDS)
                .build();

            Call httpCall = client.newCall(requestBuilder.build());
            final CallEntry entry = new CallEntry(httpCall);
            CallEntry previous = null;
            synchronized (callLock) {
                if (pendingCancelledIds.remove(requestId)) {
                    call.reject("AiHttp request failed: [cancelled] Request cancelled.");
                    return;
                }
                previous = activeCalls.put(requestId, entry);
                if (previous != null) {
                    previous.cancelledByUser = true;
                }
            }
            if (previous != null) {
                previous.call.cancel();
            }

            httpCall.enqueue(new Callback() {
                private void removeSelf() {
                    synchronized (callLock) {
                        if (activeCalls.get(requestId) == entry) {
                            activeCalls.remove(requestId);
                        }
                    }
                }

                @Override
                public void onFailure(@NonNull Call c, @NonNull IOException ex) {
                    removeSelf();
                    String prefix = classifyIoExceptionPrefix(ex, entry.cancelledByUser, c.isCanceled());
                    String detail = ex.getMessage() != null ? ex.getMessage() : ex.getClass().getSimpleName();
                    if (detail.length() > 200) detail = detail.substring(0, 200);
                    call.reject("AiHttp request failed: " + prefix + detail);
                }

                @Override
                public void onResponse(@NonNull Call c, @NonNull Response response) {
                    try (Response res = response) {
                        int code = res.code();
                        if (code >= 300 && code < 400) {
                            call.reject("AiHttp request failed: [bad_response] Redirects are disabled for AI endpoints.");
                            return;
                        }
                        byte[] responseBytes = readBoundedBytes(res.body());
                        JSObject result = new JSObject();
                        result.put("status", code);
                        result.put("data", new String(responseBytes, StandardCharsets.UTF_8));
                        call.resolve(result);
                    } catch (IOException ex) {
                        String prefix = classifyIoExceptionPrefix(ex, entry.cancelledByUser, c.isCanceled());
                        String detail = ex.getMessage() != null ? ex.getMessage() : ex.getClass().getSimpleName();
                        if (detail.length() > 200) detail = detail.substring(0, 200);
                        call.reject("AiHttp request failed: " + prefix + detail);
                    } catch (Exception ex) {
                        call.reject("AiHttp request failed: " + ex.getClass().getSimpleName());
                    } finally {
                        removeSelf();
                    }
                }
            });
        } catch (Exception ex) {
            call.reject("AiHttp request failed: " + ex.getClass().getSimpleName());
        }
    }
}
