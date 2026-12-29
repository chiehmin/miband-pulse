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
import java.net.SocketException;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Iterator;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import javax.net.ssl.SSLException;
import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.CookieJar;
import okhttp3.Dispatcher;
import okhttp3.HttpUrl;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;

/**
 * CORS-free HTTPS transport for user-configured OpenAI-compatible AI endpoints.
 *
 * Intentionally narrow: GET and POST only, HTTPS only, no redirects, no cookies, bounded
 * request/response sizes, and an allowlist of headers (Authorization, Content-Type,
 * Accept, X-Title, HTTP-Referer, User-Agent). It never logs request bodies or keys.
 */
@CapacitorPlugin(name = "AiHttp")
public class AiHttpPlugin extends Plugin {

    private static final int MAX_REQUEST_BYTES = 512 * 1024;
    private static final int MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
    private static final int MIN_TIMEOUT_MS = 5_000;
    private static final int MAX_TIMEOUT_MS = 300_000;
    private static final Set<String> ALLOWED_HEADERS = new HashSet<>(
        Arrays.asList(
            "authorization",
            "content-type",
            "accept",
            "x-title",
            "http-referer",
            "user-agent"
        )
    );
    private static final OkHttpClient BASE_CLIENT = createBaseClient();

    private static OkHttpClient createBaseClient() {
        Dispatcher dispatcher = new Dispatcher();
        dispatcher.setMaxRequestsPerHost(2);
        return new OkHttpClient.Builder()
            .dispatcher(dispatcher)
            .cookieJar(CookieJar.NO_COOKIES)
            .followRedirects(false)
            .followSslRedirects(false)
            .build();
    }

    private static String classifyIoExceptionPrefix(IOException ex) {
        if (ex instanceof SocketTimeoutException) return "[timeout] ";
        if (ex instanceof InterruptedIOException) {
            String msg = ex.getMessage();
            if (msg != null && msg.toLowerCase(Locale.ROOT).contains("timeout")) {
                return "[timeout] ";
            }
            return "[network] ";
        }
        if (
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
            throw new IOException("Response body exceeded maximum allowed size.");
        }
        try (InputStream in = body.byteStream(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int total = 0;
            int read;
            while ((read = in.read(buffer)) != -1) {
                total += read;
                if (total > MAX_RESPONSE_BYTES) {
                    throw new IOException("Response body exceeded maximum allowed size.");
                }
                out.write(buffer, 0, read);
            }
            return out.toByteArray();
        }
    }

    @PluginMethod
    public void request(PluginCall call) {
        final String urlString = call.getString("url");
        if (urlString == null || urlString.isEmpty()) {
            call.reject("Missing required url parameter.");
            return;
        }
        final HttpUrl parsedUrl = HttpUrl.parse(urlString);
        if (parsedUrl == null || !"https".equalsIgnoreCase(parsedUrl.scheme())) {
            call.reject("Blocked URL: AiHttp only allows HTTPS endpoints.");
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

        try {
            Request.Builder requestBuilder = new Request.Builder().url(parsedUrl);
            if (reqHeaders != null) {
                Iterator<String> keys = reqHeaders.keys();
                while (keys.hasNext()) {
                    String key = keys.next();
                    String value = reqHeaders.getString(key);
                    if (value == null) continue;
                    if (ALLOWED_HEADERS.contains(key.toLowerCase(Locale.ROOT))) {
                        requestBuilder.header(key, value);
                    }
                }
            }
            requestBuilder.method(
                method,
                "POST".equals(method) ? RequestBody.create(payload, null) : null
            );

            OkHttpClient client = BASE_CLIENT.newBuilder()
                .connectTimeout(timeoutMs, TimeUnit.MILLISECONDS)
                .readTimeout(timeoutMs, TimeUnit.MILLISECONDS)
                .writeTimeout(timeoutMs, TimeUnit.MILLISECONDS)
                .callTimeout(timeoutMs, TimeUnit.MILLISECONDS)
                .build();

            client.newCall(requestBuilder.build()).enqueue(new Callback() {
                @Override
                public void onFailure(@NonNull Call httpCall, @NonNull IOException ex) {
                    String prefix = classifyIoExceptionPrefix(ex);
                    String detail = ex.getMessage() != null
                        ? ex.getMessage()
                        : ex.getClass().getSimpleName();
                    call.reject(
                        "AiHttp request failed: " + prefix + ex.getClass().getSimpleName() + ": " + detail,
                        ex
                    );
                }

                @Override
                public void onResponse(@NonNull Call httpCall, @NonNull Response response) {
                    try (Response res = response) {
                        byte[] responseBytes = readBoundedBytes(res.body());
                        JSObject result = new JSObject();
                        result.put("status", res.code());
                        result.put("data", new String(responseBytes, StandardCharsets.UTF_8));
                        call.resolve(result);
                    } catch (Exception ex) {
                        call.reject(
                            "AiHttp request failed: " + ex.getClass().getSimpleName() + ": " + ex.getMessage(),
                            ex
                        );
                    }
                }
            });
        } catch (Exception ex) {
            call.reject(
                "AiHttp request failed: " + ex.getClass().getSimpleName() + ": " + ex.getMessage(),
                ex
            );
        }
    }
}
