package dev.cmwang.mibandpulse;

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.Looper;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import com.android.billingclient.api.BillingClient;
import com.android.billingclient.api.BillingClientStateListener;
import com.android.billingclient.api.BillingFlowParams;
import com.android.billingclient.api.BillingResult;
import com.android.billingclient.api.ConsumeParams;
import com.android.billingclient.api.PendingPurchasesParams;
import com.android.billingclient.api.ProductDetails;
import com.android.billingclient.api.Purchase;
import com.android.billingclient.api.PurchasesUpdatedListener;
import com.android.billingclient.api.QueryProductDetailsParams;
import com.android.billingclient.api.QueryPurchasesParams;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Zero-server Google Play Billing (9.x) consumable tip jar manager for Android.
 * - Lazily initialized on the first `getTipProducts` or `purchaseTip` call so sideload APK
 *   builds and app startup never touch Google Play Services.
 * - Strictly scoped to `dev.cmwang.mibandpulse.tip.<suffix>` product IDs (max 16 per query).
 * - Deduplicates in-flight `consumeAsync` tokens so `onPurchasesUpdated` and `onResume`
 *   reconciliation never race on the same purchase token.
 */
final class MiBillingManager implements PurchasesUpdatedListener {

    private static final String TIP_PRODUCT_PREFIX = "dev.cmwang.mibandpulse.tip.";
    private static final String BILLING_PREFS_NAME = "miband_pulse_billing_prefs";
    private static final String KEY_PENDING_TIP_RECONCILE = "has_pending_tip_reconciliation_v1";
    private static final int MAX_TIP_PRODUCT_IDS = 16;
    private static final int MAX_RECENTLY_CONSUMED_TOKENS = 32;
    private static final long CONNECT_TIMEOUT_MS = 10_000L;
    private static final long RESUME_FALLBACK_DELAY_MS = 2_500L;

