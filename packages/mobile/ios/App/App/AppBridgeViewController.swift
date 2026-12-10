import UIKit
import Capacitor

/// Custom Capacitor bridge controller that registers the local `MiHttpPlugin`
/// for direct, CORS-free, cookie-isolated communication with Xiaomi Passport
/// and Mi Fitness Cloud.
class AppBridgeViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(MiHttpPlugin())
    }
}
