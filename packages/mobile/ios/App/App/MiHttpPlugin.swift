import Foundation
import Capacitor

/// Delegate that disables automatic HTTP redirect following when requested,
/// letting the TypeScript `SimpleCookieJar` inspect each 3xx hop's `Location`
/// and `Set-Cookie` headers during Xiaomi STS authentication.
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
        } else {
            completionHandler(request)
        }
    }
}

/// Lightweight native HTTP transport for Xiaomi Passport and Mi Fitness Cloud.
///
/// Uses an ephemeral `URLSessionConfiguration` with automatic cookies disabled
/// so `HTTPCookieStorage.shared` never bleeds `account.xiaomi.com` cookies into
/// isolated STS exchanges, and returns raw response bytes/UTF-8 strings verbatim
/// without `JSONSerialization` mangling `&&&START&&&` prefixes or 64-bit nonces.
@objc(MiHttpPlugin)
public class MiHttpPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "MiHttpPlugin"
    public let jsName = "MiHttp"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "request", returnType: CAPPluginReturnPromise)
    ]

    @objc public func request(_ call: CAPPluginCall) {
        guard let urlString = call.getString("url"), let url = URL(string: urlString) else {
            call.reject("Missing or invalid url parameter.")
            return
        }

        let method = (call.getString("method") ?? "GET").uppercased()
        let reqHeaders = call.getObject("headers") ?? [:]
        let body = call.getString("body")
        let disableRedirects = call.getBool("disableRedirects") ?? false
        let responseType = (call.getString("responseType") ?? "text").lowercased()
        let timeoutMs = call.getDouble("timeoutMs") ?? 30000.0

        var urlRequest = URLRequest(url: url)
        urlRequest.httpMethod = method
        urlRequest.timeoutInterval = max(1.0, timeoutMs / 1000.0)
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

        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieAcceptPolicy = .never
        config.httpCookieStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = max(1.0, timeoutMs / 1000.0)
        config.timeoutIntervalForResource = max(1.0, timeoutMs / 1000.0)

        let delegate = MiRedirectControlDelegate(disableRedirects: disableRedirects)
        let session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)

        let task = session.dataTask(with: urlRequest) { data, response, error in
            defer {
                session.finishTasksAndInvalidate()
            }

            if let error = error {
                call.reject("MiHttp request failed: \(error.localizedDescription)", nil, error)
                return
            }

            guard let httpResponse = response as? HTTPURLResponse else {
                call.reject("MiHttp received non-HTTP response.")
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

            let rawBytes = data ?? Data()
            let payload: String
            if responseType == "bytes" {
                payload = rawBytes.base64EncodedString()
            } else {
                payload = String(data: rawBytes, encoding: .utf8) ?? ""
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
