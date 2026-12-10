package dev.cmwang.mibandpulse;

import android.util.Base64;
import androidx.annotation.NonNull;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.TimeUnit;
import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.CookieJar;
import okhttp3.Headers;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;

/**
 * Lightweight native HTTP transport for Xiaomi Passport and Mi Fitness Cloud.
 *
 * Unlike CapacitorHttp, this plugin NEVER auto-parses JSON responses (preserving
 * Xiaomi's `&&&START&&&{...}` prefix and 64-bit integer nonces verbatim), uses an
 * isolated OkHttpClient with `CookieJar.NO_COOKIES` (immune to CapacitorCookies'
 * global `CookieHandler.setDefault(...)` hook so auth tokens never bleed into or
 * persist in Android WebView's CookieManager), and returns every `Set-Cookie`
 * header as an array.
 */
@CapacitorPlugin(name = "MiHttp")
public class MiHttpPlugin extends Plugin {

    private static final OkHttpClient BASE_CLIENT = new OkHttpClient.Builder()
        .cookieJar(CookieJar.NO_COOKIES)
        .build();

    @PluginMethod
    public void request(PluginCall call) {
        final String urlString = call.getString("url");
        if (urlString == null || urlString.isEmpty()) {
            call.reject("Missing required url parameter.");
            return;
        }

        final String rawMethod = call.getString("method", "GET");
        final String method = (rawMethod != null && !rawMethod.isEmpty())
            ? rawMethod.toUpperCase(Locale.ROOT)
            : "GET";
        final JSObject reqHeaders = call.getObject("headers", new JSObject());
        final String body = call.getString("body");
        final boolean disableRedirects = Boolean.TRUE.equals(call.getBoolean("disableRedirects", false));
        final String rawResponseType = call.getString("responseType", "text");
        final String responseType = rawResponseType != null ? rawResponseType : "text";
        final Integer rawTimeout = call.getInt("timeoutMs", 30000);
        final int timeoutMs = rawTimeout != null && rawTimeout > 0 ? rawTimeout : 30000;

        try {
            Request.Builder reqBuilder = new Request.Builder().url(urlString);

            if (reqHeaders != null) {
                Iterator<String> keys = reqHeaders.keys();
                while (keys.hasNext()) {
                    String key = keys.next();
                    String value = reqHeaders.getString(key);
                    if (value != null) {
                        reqBuilder.header(key, value);
                    }
                }
            }

            RequestBody requestBody = null;
            if ("POST".equals(method) || "PUT".equals(method) || "PATCH".equals(method)) {
                byte[] payload = body != null ? body.getBytes(StandardCharsets.UTF_8) : new byte[0];
                requestBody = RequestBody.create(payload, null);
            } else if ("DELETE".equals(method) && body != null) {
                requestBody = RequestBody.create(body.getBytes(StandardCharsets.UTF_8), null);
            }
            reqBuilder.method(method, requestBody);

            OkHttpClient client = BASE_CLIENT.newBuilder()
                .connectTimeout(timeoutMs, TimeUnit.MILLISECONDS)
                .readTimeout(timeoutMs, TimeUnit.MILLISECONDS)
                .writeTimeout(timeoutMs, TimeUnit.MILLISECONDS)
                .followRedirects(!disableRedirects)
                .followSslRedirects(!disableRedirects)
                .build();

            client.newCall(reqBuilder.build()).enqueue(new Callback() {
                @Override
                public void onFailure(@NonNull Call httpCall, @NonNull IOException ex) {
                    call.reject("MiHttp request failed: " + ex.getMessage(), ex);
                }

                @Override
                public void onResponse(@NonNull Call httpCall, @NonNull Response response) {
                    try (Response res = response) {
                        int status = res.code();
                        ResponseBody resBody = res.body();
                        byte[] responseBytes = resBody != null ? resBody.bytes() : new byte[0];

                        JSObject headersOut = new JSObject();
                        JSArray setCookies = new JSArray();

                        Headers resHeaders = res.headers();
                        for (String name : resHeaders.names()) {
                            List<String> values = resHeaders.values(name);
                            if (values.isEmpty()) continue;

                            String lowerKey = name.toLowerCase(Locale.ROOT);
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
                    }
                }
            });
        } catch (Exception ex) {
            call.reject("MiHttp request failed: " + ex.getMessage(), ex);
        }
    }
}
