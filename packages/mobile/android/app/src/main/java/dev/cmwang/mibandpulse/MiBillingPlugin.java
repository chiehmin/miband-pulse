package dev.cmwang.mibandpulse;

import androidx.annotation.NonNull;
import com.getcapacitor.Bridge;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.PluginResult;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Native Capacitor plugin exposing voluntary consumable Google Play Billing tip jar actions.
 * Delegates lifecycle, reconnection, purchase flow, and consumption deduplication to
 * {@link MiBillingManager}, which initializes {@code BillingClient} lazily on first demand.
 */
@CapacitorPlugin(name = "MiBilling")
public class MiBillingPlugin extends Plugin {

    private final MiBillingManager billingManager = new MiBillingManager(this);
    private volatile long bridgeThreadId = -1L;

    /**
     * Routes `resolve`/`reject` back onto Capacitor's single-threaded `CapacitorPlugins` handler
     * so `Bridge.releaseCall` does not mutate Capacitor's unsynchronized `savedCalls` HashMap
     * concurrently from Play Billing, timeout, or UI threads.
     */
    private final class BridgeThreadPluginCall extends PluginCall {
        @NonNull
        final PluginCall delegate;

        BridgeThreadPluginCall(@NonNull PluginCall delegate) {
            super(
                null,
                delegate.getPluginId(),
                delegate.getCallbackId(),
                delegate.getMethodName(),
                delegate.getData()
            );
            this.delegate = delegate;
        }

        private void runOnBridgeThread(@NonNull Runnable task) {
            long targetId = bridgeThreadId;
            if (targetId != -1L && Thread.currentThread().getId() == targetId) {
                task.run();
                return;
            }
            Bridge currentBridge = bridge;
            if (currentBridge != null) {
                currentBridge.execute(task);
            } else {
                task.run();
            }
        }

        @Override
        public void successCallback(PluginResult successResult) {
            runOnBridgeThread(() -> delegate.successCallback(successResult));
        }

        @Override
        public void resolve(JSObject data) {
            runOnBridgeThread(() -> delegate.resolve(data));
        }

        @Override
        public void resolve() {
            runOnBridgeThread(delegate::resolve);
        }

        @Override
        public void errorCallback(String msg) {
            runOnBridgeThread(() -> delegate.errorCallback(msg));
        }

        @Override
        public void reject(String msg, String code, Exception ex, JSObject data) {
            runOnBridgeThread(() -> delegate.reject(msg, code, ex, data));
        }

        @Override
        public void setKeepAlive(Boolean keepAlive) {
            delegate.setKeepAlive(keepAlive);
        }

        @Override
        public boolean isKeptAlive() {
            return delegate.isKeptAlive();
        }

        @Override
        public void save() {
            delegate.save();
        }

        @Override
        public void release(Bridge bridge) {
            runOnBridgeThread(() -> delegate.release(bridge));
        }
    }

    @NonNull
    private PluginCall wrapCall(@NonNull PluginCall call) {
        if (bridgeThreadId == -1L && "CapacitorPlugins".equals(Thread.currentThread().getName())) {
            bridgeThreadId = Thread.currentThread().getId();
        }
        if (call instanceof BridgeThreadPluginCall) return call;
        return new BridgeThreadPluginCall(call);
    }

    @Override
    public void load() {
        super.load();
        billingManager.onLoad();
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        billingManager.onResume();
    }

    @Override
    public void removeAllListeners() {
        super.removeAllListeners();
        // Detach any pending billing call on WebView reload (Bridge.reset()).
        billingManager.detachPendingCallOnReset();
    }

    @PluginMethod
    public void getTipProducts(PluginCall call) {
        billingManager.getTipProducts(wrapCall(call));
    }

    @PluginMethod
    public void purchaseTip(PluginCall call) {
        billingManager.purchaseTip(wrapCall(call));
    }

    @Override
    protected void handleOnDestroy() {
        billingManager.destroy();
        super.handleOnDestroy();
    }
}
