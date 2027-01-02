package dev.cmwang.mibandpulse;

import android.app.Activity;
import android.content.Context;
import androidx.annotation.NonNull;
import com.getcapacitor.Bridge;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.tasks.Task;
import com.google.android.play.core.review.ReviewInfo;
import com.google.android.play.core.review.ReviewManager;
import com.google.android.play.core.review.ReviewManagerFactory;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Lightweight native plugin exposing Google Play's official In-App Review flow.
 * - Lazily instantiates {@link ReviewManager} strictly inside {@link #requestReview}
 *   so sideload APKs and app startup never touch Google Play Services.
 * - Adds zero Android manifest permissions.
 * - Note: Play enforces an opaque quota and does not reveal whether the user saw or
 *   submitted the dialog; manual Settings buttons open the Play Store listing URL directly.
 */
@CapacitorPlugin(name = "MiReview")
public class MiReviewPlugin extends Plugin {

    private final AtomicBoolean inFlight = new AtomicBoolean(false);
    private volatile boolean destroyed = false;

    private void resolveOnce(@NonNull PluginCall call, boolean requested, @NonNull AtomicBoolean settled) {
        if (!settled.compareAndSet(false, true)) return;
        inFlight.set(false);
        JSObject out = new JSObject();
        out.put("requested", requested);
        Bridge currentBridge = bridge;
        if (currentBridge != null) {
            currentBridge.execute(() -> call.resolve(out));
        } else {
            call.resolve(out);
        }
    }

    @PluginMethod
    public void requestReview(PluginCall call) {
        if (destroyed || !inFlight.compareAndSet(false, true)) {
            JSObject out = new JSObject();
            out.put("requested", false);
            call.resolve(out);
            return;
        }
        AtomicBoolean settled = new AtomicBoolean(false);
        Context ctx = getContext();
        Activity activity = getActivity();
        if (ctx == null || activity == null || activity.isFinishing() || activity.isDestroyed()) {
            resolveOnce(call, false, settled);
            return;
        }
        try {
            ReviewManager manager = ReviewManagerFactory.create(ctx.getApplicationContext());
            Task<ReviewInfo> request = manager.requestReviewFlow();
            request.addOnCompleteListener(task -> {
                if (destroyed || !task.isSuccessful() || task.getResult() == null) {
                    resolveOnce(call, false, settled);
                    return;
                }
                ReviewInfo reviewInfo = task.getResult();
                Activity currentActivity = getActivity();
                if (
                    currentActivity == null ||
                    currentActivity.isFinishing() ||
                    currentActivity.isDestroyed()
                ) {
                    resolveOnce(call, false, settled);
                    return;
                }
                currentActivity.runOnUiThread(() -> {
                    if (
                        destroyed ||
                        currentActivity.isFinishing() ||
                        currentActivity.isDestroyed()
                    ) {
                        resolveOnce(call, false, settled);
                        return;
                    }
                    try {
                        Task<Void> flow = manager.launchReviewFlow(currentActivity, reviewInfo);
                        flow.addOnCompleteListener(flowTask ->
                            resolveOnce(call, flowTask.isSuccessful(), settled)
                        );
                    } catch (RuntimeException ex) {
                        resolveOnce(call, false, settled);
                    }
                });
            });
        } catch (RuntimeException ex) {
            resolveOnce(call, false, settled);
        }
    }

    @Override
    protected void handleOnDestroy() {
        destroyed = true;
        inFlight.set(false);
        super.handleOnDestroy();
    }
}
