package dev.cmwang.mibandpulse;

import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Lightweight native HTTP transport for Xiaomi Passport and Mi Fitness Cloud.
 *
 * Unlike CapacitorHttp, this plugin NEVER auto-parses JSON responses (preserving
 * Xiaomi's `&&&START&&&{...}` prefix and 64-bit integer nonces verbatim), disables
 * implicit cookie jar sharing, and returns every `Set-Cookie` header as an array.
 */
@CapacitorPlugin(name = "MiHttp")
public class MiHttpPlugin extends Plugin {

    private static final ExecutorService EXECUTOR = Executors.newCachedThreadPool();

    @PluginMethod
    public void request(PluginCall call) {
        final String urlString = call.getString("url");
        if (urlString == null || urlString.isEmpty()) {
            call.reject("Missing required url parameter.");
            return;
        }

        final String method = call.getString("method", "GET").toUpperCase(Locale.ROOT);
        final JSObject reqHeaders = call.getObject("headers", new JSObject());
        final String body = call.getString("body");
        final boolean disableRedirects = Boolean.TRUE.equals(call.getBoolean("disableRedirects", false));
        final String responseType = call.getString("responseType", "text");
        final int timeoutMs = call.getInt("timeoutMs", 30000);

        EXECUTOR.execute(() -> {
            HttpURLConnection conn = null;
            try {
                URL url = new URL(urlString);
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod(method);
                conn.setConnectTimeout(timeoutMs);
                conn.setReadTimeout(timeoutMs);
                conn.setInstanceFollowRedirects(!disableRedirects);
                conn.setUseCaches(false);
                conn.setAllowUserInteraction(false);

                if (reqHeaders != null) {
                    Iterator<String> keys = reqHeaders.keys();
                    while (keys.hasNext()) {
                        String key = keys.next();
                        String value = reqHeaders.getString(key);
                        if (value != null) {
                            conn.setRequestProperty(key, value);
                        }
                    }
                }

                boolean canHaveBody =
                    body != null &&
                    ("POST".equals(method) || "PUT".equals(method) || "PATCH".equals(method) || "DELETE".equals(method));
                if (canHaveBody) {
                    byte[] payload = body.getBytes(StandardCharsets.UTF_8);
                    conn.setDoOutput(true);
                    conn.setFixedLengthStreamingMode(payload.length);
                    try (OutputStream os = conn.getOutputStream()) {
                        os.write(payload);
                        os.flush();
                    }
                }

                int status = conn.getResponseCode();
                InputStream stream = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
                byte[] responseBytes = stream != null ? readAllBytes(stream) : new byte[0];

                JSObject headersOut = new JSObject();
                JSArray setCookies = new JSArray();

                Map<String, List<String>> headerFields = conn.getHeaderFields();
                if (headerFields != null) {
                    for (Map.Entry<String, List<String>> entry : headerFields.entrySet()) {
                        String key = entry.getKey();
                        List<String> values = entry.getValue();
                        if (key == null || values == null || values.isEmpty()) continue;

                        String lowerKey = key.toLowerCase(Locale.ROOT);
                        if ("set-cookie".equals(lowerKey)) {
                            for (String cookieLine : values) {
                                if (cookieLine != null && !cookieLine.isEmpty()) {
                                    setCookies.put(cookieLine);
                                }
                            }
                        }

                        StringBuilder joined = new StringBuilder();
                        for (int i = 0; i < values.size(); i++) {
                            if (i > 0) joined.append(", ");
                            joined.append(values.get(i));
                        }
                        headersOut.put(lowerKey, joined.toString());
                    }
                }

                JSObject result = new JSObject();
                result.put("status", status);
                result.put("headers", headersOut);
                result.put("setCookies", setCookies);
                if ("bytes".equalsIgnoreCase(responseType)) {
                    result.put("data", Base64.encodeToString(responseBytes, Base64.NO_WRAP));
                } else {
                    result.put("data", new String(responseBytes, StandardCharsets.UTF_8));
                }

                call.resolve(result);
            } catch (Exception ex) {
                call.reject("MiHttp request failed: " + ex.getMessage(), ex);
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
            }
        });
    }

    private static byte[] readAllBytes(InputStream in) throws IOException {
        try (InputStream stream = in; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int n;
            while ((n = stream.read(buffer)) != -1) {
                out.write(buffer, 0, n);
            }
            return out.toByteArray();
        }
    }
}
