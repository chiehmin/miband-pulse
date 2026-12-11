import Foundation
import Capacitor

private let kMaxMiHttpResponseBytes = 16 * 1024 * 1024 // 16 MiB

private func isAllowedXiaomiUrl(_ url: URL) -> Bool {
    guard let scheme = url.scheme?.lowercased(), scheme == "https" else {
        return false
    }
    guard let host = url.host?.lowercased(), !host.isEmpty else {
        return false
    }
    return host == "xiaomi.com"
        || host.hasSuffix(".xiaomi.com")
        || host == "mi.com"
        || host.hasSuffix(".mi.com")
}

/// Delegate that either blocks redirects (letting JS inspect 3xx Location & Set-Cookie)
/// or validates allowed HTTPS Xiaomi hosts while stripping Cookie/Authorization across hosts.
private final class MiRedirectControlDelegate: NSObject, URLSessionTaskDelegate {
    private let disableRedirects: Bool

    init(disableRedirects: Bool) {
        self.disableRedirects = disableRedirects
    }

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        if disableRedirects {
            completionHandler(nil)
            return
        }
        guard let nextUrl = request.url, isAllowedXiaomiUrl(nextUrl) else {
            completionHandler(nil)
            return
        }
        var sanitized = request
        let origHost = task.originalRequest?.url?.host?.lowercased()
        let nextHost = nextUrl.host?.lowercased()
        if origHost != nextHost {
            sanitized.setValue(nil, forHTTPHeaderField: "Cookie")
            sanitized.setValue(nil, forHTTPHeaderField: "Authorization")
        }
        completionHandler(sanitized)
    }
}

/// Lightweight native HTTP transport for Xiaomi Passport and Mi Fitness Cloud.
///
/// Reuses shared ephemeral `URLSession` pools (preserving HTTP/2 multiplexing & TLS
/// session reuse while keeping automatic cookies/caching disabled), enforces HTTPS +
/// Xiaomi host allowlists, strips cookies across hosts on redirect, and decodes UTF-8
/// lossily so non-UTF8 error pages never erase diagnostics or auth-expiry detection.
@objc(MiHttpPlugin)
public class MiHttpPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "MiHttpPlugin"
    public let jsName = "MiHttp"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "request", returnType: CAPPluginReturnPromise)
    ]

    private lazy var blockingDelegate = MiRedirectControlDelegate(disableRedirects: true)
    private lazy var followingDelegate = MiRedirectControlDelegate(disableRedirects: false)

    private static func makeEphemeralConfig() -> URLSessionConfiguration {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieAcceptPolicy = .never
        config.httpCookieStorage = nil
        config.urlCache = nil
        config.httpMaximumConnectionsPerHost = 6
        return config
    }

    private lazy var blockingSession: URLSession = URLSession(
        configuration: MiHttpPlugin.makeEphemeralConfig(),
        delegate: blockingDelegate,
        delegateQueue: nil
    )

    private lazy var followingSession: URLSession = URLSession(
        configuration: MiHttpPlugin.makeEphemeralConfig(),
        delegate: followingDelegate,
        delegateQueue: nil
    )

    deinit {
        blockingSession.finishTasksAndInvalidate()
        followingSession.finishTasksAndInvalidate()
    }

    @objc public func request(_ call: CAPPluginCall) {
        guard let urlString = call.getString("url"), let url = URL(string: urlString) else {
            call.reject("Missing or invalid url parameter.")
            return
        }
        guard isAllowedXiaomiUrl(url) else {
            call.reject("Blocked URL: MiHttp only allows HTTPS requests to Xiaomi/Mi domains.")
            return
        }

        let method = (call.getString("method") ?? "GET").uppercased()
        let reqHeaders = call.getObject("headers") ?? [:]
        let body = call.getString("body")
        let disableRedirects = call.getBool("disableRedirects") ?? false
        let responseType = (call.getString("responseType") ?? "text").lowercased()
        let timeoutMs = call.getDouble("timeoutMs") ?? 30000.0
        let timeoutSec = max(1.0, timeoutMs / 1000.0)

        var urlRequest = URLRequest(url: url)
        urlRequest.httpMethod = method
        urlRequest.timeoutInterval = timeoutSec
        urlRequest.httpShouldHandleCookies = false
        urlRequest.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData

        for (key, value) in reqHeaders {
            if let str = value as? String {
                urlRequest.setValue(str, forHTTPHeaderField: key)
            } else {
                urlRequest.setValue(String(describing: value), forHTTPHeaderField: key)
            }
        }

        if let body = body, ["POST", "PUT", "PATCH", "DELETE"].contains(method) {
            urlRequest.httpBody = body.data(using: .utf8)
        }

        let session = disableRedirects ? blockingSession : followingSession
        let task = session.dataTask(with: urlRequest) { data, response, error in
            if let error = error {
                call.reject("MiHttp request failed: \(error.localizedDescription)", nil, error)
                return
            }

            guard let httpResponse = response as? HTTPURLResponse else {
                call.reject("MiHttp received non-HTTP response.")
                return
            }

            let rawBytes = data ?? Data()
            if rawBytes.count > kMaxMiHttpResponseBytes {
                call.reject("MiHttp response exceeded maximum size limit.")
                return
            }

            var headersOut: [String: String] = [:]
            var setCookies: [String] = []

            for (rawKey, rawVal) in httpResponse.allHeaderFields {
                let key = String(describing: rawKey).lowercased()
                let value = String(describing: rawVal)
                headersOut[key] = value
                if key == "set-cookie" && !value.isEmpty {
                    setCookies.append(value)
                }
            }

            let payload: String
            if responseType == "bytes" {
                payload = rawBytes.base64EncodedString()
            } else {
                // Lossy UTF-8 decoding (matching Android/Web fetch) so non-UTF8 bytes never wipe the body.
                payload = String(decoding: rawBytes, as: UTF8.self)
            }

            call.resolve([
                "status": httpResponse.statusCode,
                "headers": headersOut,
                "setCookies": setCookies,
                "data": payload
            ])
        }

        task.resume()
    }
}
