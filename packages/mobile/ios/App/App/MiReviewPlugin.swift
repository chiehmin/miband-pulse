import Foundation
import StoreKit
import UIKit
import Capacitor

/// Lightweight native plugin exposing Apple's official in-app rating prompt.
/// - Uses `AppStore.requestReview(in:)` on iOS 16+ and falls back to
///   `SKStoreReviewController.requestReview(in:)` on iOS 15.
/// - Requires no `.entitlements` file (compatible with unsigned CI archives).
/// - Note: Apple throttles display to 3 times per 365 days and suppresses prompts
///   in TestFlight / App Store review builds; manual Settings buttons link directly
///   to the App Store `action=write-review` URL instead of calling this plugin.
@objc(MiReviewPlugin)
public class MiReviewPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "MiReviewPlugin"
    public let jsName = "MiReview"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "requestReview", returnType: CAPPluginReturnPromise)
    ]

    @objc public func requestReview(_ call: CAPPluginCall) {
        Task { @MainActor [weak self] in
            guard let scene = self?.bridge?.viewController?.view.window?.windowScene,
                  scene.activationState == .foregroundActive else {
                call.resolve(["requested": false])
                return
            }
            if #available(iOS 16.0, *) {
                AppStore.requestReview(in: scene)
            } else {
                SKStoreReviewController.requestReview(in: scene)
            }
            call.resolve(["requested": true])
        }
    }
}