    private static final ExecutorService PREFS_EXECUTOR = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "mibandpulse-billing-prefs");
        t.setDaemon(true);
        return t;
    });

    private final MiBillingPlugin plugin;
    private final Object lock = new Object();
    private final Object prefsLock = new Object();
    private final AtomicLong reconcileGeneration = new AtomicLong(0L);
    private long lastWrittenReconcileGen = -1L;
    @Nullable
    private volatile Boolean pendingReconcileCached = null;
    private final ScheduledExecutorService timeoutScheduler = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "mibandpulse-billing-timeout");
        t.setDaemon(true);
        return t;
    });

    @Nullable
    private BillingClient billingClient;
    private boolean connecting = false;
    private long connectGeneration = 0L;
    private boolean destroyed = false;
    @Nullable
    private ScheduledFuture<?> connectTimeoutTask;
    @Nullable
    private ScheduledFuture<?> resumeFallbackTask;
    private final List<ConnectCallback> pendingConnectCallbacks = new ArrayList<>();
    private final Map<String, ProductDetails> cachedProducts = new HashMap<>();
    private final Map<String, List<PendingConsumeWaiter>> consumingTokens = new HashMap<>();
    private final Map<String, String> recentlyConsumedTokens =
        new LinkedHashMap<String, String>(MAX_RECENTLY_CONSUMED_TOKENS, 0.75f, false) {
            @Override
            protected boolean removeEldestEntry(Map.Entry<String, String> eldest) {
                return size() > MAX_RECENTLY_CONSUMED_TOKENS;
            }
        };

    @Nullable
    private PluginCall pendingPurchaseCall;
    @Nullable
    private String pendingPurchaseProductId;
    private boolean billingFlowActive = false;

    private interface ConnectCallback {
        void onResult(@Nullable BillingClient client);
    }

    private static final class PendingConsumeWaiter {
        @NonNull
        final PluginCall call;
        @Nullable
        final String productId;
        @Nullable
        final String orderId;

        PendingConsumeWaiter(@NonNull PluginCall call, @Nullable String productId, @Nullable String orderId) {
            this.call = call;
            this.productId = productId;
            this.orderId = orderId;
        }
    }

    private interface ConsumeDoneCallback {
        void onDone(boolean success);
    }

    MiBillingManager(@NonNull MiBillingPlugin plugin) {
        this.plugin = plugin;
    }

    static boolean isValidTipProductId(@Nullable String raw) {
        if (raw == null || !raw.startsWith(TIP_PRODUCT_PREFIX)) return false;
        int suffixLen = raw.length() - TIP_PRODUCT_PREFIX.length();
        if (suffixLen <= 0 || suffixLen > 40) return false;
        for (int i = TIP_PRODUCT_PREFIX.length(); i < raw.length(); i++) {
            char c = raw.charAt(i);
            boolean isLower = c >= 'a' && c <= 'z';
            boolean isDigit = c >= '0' && c <= '9';
            if (!isLower && !isDigit && c != '_') return false;
        }
        return true;
    }

    @Nullable
    private static List<String> parseRequestedProductIds(@NonNull PluginCall call) {
        JSArray rawArray = call.getArray("productIds");
        if (rawArray == null || rawArray.length() == 0 || rawArray.length() > MAX_TIP_PRODUCT_IDS) {
            return null;
        }
        Set<String> seen = new LinkedHashSet<>();
        for (int i = 0; i < rawArray.length(); i++) {
            Object item = rawArray.opt(i);
            if (!(item instanceof String)) return null;
            String id = (String) item;
            if (!isValidTipProductId(id)) return null;
            seen.add(id);
        }
        return seen.isEmpty() ? null : new ArrayList<>(seen);
    }

    private static boolean isTipOnlyPurchase(@NonNull Purchase purchase) {
        List<String> products = purchase.getProducts();
        if (products.isEmpty()) return false;
        for (String id : products) {
            if (!isValidTipProductId(id)) return false;
        }
        return true;
    }

    @Nullable
    private static ProductDetails.OneTimePurchaseOfferDetails resolveOffer(@NonNull ProductDetails details) {
        ProductDetails.OneTimePurchaseOfferDetails primary = details.getOneTimePurchaseOfferDetails();
        if (primary != null) return primary;
        List<ProductDetails.OneTimePurchaseOfferDetails> list = details.getOneTimePurchaseOfferDetailsList();
        if (list != null && !list.isEmpty()) {
            return list.get(0);
        }
        return null;
    }

    private static void resolveUnavailableProducts(@NonNull PluginCall call) {
        JSObject out = new JSObject();
        out.put("available", false);
        out.put("products", new JSArray());
        call.resolve(out);
    }

    private boolean hasPendingTipReconciliation() {
        Boolean cached = pendingReconcileCached;
        if (cached != null) return cached;
        Context ctx = plugin.getContext();
        if (ctx == null) return false;
        synchronized (prefsLock) {
            Boolean again = pendingReconcileCached;
            if (again != null) return again;
            try {
                SharedPreferences prefs = ctx.getApplicationContext()
                    .getSharedPreferences(BILLING_PREFS_NAME, Context.MODE_PRIVATE);
                boolean value = prefs.getBoolean(KEY_PENDING_TIP_RECONCILE, false);
                pendingReconcileCached = value;
                return value;
            } catch (RuntimeException ignored) {
                return false;
            }
        }
    }

    private void runIfPendingTipReconciliation(@NonNull Runnable action) {
        Boolean cached = pendingReconcileCached;
        if (Boolean.FALSE.equals(cached)) return;
        if (Boolean.TRUE.equals(cached) && Looper.myLooper() != Looper.getMainLooper()) {
            synchronized (lock) {
                if (destroyed) return;
            }
            action.run();
            return;
        }
        PREFS_EXECUTOR.execute(() -> {
            synchronized (lock) {
                if (destroyed) return;
            }
            if (hasPendingTipReconciliation()) {
                action.run();
            }
        });
    }

    private void markPendingTipReconciliation() {
        long gen = reconcileGeneration.incrementAndGet();
        pendingReconcileCached = Boolean.TRUE;
        PREFS_EXECUTOR.execute(() -> writePendingTipReconciliation(true, gen));
    }

    private boolean clearPendingTipReconciliationIfClean(long expectedGen) {
        synchronized (lock) {
            if (destroyed || billingFlowActive || !consumingTokens.isEmpty()) return false;
            if (reconcileGeneration.get() != expectedGen) return false;
        }
        return writePendingTipReconciliation(false, expectedGen);
    }

    private boolean writePendingTipReconciliation(boolean pending, long targetGen) {
        Context ctx = plugin.getContext();
        if (ctx == null) return false;
        synchronized (prefsLock) {
            if (!pending && reconcileGeneration.get() != targetGen) {
                return false;
            }
            if (targetGen >= 0L && (targetGen < lastWrittenReconcileGen || (pending && targetGen == lastWrittenReconcileGen))) {
                return false;
            }
            try {
                SharedPreferences prefs = ctx.getApplicationContext()
                    .getSharedPreferences(BILLING_PREFS_NAME, Context.MODE_PRIVATE);
                boolean committed = prefs.getBoolean(KEY_PENDING_TIP_RECONCILE, false) == pending
                    || prefs.edit().putBoolean(KEY_PENDING_TIP_RECONCILE, pending).commit();
                if (committed) {
                    if (targetGen >= 0L) {
                        lastWrittenReconcileGen = targetGen;
                    }
                    if (pending || reconcileGeneration.get() == targetGen) {
                        pendingReconcileCached = pending;
                    }
                }
                return committed;
            } catch (RuntimeException ignored) {
                // Best-effort persistence; ignore storage errors.
                return false;
            }
        }
    }

    private static void resolvePurchasedCall(
        @NonNull PluginCall call,
        @Nullable String productId,
        @Nullable String orderId
    ) {
        JSObject out = new JSObject();
        out.put("status", "purchased");
        if (productId != null && !productId.isEmpty()) {
            out.put("productId", productId);
        }
        if (orderId != null && !orderId.isEmpty()) {
            out.put("transactionId", orderId);
        }
        call.resolve(out);
    }

    private void settleBillingError(
        @NonNull PluginCall call,
        int code,
        @Nullable String productId,
        @Nullable BillingClient client
    ) {
        if (code == BillingClient.BillingResponseCode.USER_CANCELED) {
            JSObject out = new JSObject();
            out.put("status", "cancelled");
            if (productId != null && !productId.isEmpty()) {
                out.put("productId", productId);
            }
            call.resolve(out);
            if (client != null) {
                runIfPendingTipReconciliation(() -> reconcileUnconsumedTipPurchases(client));
            }
        } else if (code == BillingClient.BillingResponseCode.ITEM_ALREADY_OWNED) {
            markPendingTipReconciliation();
            if (client != null) {
                reconcileUnconsumedTipPurchases(client);
            }
            call.reject("Previous tip is still being finalized", "ITEM_ALREADY_OWNED");
        } else if (code == BillingClient.BillingResponseCode.NETWORK_ERROR
            || code == BillingClient.BillingResponseCode.SERVICE_TIMEOUT
            || code == BillingClient.BillingResponseCode.SERVICE_DISCONNECTED) {
            // Leave KEY_PENDING_TIP_RECONCILE intact for the next connected onResume/onLoad
            // instead of probing a disconnected/timed-out service right away.
            call.reject("Network error during purchase", "NETWORK_ERROR");
        } else if (code == BillingClient.BillingResponseCode.BILLING_UNAVAILABLE
            || code == BillingClient.BillingResponseCode.SERVICE_UNAVAILABLE
            || code == BillingClient.BillingResponseCode.FEATURE_NOT_SUPPORTED) {
            call.reject("Google Play Billing is unavailable", "BILLING_UNAVAILABLE");
        } else if (code == BillingClient.BillingResponseCode.ITEM_UNAVAILABLE) {
            call.reject("Tip product not found", "PRODUCT_NOT_FOUND");
            if (client != null) {
                runIfPendingTipReconciliation(() -> reconcileUnconsumedTipPurchases(client));
            }
        } else {
            call.reject("Purchase failed", "PURCHASE_FAILED");
            if (client != null) {
                runIfPendingTipReconciliation(() -> reconcileUnconsumedTipPurchases(client));
            }
        }
    }

    private void withConnectedClient(@NonNull ConnectCallback callback) {
        withConnectedClient(callback, false);
    }

    private void withConnectedClient(@NonNull ConnectCallback callback, boolean allowReplaceDuringActiveFlow) {
        BillingClient clientToStart = null;
        BillingClient readyClient = null;
        BillingClient staleClientToClose = null;
        long startGen = 0L;
        boolean failImmediately = false;

        synchronized (lock) {
            if (destroyed) {
                failImmediately = true;
            } else {
                if (billingClient != null) {
                    int state = billingClient.getConnectionState();
                    if (state == BillingClient.ConnectionState.CLOSED) {
                        billingClient = null;
                    } else if (!connecting && state == BillingClient.ConnectionState.CONNECTING) {
                        // Never tear down a CONNECTING client that owns an in-flight consumeAsync
                        // or active billing sheet (Play Billing 9.x auto-reconnection enters
                        // CONNECTING while servicing consumeAsync, and endConnection() would
                        // unregister the BroadcastReceiver and shutdownNow() the executor).
                        if (!consumingTokens.isEmpty()
                            || (billingFlowActive && !allowReplaceDuringActiveFlow)) {
                            failImmediately = true;
                        } else {
                            staleClientToClose = billingClient;
                            billingClient = null;
                            connectGeneration++;
                            cancelConnectTimeoutLocked();
                        }
                    } else if (!connecting
                        && state != BillingClient.ConnectionState.CONNECTED
                        && !consumingTokens.isEmpty()) {
                        // Never start a fresh connection / timeout cycle on a DISCONNECTED client
                        // while an in-flight consumeAsync is still active on that client.
                        failImmediately = true;
                    }
                }
                if (billingClient == null) {
                    Context ctx = plugin.getContext();
                    if (ctx == null) {
                        failImmediately = true;
                    } else {
                        try {
                            billingClient = BillingClient.newBuilder(ctx.getApplicationContext())
                                .setListener(this)
                                .enablePendingPurchases(
                                    PendingPurchasesParams.newBuilder().enableOneTimeProducts().build()
                                )
                                .enableAutoServiceReconnection()
                                .build();
                        } catch (RuntimeException ex) {
                            failImmediately = true;
                        }
                    }
                }
                if (!failImmediately && billingClient != null) {
                    // Note: with enableAutoServiceReconnection() in Play Billing 9.x, isReady()
                    // returns true even while DISCONNECTED (0), which would bypass startConnection()
                    // and fail launchBillingFlow on API 24-28 or block the UI thread on API 29+.
                    if (billingClient.getConnectionState() == BillingClient.ConnectionState.CONNECTED) {
                        readyClient = billingClient;
                    } else {
                        pendingConnectCallbacks.add(callback);
                        if (!connecting) {
                            connecting = true;
                            startGen = ++connectGeneration;
                            clientToStart = billingClient;
                            cancelConnectTimeoutLocked();
                            final long timeoutGen = startGen;
                            connectTimeoutTask = timeoutScheduler.schedule(
                                () -> finishConnect(timeoutGen, null, true),
                                CONNECT_TIMEOUT_MS,
                                TimeUnit.MILLISECONDS
                            );
                        }
                    }
                }
            }
        }

        if (staleClientToClose != null) {
            try {
                staleClientToClose.endConnection();
            } catch (RuntimeException ignored) {
                // Ignore teardown failures on stale CONNECTING client.
            }
        }
        if (failImmediately) {
            callback.onResult(null);
            return;
        }
        if (readyClient != null) {
            callback.onResult(readyClient);
            return;
        }
        if (clientToStart != null) {
            final BillingClient client = clientToStart;
            final long attemptGen = startGen;
            try {
                client.startConnection(new BillingClientStateListener() {
                    @Override
                    public void onBillingSetupFinished(@NonNull BillingResult billingResult) {
                        if (billingResult.getResponseCode() == BillingClient.BillingResponseCode.OK) {
                            finishConnect(attemptGen, client, false);
                        } else {
                            finishConnect(attemptGen, null, false);
                        }
                    }

                    @Override
                    public void onBillingServiceDisconnected() {
                        finishConnect(attemptGen, null, false);
                    }
                });
            } catch (RuntimeException ex) {
                finishConnect(attemptGen, null, false);
            }
        }
    }

    private void cancelConnectTimeoutLocked() {
        if (connectTimeoutTask != null) {
            connectTimeoutTask.cancel(false);
            connectTimeoutTask = null;
        }
    }

    private void cancelResumeFallbackLocked() {
        if (resumeFallbackTask != null) {
            resumeFallbackTask.cancel(false);
            resumeFallbackTask = null;
        }
    }

    private void finishConnect(long generation, @Nullable BillingClient connectedClient, boolean timedOut) {
        List<ConnectCallback> callbacks;
        BillingClient clientToClose = null;
        synchronized (lock) {
            if (generation != connectGeneration) return;
            connecting = false;
            cancelConnectTimeoutLocked();
            if (timedOut && billingClient != null) {
                connectGeneration++;
                if (consumingTokens.isEmpty()) {
                    int state = billingClient.getConnectionState();
                    if (state != BillingClient.ConnectionState.CONNECTED) {
                        if (state != BillingClient.ConnectionState.CLOSED) {
                            clientToClose = billingClient;
                        }
                        billingClient = null;
                    }
                }
            }
            if (destroyed) {
                connectedClient = null;
            }
            if (pendingConnectCallbacks.isEmpty()) {
                callbacks = Collections.emptyList();
            } else {
                callbacks = new ArrayList<>(pendingConnectCallbacks);
                pendingConnectCallbacks.clear();
            }
        }
        if (clientToClose != null) {
            try {
                clientToClose.endConnection();
            } catch (RuntimeException ignored) {
                // Ignore teardown failures on timed-out client.
            }
        }
        for (ConnectCallback cb : callbacks) {
            cb.onResult(connectedClient);
        }
    }

    private void consumeTipPurchase(
        @NonNull BillingClient client,
        @NonNull Purchase purchase,
        @Nullable PluginCall callToResolve,
        @Nullable String productIdForCall
    ) {
        consumeTipPurchase(client, purchase, callToResolve, productIdForCall, true, null);
    }

    private void consumeTipPurchase(
        @NonNull BillingClient client,
        @NonNull Purchase purchase,
        @Nullable PluginCall callToResolve,
        @Nullable String productIdForCall,
        boolean clearPendingFlagViaRecheck,
        @Nullable ConsumeDoneCallback onDone
    ) {
        final String token = purchase.getPurchaseToken();
        if (token.isEmpty()) {
            markPendingTipReconciliation();
            if (callToResolve != null) {
                callToResolve.reject("Missing purchase token", "CONSUME_FAILED");
            }
            if (onDone != null) onDone.onDone(false);
            return;
        }
        final String purchaseOrderId = purchase.getOrderId();
        boolean alreadyConsumed = false;
        String cachedOrderId = null;
        boolean attachedToInFlight = false;
        synchronized (lock) {
            if (recentlyConsumedTokens.containsKey(token)) {
                alreadyConsumed = true;
                cachedOrderId = recentlyConsumedTokens.get(token);
            } else {
                List<PendingConsumeWaiter> waiters = consumingTokens.get(token);
                if (waiters != null) {
                    attachedToInFlight = true;
                    if (callToResolve != null) {
                        waiters.add(new PendingConsumeWaiter(callToResolve, productIdForCall, purchaseOrderId));
                    }
                } else {
                    List<PendingConsumeWaiter> fresh = new ArrayList<>();
                    if (callToResolve != null) {
                        fresh.add(new PendingConsumeWaiter(callToResolve, productIdForCall, purchaseOrderId));
                    }
                    consumingTokens.put(token, fresh);
                    if (clearPendingFlagViaRecheck) {
                        reconcileGeneration.incrementAndGet();
                    }
                }
            }
        }

        if (alreadyConsumed) {
            if (callToResolve != null) {
                String orderId = (purchaseOrderId != null && !purchaseOrderId.isEmpty())
                    ? purchaseOrderId
                    : cachedOrderId;
                resolvePurchasedCall(callToResolve, productIdForCall, orderId);
            }
            if (clearPendingFlagViaRecheck && hasPendingTipReconciliation()) {
                reconcileUnconsumedTipPurchases(client);
            }
            if (onDone != null) onDone.onDone(true);
            return;
        }
        if (attachedToInFlight) {
            if (onDone != null) onDone.onDone(false);
            return;
        }

        ConsumeParams params = ConsumeParams.newBuilder().setPurchaseToken(token).build();
        try {
            client.consumeAsync(params, (billingResult, outToken) -> {
                int code = billingResult.getResponseCode();
                boolean ok;
                List<PendingConsumeWaiter> waiters;
                String fallbackOrderId = "";
                synchronized (lock) {
                    waiters = consumingTokens.remove(token);
                    boolean wasRecent = recentlyConsumedTokens.containsKey(token);
                    ok = code == BillingClient.BillingResponseCode.OK
                        || (code == BillingClient.BillingResponseCode.ITEM_NOT_OWNED && wasRecent);
                    if (ok) {
                        String oid = (purchaseOrderId != null && !purchaseOrderId.isEmpty())
                            ? purchaseOrderId
                            : (wasRecent ? String.valueOf(recentlyConsumedTokens.get(token)) : "");
                        if (oid != null && !"null".equals(oid)) {
                            fallbackOrderId = oid;
                        }
                        recentlyConsumedTokens.put(token, fallbackOrderId);
                    }
                }
                if (ok) {
                    if (waiters != null) {
                        for (PendingConsumeWaiter w : waiters) {
                            String oid = (w.orderId != null && !w.orderId.isEmpty()) ? w.orderId : fallbackOrderId;
                            resolvePurchasedCall(w.call, w.productId, oid);
                        }
                    }
                    if (clearPendingFlagViaRecheck && hasPendingTipReconciliation()) {
                        reconcileUnconsumedTipPurchases(client);
                    }
                } else {
                    markPendingTipReconciliation();
                    if (waiters != null) {
                        for (PendingConsumeWaiter w : waiters) {
                            w.call.reject("Failed to finish tip purchase", "CONSUME_FAILED");
                        }
                    }
                }
                if (onDone != null) onDone.onDone(ok);
            });
        } catch (RuntimeException ex) {
            List<PendingConsumeWaiter> waiters;
            synchronized (lock) {
                waiters = consumingTokens.remove(token);
            }
            markPendingTipReconciliation();
            if (waiters != null) {
                for (PendingConsumeWaiter w : waiters) {
                    w.call.reject("Failed to finish tip purchase", "CONSUME_FAILED");
                }
            }
            if (onDone != null) onDone.onDone(false);
        }
    }

    private void reconcileUnconsumedTipPurchases(@NonNull BillingClient client) {
        reconcileUnconsumedTipPurchases(client, true);
    }

    private void reconcileUnconsumedTipPurchases(@NonNull BillingClient client, boolean allowRecheck) {
        final long startGen;
        synchronized (lock) {
            // Defer reconciliation while an active Play Billing sheet is in flight (so a dropped
            // onPurchasesUpdated callback is recovered by runResumeFallback with the active call
            // rather than silently consumed and falsely resolved as "cancelled"), and never probe
            // a stale or non-CONNECTED client (which would trigger untracked auto-reconnection).
            if (destroyed
                || billingFlowActive
                || client != billingClient
                || client.getConnectionState() != BillingClient.ConnectionState.CONNECTED) {
                return;
            }
            startGen = reconcileGeneration.get();
        }
        QueryPurchasesParams params = QueryPurchasesParams.newBuilder()
            .setProductType(BillingClient.ProductType.INAPP)
            .build();
        try {
            client.queryPurchasesAsync(params, (billingResult, purchases) -> {
                if (billingResult.getResponseCode() != BillingClient.BillingResponseCode.OK) return;
                synchronized (lock) {
                    if (destroyed
                        || billingFlowActive
                        || client != billingClient
                        || client.getConnectionState() != BillingClient.ConnectionState.CONNECTED) {
                        return;
                    }
                }
                List<Purchase> toConsume = new ArrayList<>();
                boolean hasPending = false;
                for (Purchase purchase : purchases) {
                    if (!isTipOnlyPurchase(purchase)) continue;
                    int state = purchase.getPurchaseState();
                    if (state == Purchase.PurchaseState.PENDING) {
                        hasPending = true;
                    } else if (state == Purchase.PurchaseState.PURCHASED) {
                        toConsume.add(purchase);
                    }
                }
                if (toConsume.isEmpty()) {
                    if (hasPending) {
                        markPendingTipReconciliation();
                    } else {
                        clearPendingTipReconciliationIfClean(startGen);
                    }
                    return;
                }
                final long batchGen;
                final long writeGen;
                if (reconcileGeneration.compareAndSet(startGen, startGen + 1L)) {
                    batchGen = startGen + 1L;
                    writeGen = batchGen;
                } else {
                    writeGen = reconcileGeneration.incrementAndGet();
                    batchGen = -1L;
                }
                writePendingTipReconciliation(true, writeGen);
                final AtomicInteger remaining = new AtomicInteger(toConsume.size());
                final AtomicBoolean anyFailed = new AtomicBoolean(false);
                final boolean pendingPresent = hasPending;
                for (Purchase purchase : toConsume) {
                    consumeTipPurchase(client, purchase, null, null, false, success -> {
                        if (!success) {
                            anyFailed.set(true);
                        }
                        if (remaining.decrementAndGet() == 0 && !anyFailed.get() && !pendingPresent) {
                            if (batchGen == -1L || !clearPendingTipReconciliationIfClean(batchGen)) {
                                if (allowRecheck && hasPendingTipReconciliation()) {
                                    reconcileUnconsumedTipPurchases(client, false);
                                }
                            }
                        }
                    });
                }
            });
        } catch (RuntimeException ignored) {
            // Best-effort reconciliation; ignore on unavailable devices.
        }
    }

    void onLoad() {
        synchronized (lock) {
            if (destroyed || billingFlowActive) return;
        }
        runIfPendingTipReconciliation(() ->
            withConnectedClient(client -> {
                if (client != null) {
                    reconcileUnconsumedTipPurchases(client);
                }
            })
        );
    }

    void onResume() {
        BillingClient connectedClient = null;
        PluginCall activeCall = null;
        String activeProduct = null;
        boolean flowActive = false;
        boolean hasActiveConsume = false;
        synchronized (lock) {
            if (destroyed) return;
            if (billingFlowActive && pendingPurchaseCall != null && pendingPurchaseProductId != null) {
                flowActive = true;
                activeCall = pendingPurchaseCall;
                activeProduct = pendingPurchaseProductId;
            } else if (!consumingTokens.isEmpty()) {
                hasActiveConsume = true;
            } else if (billingClient != null
                && billingClient.getConnectionState() == BillingClient.ConnectionState.CONNECTED) {
                connectedClient = billingClient;
            }
        }
        if (flowActive) {
            // Let onPurchasesUpdated or runResumeFallback resolve and consume the active purchase
            // before reconciling any other unconsumed tips.
            scheduleResumeFallback(activeCall, activeProduct);
            return;
        }
        if (hasActiveConsume) {
            // An in-flight consumeAsync already owns reconciliation on completion (or keeps
            // KEY_PENDING_TIP_RECONCILE = true on failure); avoid probing/replacing the client.
            return;
        }
        if (connectedClient != null) {
            reconcileUnconsumedTipPurchases(connectedClient);
        } else {
            runIfPendingTipReconciliation(() ->
                withConnectedClient(client -> {
                    if (client != null) {
                        reconcileUnconsumedTipPurchases(client);
                    }
                })
            );
        }
    }

    private void scheduleResumeFallback(@NonNull PluginCall expectedCall, @NonNull String expectedProductId) {
        synchronized (lock) {
            if (destroyed || !billingFlowActive || pendingPurchaseCall != expectedCall) return;
            cancelResumeFallbackLocked();
            try {
                resumeFallbackTask = timeoutScheduler.schedule(
                    () -> runResumeFallback(expectedCall, expectedProductId),
                    RESUME_FALLBACK_DELAY_MS,
                    TimeUnit.MILLISECONDS
                );
            } catch (RuntimeException ignored) {
                // Scheduler already shut down.
            }
        }
    }

    private void runResumeFallback(@NonNull PluginCall expectedCall, @NonNull String expectedProductId) {
        synchronized (lock) {
            if (destroyed || !billingFlowActive || pendingPurchaseCall != expectedCall) return;
        }
        withConnectedClient(client -> {
            synchronized (lock) {
                if (destroyed || !billingFlowActive || pendingPurchaseCall != expectedCall) return;
            }
            if (client == null) {
                PluginCall active = takePendingPurchaseCall(expectedCall, null);
                if (active != null) {
                    active.reject("Purchase failed", "PURCHASE_FAILED");
                }
                return;
            }
            QueryPurchasesParams params = QueryPurchasesParams.newBuilder()
                .setProductType(BillingClient.ProductType.INAPP)
                .build();
            try {
                client.queryPurchasesAsync(params, (billingResult, purchases) -> {
                    PluginCall active = takePendingPurchaseCall(expectedCall, null);
                    if (active == null) return;
                    if (billingResult.getResponseCode() != BillingClient.BillingResponseCode.OK) {
                        active.reject("Purchase failed", "PURCHASE_FAILED");
                        return;
                    }
                    for (Purchase purchase : purchases) {
                        if (!isTipOnlyPurchase(purchase)) continue;
                        if (!purchase.getProducts().contains(expectedProductId)) continue;
                        int state = purchase.getPurchaseState();
                        if (state == Purchase.PurchaseState.PURCHASED) {
                            consumeTipPurchase(client, purchase, active, expectedProductId);
                            return;
                        }
                        if (state == Purchase.PurchaseState.PENDING) {
                            markPendingTipReconciliation();
                            JSObject out = new JSObject();
                            out.put("status", "pending");
                            out.put("productId", expectedProductId);
                            active.resolve(out);
                            return;
                        }
                    }
                    JSObject out = new JSObject();
                    out.put("status", "cancelled");
                    out.put("productId", expectedProductId);
                    active.resolve(out);
                    if (hasPendingTipReconciliation()) {
                        reconcileUnconsumedTipPurchases(client);
                    }
                });
            } catch (RuntimeException ex) {
                PluginCall active = takePendingPurchaseCall(expectedCall, null);
                if (active != null) {
                    active.reject("Purchase failed", "PURCHASE_FAILED");
                }
            }
        }, true);
    }

    void detachPendingCallOnReset() {
        PluginCall active = takePendingPurchaseCall(null, null);
        if (active != null) {
            active.reject("Purchase cancelled", "REQUEST_CANCELLED");
        }
    }

    void getTipProducts(@NonNull PluginCall call) {
        List<String> requestedIds = parseRequestedProductIds(call);
        if (requestedIds == null) {
            call.reject("Invalid tip productIds", "INVALID_ARGUMENT");
            return;
        }

        final AtomicBoolean settled = new AtomicBoolean(false);
        withConnectedClient(client -> {
            if (client == null) {
                if (settled.compareAndSet(false, true)) {
                    resolveUnavailableProducts(call);
                }
                return;
            }
            reconcileUnconsumedTipPurchases(client);

            List<QueryProductDetailsParams.Product> productParams = new ArrayList<>(requestedIds.size());
            for (String id : requestedIds) {
                productParams.add(
                    QueryProductDetailsParams.Product.newBuilder()
                        .setProductId(id)
                        .setProductType(BillingClient.ProductType.INAPP)
                        .build()
                );
            }
            QueryProductDetailsParams params = QueryProductDetailsParams.newBuilder()
                .setProductList(productParams)
                .build();
            try {
                client.queryProductDetailsAsync(params, (billingResult, queryResult) -> {
                    if (!settled.compareAndSet(false, true)) return;
                    if (billingResult.getResponseCode() != BillingClient.BillingResponseCode.OK) {
                        resolveUnavailableProducts(call);
                        return;
                    }
                    List<ProductDetails> fetched = queryResult.getProductDetailsList();
                    Map<String, ProductDetails> byId = new HashMap<>();
                    for (ProductDetails details : fetched) {
                        if (isValidTipProductId(details.getProductId()) && resolveOffer(details) != null) {
                            byId.put(details.getProductId(), details);
                        }
                    }
                    synchronized (lock) {
                        cachedProducts.putAll(byId);
                    }
                    JSArray ordered = new JSArray();
                    for (String id : requestedIds) {
                        ProductDetails details = byId.get(id);
                        if (details == null) continue;
                        ProductDetails.OneTimePurchaseOfferDetails offer = resolveOffer(details);
                        if (offer == null) continue;
                        JSObject item = new JSObject();
                        item.put("id", details.getProductId());
                        item.put("title", details.getName());
                        item.put("description", details.getDescription());
                        item.put("displayPrice", offer.getFormattedPrice());
                        item.put("priceMicros", offer.getPriceAmountMicros());
                        item.put("currencyCode", offer.getPriceCurrencyCode());
                        ordered.put(item);
                    }
                    JSObject out = new JSObject();
                    out.put("available", true);
                    out.put("products", ordered);
                    call.resolve(out);
                });
            } catch (RuntimeException ex) {
                if (settled.compareAndSet(false, true)) {
                    resolveUnavailableProducts(call);
                }
            }
        });
    }

    @Nullable
    private PluginCall takePendingPurchaseCall(
        @Nullable PluginCall expectedCall,
        @Nullable String[] outProductId
    ) {
        synchronized (lock) {
            if (expectedCall != null && pendingPurchaseCall != expectedCall) {
                return null;
            }
            PluginCall call = pendingPurchaseCall;
            if (outProductId != null && outProductId.length > 0) {
                outProductId[0] = pendingPurchaseProductId;
            }
            pendingPurchaseCall = null;
            pendingPurchaseProductId = null;
            billingFlowActive = false;
            cancelResumeFallbackLocked();
            return call;
        }
    }

    @Nullable
    private PluginCall takeActiveFlowPurchaseCall(@Nullable String[] outProductId) {
        synchronized (lock) {
            if (!billingFlowActive || pendingPurchaseCall == null) {
                return null;
            }
            PluginCall call = pendingPurchaseCall;
            if (outProductId != null && outProductId.length > 0) {
                outProductId[0] = pendingPurchaseProductId;
            }
            pendingPurchaseCall = null;
            pendingPurchaseProductId = null;
            billingFlowActive = false;
            cancelResumeFallbackLocked();
            return call;
        }
    }

    void purchaseTip(@NonNull PluginCall call) {
        String productId = call.getString("productId");
        if (!isValidTipProductId(productId) || productId == null) {
            call.reject("Invalid tip productId", "INVALID_ARGUMENT");
            return;
        }
        Activity activity = plugin.getActivity();
        if (activity == null || activity.isFinishing() || activity.isDestroyed()) {
            call.reject("Billing UI unavailable", "BILLING_UNAVAILABLE");
            return;
        }

        ProductDetails cached;
        synchronized (lock) {
            if (destroyed) {
                call.reject("Billing unavailable", "BILLING_UNAVAILABLE");
                return;
            }
            if (pendingPurchaseCall != null) {
                call.reject("Another purchase is already in progress", "PURCHASE_IN_PROGRESS");
                return;
            }
            pendingPurchaseCall = call;
            pendingPurchaseProductId = productId;
            billingFlowActive = false;
            cached = cachedProducts.get(productId);
        }

        withConnectedClient(client -> {
            if (client == null) {
                PluginCall active = takePendingPurchaseCall(call, null);
                if (active != null) {
                    active.reject("Google Play Billing is unavailable", "BILLING_UNAVAILABLE");
                }
                return;
            }
            synchronized (lock) {
                if (destroyed || pendingPurchaseCall != call) return;
            }
            if (cached != null) {
                launchPurchaseOnUiThread(client, call, productId, cached);
                return;
            }
            QueryProductDetailsParams.Product single = QueryProductDetailsParams.Product.newBuilder()
                .setProductId(productId)
                .setProductType(BillingClient.ProductType.INAPP)
                .build();
            QueryProductDetailsParams params = QueryProductDetailsParams.newBuilder()
                .setProductList(Collections.singletonList(single))
                .build();
            try {
                client.queryProductDetailsAsync(params, (billingResult, queryResult) -> {
                    synchronized (lock) {
                        if (destroyed || pendingPurchaseCall != call) return;
                    }
                    if (billingResult.getResponseCode() != BillingClient.BillingResponseCode.OK) {
                        PluginCall active = takePendingPurchaseCall(call, null);
                        if (active != null) {
                            active.reject("Google Play Billing is unavailable", "BILLING_UNAVAILABLE");
                        }
                        return;
                    }
                    ProductDetails found = null;
                    for (ProductDetails details : queryResult.getProductDetailsList()) {
                        if (productId.equals(details.getProductId()) && resolveOffer(details) != null) {
                            found = details;
                            break;
                        }
                    }
                    if (found == null) {
                        PluginCall active = takePendingPurchaseCall(call, null);
                        if (active != null) {
                            active.reject("Tip product not found", "PRODUCT_NOT_FOUND");
                        }
                        return;
                    }
                    synchronized (lock) {
                        cachedProducts.put(productId, found);
                    }
                    launchPurchaseOnUiThread(client, call, productId, found);
                });
            } catch (RuntimeException ex) {
                PluginCall active = takePendingPurchaseCall(call, null);
                if (active != null) {
                    active.reject("Failed to query tip product", "PURCHASE_FAILED");
                }
            }
        });
    }

    private void launchPurchaseOnUiThread(
        @NonNull BillingClient client,
        @NonNull PluginCall call,
        @NonNull String productId,
        @NonNull ProductDetails details
    ) {
        Activity activity = plugin.getActivity();
        if (activity == null || activity.isFinishing() || activity.isDestroyed()) {
            PluginCall active = takePendingPurchaseCall(call, null);
            if (active != null) {
                active.reject("Billing UI unavailable", "BILLING_UNAVAILABLE");
            }
            return;
        }
        ProductDetails.OneTimePurchaseOfferDetails offer = resolveOffer(details);
        if (offer == null) {
            PluginCall active = takePendingPurchaseCall(call, null);
            if (active != null) {
                active.reject("Tip product offer unavailable", "PRODUCT_NOT_FOUND");
            }
            return;
        }
        BillingFlowParams.ProductDetailsParams.Builder itemBuilder =
            BillingFlowParams.ProductDetailsParams.newBuilder().setProductDetails(details);
        String offerToken = offer.getOfferToken();
        if (offerToken != null && !offerToken.isEmpty()) {
            itemBuilder.setOfferToken(offerToken);
        }
        BillingFlowParams flowParams = BillingFlowParams.newBuilder()
            .setProductDetailsParamsList(Collections.singletonList(itemBuilder.build()))
            .build();

        activity.runOnUiThread(() -> {
            if (activity.isFinishing() || activity.isDestroyed()) {
                PluginCall active = takePendingPurchaseCall(call, null);
                if (active != null) {
                    active.reject("Billing UI unavailable", "BILLING_UNAVAILABLE");
                }
                return;
            }
            boolean isConnected;
            synchronized (lock) {
                if (destroyed || pendingPurchaseCall != call) return;
                isConnected =
                    client == billingClient &&
                    client.getConnectionState() == BillingClient.ConnectionState.CONNECTED;
                if (isConnected) {
                    // Mark active on the main thread right before launchBillingFlow; any delayed
                    // onPurchasesUpdated from an earlier failed call runs ahead of this runnable.
                    billingFlowActive = true;
                    reconcileGeneration.incrementAndGet();
                }
            }
            if (!isConnected) {
                PluginCall active = takePendingPurchaseCall(call, null);
                if (active != null) {
                    active.reject("Billing service disconnected", "NETWORK_ERROR");
                }
                return;
            }
            BillingResult result;
            try {
                result = client.launchBillingFlow(activity, flowParams);
            } catch (RuntimeException ex) {
                PluginCall active = takePendingPurchaseCall(call, null);
                if (active != null) {
                    active.reject("Failed to launch billing flow", "PURCHASE_FAILED");
                }
                runIfPendingTipReconciliation(() -> reconcileUnconsumedTipPurchases(client));
                return;
            }
            int code = result.getResponseCode();
            if (code == BillingClient.BillingResponseCode.OK) {
                markPendingTipReconciliation();
                return;
            }
            PluginCall active = takePendingPurchaseCall(call, null);
            if (active != null) {
                settleBillingError(active, code, productId, client);
            } else if (code == BillingClient.BillingResponseCode.ITEM_ALREADY_OWNED) {
                markPendingTipReconciliation();
                reconcileUnconsumedTipPurchases(client);
            } else {
                runIfPendingTipReconciliation(() -> reconcileUnconsumedTipPurchases(client));
            }
        });
    }

    @Override
    public void onPurchasesUpdated(@NonNull BillingResult billingResult, @Nullable List<Purchase> purchases) {
        int code = billingResult.getResponseCode();
        if (code == BillingClient.BillingResponseCode.OK && purchases != null) {
            BillingClient client;
            PluginCall expectedCall;
            String expectedProductId;
            synchronized (lock) {
                client = billingClient;
                expectedCall = billingFlowActive ? pendingPurchaseCall : null;
                expectedProductId = billingFlowActive ? pendingPurchaseProductId : null;
            }
            boolean handledActive = false;
            for (Purchase purchase : purchases) {
                if (!isTipOnlyPurchase(purchase)) continue;
                boolean matchesActive = expectedCall != null
                    && !handledActive
                    && expectedProductId != null
                    && purchase.getProducts().contains(expectedProductId);
                int state = purchase.getPurchaseState();
                if (state == Purchase.PurchaseState.PURCHASED) {
                    PluginCall callForThis = matchesActive ? takePendingPurchaseCall(expectedCall, null) : null;
                    if (callForThis != null) handledActive = true;
                    if (client != null) {
                        consumeTipPurchase(
                            client,
                            purchase,
                            callForThis,
                            callForThis != null ? expectedProductId : null
                        );
                    } else {
                        markPendingTipReconciliation();
                        if (callForThis != null) {
                            callForThis.reject("Billing client unavailable", "CONSUME_FAILED");
                        }
                    }
                } else if (state == Purchase.PurchaseState.PENDING) {
                    markPendingTipReconciliation();
                    if (matchesActive) {
                        PluginCall callForThis = takePendingPurchaseCall(expectedCall, null);
                        if (callForThis != null) {
                            JSObject out = new JSObject();
                            out.put("status", "pending");
                            out.put("productId", expectedProductId);
                            callForThis.resolve(out);
                            handledActive = true;
                        }
                    }
                }
            }
            return;
        }

        // Ignore delayed non-OK updates posted by an earlier failed launchBillingFlow while no
        // new billing flow is active on screen.
        String[] productIdHolder = new String[1];
        PluginCall active = takeActiveFlowPurchaseCall(productIdHolder);
        if (active == null) return;
        BillingClient client;
        synchronized (lock) {
            client = billingClient;
        }
        settleBillingError(active, code, productIdHolder[0], client);
    }

    void destroy() {
        BillingClient clientToClose;
        PluginCall active;
        List<ConnectCallback> callbacks;
        List<PendingConsumeWaiter> orphanedWaiters = new ArrayList<>();
        synchronized (lock) {
            destroyed = true;
            connecting = false;
            connectGeneration++;
            reconcileGeneration.incrementAndGet();
            cancelConnectTimeoutLocked();
            cancelResumeFallbackLocked();
            callbacks = new ArrayList<>(pendingConnectCallbacks);
            pendingConnectCallbacks.clear();
            active = pendingPurchaseCall;
            pendingPurchaseCall = null;
            pendingPurchaseProductId = null;
            billingFlowActive = false;
            clientToClose = billingClient;
            billingClient = null;
            cachedProducts.clear();
            for (List<PendingConsumeWaiter> list : consumingTokens.values()) {
                orphanedWaiters.addAll(list);
            }
            consumingTokens.clear();
            recentlyConsumedTokens.clear();
        }
        timeoutScheduler.shutdownNow();
        for (ConnectCallback cb : callbacks) {
            cb.onResult(null);
        }
        if (active != null) {
            active.reject("Purchase cancelled", "REQUEST_CANCELLED");
        }
        if (!orphanedWaiters.isEmpty()) {
            markPendingTipReconciliation();
            for (PendingConsumeWaiter w : orphanedWaiters) {
                w.call.reject("Failed to finish tip purchase", "CONSUME_FAILED");
            }
        }
        if (clientToClose != null) {
            try {
                clientToClose.endConnection();
            } catch (RuntimeException ignored) {
                // Ignore teardown failures on destroyed host.
            }
        }
    }
}
