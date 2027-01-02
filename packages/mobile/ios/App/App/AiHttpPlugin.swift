import Foundation
import Capacitor
import Darwin
import Network
import Security
import zlib

private let kMaxAiHttpRequestBytes = 2 * 1024 * 1024 // 2 MiB
private let kMaxAiHttpResponseBytes = 2 * 1024 * 1024 // 2 MiB
private let kMaxAiHttpHeaderBytes = 64 * 1024 // 64 KiB
private let kMaxPendingCancelIds = 128
private let kMaxPinnedIpAttempts = 4

private let kAllowedAiHeaders: Set<String> = [
    "authorization",
    "x-api-key",
    "anthropic-version",
    "x-goog-api-key",
    "content-type",
    "accept",
    "x-title",
    "http-referer"
]

private func hasControlChars(_ value: String) -> Bool {
    for scalar in value.unicodeScalars {
        if scalar.value < 0x20 || scalar.value == 0x7f {
            return true
        }
    }
    return false
}

private func isIpLiteral(_ host: String) -> Bool {
    let bare = host.hasPrefix("[") && host.hasSuffix("]")
        ? String(host.dropFirst().dropLast())
        : host
    return IPv4Address(bare) != nil || IPv6Address(bare) != nil
}

private func isPrivateOrReservedIpv4(_ a: UInt8, _ b: UInt8, _ c: UInt8) -> Bool {
    if a == 0 || a == 10 || a == 127 { return true }
    if a == 100 && b >= 64 && b <= 127 { return true } // CGNAT
    if a == 169 && b == 254 { return true } // link-local / metadata
    if a == 172 && b >= 16 && b <= 31 { return true }
    if a == 192 && b == 0 && (c == 0 || c == 2) { return true }
    if a == 192 && b == 88 && c == 99 { return true } // deprecated 6to4 relay anycast
    if a == 192 && b == 168 { return true }
    if a == 198 && (b == 18 || b == 19) { return true }
    if a == 198 && b == 51 && c == 100 { return true }
    if a == 203 && b == 0 && c == 113 { return true }
    return a >= 224
}

private func isPrivateOrReservedSockAddr(_ sa: UnsafePointer<sockaddr>) -> Bool {
    let family = Int32(sa.pointee.sa_family)
    if family == AF_INET {
        let sin = sa.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { $0.pointee }
        let ip = UInt32(bigEndian: sin.sin_addr.s_addr)
        let a = UInt8((ip >> 24) & 0xff)
        let b = UInt8((ip >> 16) & 0xff)
        let c = UInt8((ip >> 8) & 0xff)
        return isPrivateOrReservedIpv4(a, b, c)
    }
    if family == AF_INET6 {
        let sin6 = sa.withMemoryRebound(to: sockaddr_in6.self, capacity: 1) { $0.pointee }
        let bytes = withUnsafeBytes(of: sin6.sin6_addr) { Array($0) }
        guard bytes.count == 16 else { return true }
        let g0 = (UInt16(bytes[0]) << 8) | UInt16(bytes[1])
        let g1 = (UInt16(bytes[2]) << 8) | UInt16(bytes[3])
        let g2 = (UInt16(bytes[4]) << 8) | UInt16(bytes[5])
        let g3 = (UInt16(bytes[6]) << 8) | UInt16(bytes[7])
        let g4 = (UInt16(bytes[8]) << 8) | UInt16(bytes[9])
        let g5 = (UInt16(bytes[10]) << 8) | UInt16(bytes[11])
        // :: and ::1
        let zero15 = bytes[0..<15].allSatisfy { $0 == 0 }
        if zero15 && (bytes[15] == 0 || bytes[15] == 1) { return true }
        // fc00::/7 ULA, fe80::/10 link-local, fec0::/10 site-local, ff00::/8 multicast
        if (g0 & 0xfe00) == 0xfc00 || (g0 & 0xffc0) == 0xfe80 || (g0 & 0xffc0) == 0xfec0 { return true }
        if (g0 & 0xff00) == 0xff00 { return true }
        // 100::/64 discard-only
        if g0 == 0x0100 && g1 == 0 && g2 == 0 && g3 == 0 { return true }
        // 2001:0000::/32 Teredo, 2001:0002::/48 benchmarking, 2001:0010::/28 ORCHID,
        // 2001:0020::/28 ORCHIDv2, 2001:db8::/32 documentation
        if g0 == 0x2001 {
            if g1 == 0x0000 || g1 == 0x0db8 { return true }
            if g1 == 0x0002 && g2 == 0x0000 { return true }
            if (g1 & 0xfff0) == 0x0010 || (g1 & 0xfff0) == 0x0020 { return true }
        }
        // 2002::/16 6to4
        if g0 == 0x2002 {
            return isPrivateOrReservedIpv4(bytes[2], bytes[3], bytes[4])
        }
        // 64:ff9b::/96 & 64:ff9b:1::/48 NAT64
        if g0 == 0x0064 && g1 == 0xff9b {
            if g2 == 0x0001 { return true }
            if g2 == 0 && g3 == 0 && g4 == 0 && g5 == 0 {
                return isPrivateOrReservedIpv4(bytes[12], bytes[13], bytes[14])
            }
        }
        // ::ffff:0:0:0/96 IPv4-translated (RFC 2765)
        if g0 == 0 && g1 == 0 && g2 == 0 && g3 == 0 && g4 == 0xffff && g5 == 0 {
            return isPrivateOrReservedIpv4(bytes[12], bytes[13], bytes[14])
        }
        // ::ffff:0:0/96 IPv4-mapped & ::0:0/96 IPv4-compatible
        if g0 == 0 && g1 == 0 && g2 == 0 && g3 == 0 && g4 == 0 && (g5 == 0 || g5 == 0xffff) {
            return isPrivateOrReservedIpv4(bytes[12], bytes[13], bytes[14])
        }
        return false
    }
    return true
}

private enum ResolvedPublicIp {
    case ipv4(IPv4Address)
    case ipv6(IPv6Address)

    var endpointHost: NWEndpoint.Host {
        switch self {
        case .ipv4(let addr): return .ipv4(addr)
        case .ipv6(let addr): return .ipv6(addr)
        }
    }
}

private enum DnsResolutionResult {
    case publicAddresses([ResolvedPublicIp])
    case blockedPrivate
    case lookupFailed(String)
}

/// Interleaves IPv6 and IPv4 addresses while preserving the OS-preferred first family
/// so dual-stack failover switches address families immediately when the first IP stalls.
private func interleaveAddresses(_ addresses: [ResolvedPublicIp]) -> [ResolvedPublicIp] {
    var v4: [ResolvedPublicIp] = []
    var v6: [ResolvedPublicIp] = []
    for addr in addresses {
        switch addr {
        case .ipv4: v4.append(addr)
        case .ipv6: v6.append(addr)
        }
    }
    guard !v4.isEmpty && !v6.isEmpty else { return addresses }
    let preferV6: Bool
    if case .ipv6? = addresses.first { preferV6 = true } else { preferV6 = false }
    let primary = preferV6 ? v6 : v4
    let secondary = preferV6 ? v4 : v6
    var out: [ResolvedPublicIp] = []
    out.reserveCapacity(addresses.count)
    let count = max(primary.count, secondary.count)
    for i in 0..<count {
        if i < primary.count { out.append(primary[i]) }
        if i < secondary.count { out.append(secondary[i]) }
    }
    return out
}

private func lookupPublicIpsOnce(_ bare: String, flags: Int32) -> (result: DnsResolutionResult, retryable: Bool) {
    var hints = addrinfo()
    hints.ai_socktype = SOCK_STREAM
    hints.ai_family = AF_UNSPEC
    hints.ai_flags = flags
    var res: UnsafeMutablePointer<addrinfo>?
    let status = getaddrinfo(bare, nil, &hints, &res)
    defer {
        if let ptr = res {
            freeaddrinfo(ptr)
        }
    }
    guard status == 0, let first = res else {
        let msg = String(cString: gai_strerror(status))
        let retryable = flags != 0 && (status == EAI_BADFLAGS || status == EAI_NONAME || status == EAI_NODATA)
        return (.lookupFailed(msg), retryable)
    }
    var cursor: UnsafeMutablePointer<addrinfo>? = first
    var addresses: [ResolvedPublicIp] = []
    var seenRaw: Set<Data> = []
    while let node = cursor {
        if let addr = node.pointee.ai_addr {
            if isPrivateOrReservedSockAddr(addr) {
                return (.blockedPrivate, false)
            }
            let family = Int32(addr.pointee.sa_family)
            if family == AF_INET {
                let sin = addr.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { $0.pointee }
                let raw = withUnsafeBytes(of: sin.sin_addr) { Data($0) }
                if !seenRaw.contains(raw), let v4 = IPv4Address(raw) {
                    seenRaw.insert(raw)
                    addresses.append(.ipv4(v4))
                }
            } else if family == AF_INET6 {
                let sin6 = addr.withMemoryRebound(to: sockaddr_in6.self, capacity: 1) { $0.pointee }
                let raw = withUnsafeBytes(of: sin6.sin6_addr) { Data($0) }
                if !seenRaw.contains(raw), let v6 = IPv6Address(raw) {
                    seenRaw.insert(raw)
                    addresses.append(.ipv6(v6))
                }
            }
        }
        cursor = node.pointee.ai_next
    }
    if addresses.isEmpty {
        return (.lookupFailed("DNS lookup returned no addresses."), flags != 0)
    }
    return (.publicAddresses(interleaveAddresses(addresses)), false)
}

private func resolvePublicIps(_ host: String) -> DnsResolutionResult {
    let bare = host.hasPrefix("[") && host.hasSuffix("]")
        ? String(host.dropFirst().dropLast())
        : host
    let primary = lookupPublicIpsOnce(bare, flags: AI_ADDRCONFIG)
    if primary.retryable {
        return lookupPublicIpsOnce(bare, flags: 0).result
    }
    return primary.result
}

private enum GzipDecodeResult {
    case ok(Data)
    case oversized
    case invalid
}

private func gunzipBounded(_ compressed: Data, maxBytes: Int) -> GzipDecodeResult {
    guard !compressed.isEmpty, compressed.count <= UInt32.max else { return .invalid }
    var stream = z_stream()
    let initStatus = inflateInit2_(
        &stream,
        MAX_WBITS + 16,
        ZLIB_VERSION,
        Int32(MemoryLayout<z_stream>.size)
    )
    guard initStatus == Z_OK else { return .invalid }
    defer { inflateEnd(&stream) }

    let chunkSize = 16 * 1024
    let maxGzipMembers = 64
    var memberCount = 1
    var out = Data()
    var scratch = [UInt8](repeating: 0, count: chunkSize)

    return compressed.withUnsafeBytes { rawBuf -> GzipDecodeResult in
        guard let base = rawBuf.bindMemory(to: Bytef.self).baseAddress else { return .invalid }
        stream.next_in = UnsafeMutablePointer(mutating: base)
        stream.avail_in = uInt(compressed.count)

        while true {
            let status: Int32 = scratch.withUnsafeMutableBufferPointer { outBuf in
                stream.next_out = outBuf.baseAddress
                stream.avail_out = uInt(chunkSize)
                return inflate(&stream, Z_NO_FLUSH)
            }
            let produced = chunkSize - Int(stream.avail_out)
            if produced > 0 {
                if produced > maxBytes - out.count {
                    return .oversized
                }
                out.append(contentsOf: scratch[0..<produced])
            }
            if status == Z_STREAM_END {
                if stream.avail_in == 0 {
                    return .ok(out)
                }
                // Support RFC 1952 multi-member gzip streams while bounding inflateReset churn.
                memberCount += 1
                guard memberCount <= maxGzipMembers, inflateReset(&stream) == Z_OK else {
                    return .invalid
                }
                continue
            }
            if status != Z_OK || (produced == 0 && stream.avail_in == 0) {
                return .invalid
            }
        }
    }
}

private enum ChunkDecodeStatus {
    case complete(Data)
    case incomplete
    case invalid(String)
}

private func isAsciiHexByte(_ byte: UInt8) -> Bool {
    return (byte >= 0x30 && byte <= 0x39) ||
           (byte >= 0x41 && byte <= 0x46) ||
           (byte >= 0x61 && byte <= 0x66)
}

/// Strictly O(N), overflow-safe incremental HTTP/1.1 chunked transfer-coding decoder.
/// Scans and copies each incoming byte at most once and bounds both raw and decoded sizes.
private final class IncrementalChunkedDecoder {
    private enum Phase {
        case sizeLine
        case payload(remaining: Int)
        case chunkCrlf
        case trailers
        case done
    }

    private let maxDecodedBytes: Int
    private let maxRawBytes: Int
    private var phase: Phase = .sizeLine
    private var pending = Data()
    private var offset = 0
    private var scanPos = 0
    private var totalRawBytes = 0
    private var decoded = Data()
    private var trailerBytes = 0

    init(maxDecodedBytes: Int, maxRawBytes: Int) {
        self.maxDecodedBytes = maxDecodedBytes
        self.maxRawBytes = maxRawBytes
    }

    private var available: Int { pending.count - offset }

    private func compactIfNeeded() {
        if offset > 0 && (offset >= 4096 && offset * 2 >= pending.count || offset == pending.count) {
            if offset == pending.count {
                pending.removeAll(keepingCapacity: false)
                scanPos = 0
            } else {
                pending.removeSubrange(0..<offset)
                scanPos = max(0, scanPos - offset)
            }
            offset = 0
        }
    }

    private func findCrlf(from start: Int) -> Int? {
        let count = pending.count
        guard start + 1 < count else { return nil }
        return pending.withUnsafeBytes { rawBuf -> Int? in
            guard let ptr = rawBuf.bindMemory(to: UInt8.self).baseAddress else { return nil }
            var i = start
            while i + 1 < count {
                if ptr[i] == 0x0d && ptr[i + 1] == 0x0a {
                    return i
                }
                i += 1
            }
            return nil
        }
    }

    func feed(_ chunk: Data) -> ChunkDecodeStatus {
        if !chunk.isEmpty {
            if chunk.count > maxRawBytes - totalRawBytes {
                return .invalid("Response body exceeded maximum allowed size.")
            }
            totalRawBytes += chunk.count
            pending.append(chunk)
        }

        while true {
            switch phase {
            case .done:
                return .complete(decoded)

            case .sizeLine:
                guard let crlf = findCrlf(from: max(offset, scanPos)) else {
                    scanPos = max(offset, pending.count - 1)
                    let maxBuffered = pending.last == 0x0d ? 1025 : 1024
                    if available > maxBuffered {
                        return .invalid("Chunk size line exceeded maximum length.")
                    }
                    compactIfNeeded()
                    return .incomplete
                }
                if crlf - offset > 1024 {
                    return .invalid("Chunk size line exceeded maximum length.")
                }
                let lineData = pending.subdata(in: offset..<crlf)
                offset = crlf + 2
                scanPos = offset
                // Trim optional `;chunk-ext` and OWS; require strict ASCII hex digits (no +/- prefix).
                var end = lineData.count
                if let semi = lineData.firstIndex(of: 0x3b) {
                    end = semi
                }
                var start = 0
                while start < end && (lineData[start] == 0x20 || lineData[start] == 0x09) { start += 1 }
                while end > start && (lineData[end - 1] == 0x20 || lineData[end - 1] == 0x09) { end -= 1 }
                let tokenLen = end - start
                guard tokenLen >= 1 && tokenLen <= 16 else {
                    return .invalid("Invalid chunk size.")
                }
                var chunkSize = 0
                for b in lineData[start..<end] {
                    guard isAsciiHexByte(b) else {
                        return .invalid("Invalid chunk size.")
                    }
                    let digit: Int
                    if b <= 0x39 { digit = Int(b - 0x30) }
                    else if b <= 0x46 { digit = Int(b - 0x41) + 10 }
                    else { digit = Int(b - 0x61) + 10 }
                    if chunkSize > (Int.max - digit) / 16 {
                        return .invalid("Response body exceeded maximum allowed size.")
                    }
                    chunkSize = chunkSize * 16 + digit
                }
                if chunkSize == 0 {
                    phase = .trailers
                } else {
                    if chunkSize > maxDecodedBytes - decoded.count {
                        return .invalid("Response body exceeded maximum allowed size.")
                    }
                    phase = .payload(remaining: chunkSize)
                }

            case .payload(let remaining):
                if available == 0 {
                    compactIfNeeded()
                    return .incomplete
                }
                let take = min(remaining, available)
                decoded.append(pending.subdata(in: offset..<(offset + take)))
                offset += take
                let left = remaining - take
                phase = left == 0 ? .chunkCrlf : .payload(remaining: left)
                compactIfNeeded()

            case .chunkCrlf:
                if available < 2 {
                    compactIfNeeded()
                    return .incomplete
                }
                let b0 = pending[offset]
                let b1 = pending[offset + 1]
                guard b0 == 0x0d && b1 == 0x0a else {
                    return .invalid("Missing chunk terminator.")
                }
                offset += 2
                scanPos = offset
                phase = .sizeLine

            case .trailers:
                guard let crlf = findCrlf(from: max(offset, scanPos)) else {
                    scanPos = max(offset, pending.count - 1)
                    if trailerBytes + available > kMaxAiHttpHeaderBytes {
                        return .invalid("Chunk trailer section exceeded maximum size.")
                    }
                    compactIfNeeded()
                    return .incomplete
                }
                let lineLen = crlf - offset
                trailerBytes += lineLen + 2
                if trailerBytes > kMaxAiHttpHeaderBytes {
                    return .invalid("Chunk trailer section exceeded maximum size.")
                }
                offset = crlf + 2
                scanPos = offset
                if lineLen == 0 {
                    phase = .done
                    pending.removeAll(keepingCapacity: false)
                    offset = 0
                    scanPos = 0
                    return .complete(decoded)
                }
                compactIfNeeded()
            }
        }
    }
}

private protocol CancellableAiRequest: AnyObject {
    func cancelByUser()
}

/// DNS-rebinding-safe HTTPS/1.1 request pinned directly to a validated literal IP via
/// `Network.framework`, with TLS SNI and full `SecPolicyCreateSSL` verification against
/// the original hostname, zero redirects, zero cookies, and strict 2 MiB caps.
private final class PinnedPublicHttpsRequest: CancellableAiRequest {
    private let requestId: String
    private let host: String
    private let port: NWEndpoint.Port
    private let requestWireData: Data
    private let call: CAPPluginCall
    private let queue: DispatchQueue
    private let onFinished: () -> Void

    private let lock = NSLock()
    private var finished = false
    private var deadlineUptime: TimeInterval = .infinity
    private var deadlineItem: DispatchWorkItem?
    private var attemptItem: DispatchWorkItem?
    private var activeConnection: NWConnection?
    private var remainingAddresses: [ResolvedPublicIp] = []

    init(
        requestId: String,
        host: String,
        port: NWEndpoint.Port,
        requestWireData: Data,
        call: CAPPluginCall,
        onFinished: @escaping () -> Void
    ) {
        self.requestId = requestId
        self.host = host
        self.port = port
        self.requestWireData = requestWireData
        self.call = call
        self.queue = DispatchQueue(label: "dev.cmwang.mibandpulse.aihttp.\(requestId)")
        self.onFinished = onFinished
    }

    func start(timeoutSec: TimeInterval) {
        let item = DispatchWorkItem { [weak self] in
            self?.finishError("AiHttp request failed: [timeout] Request timed out.")
        }
        lock.lock()
        if finished {
            lock.unlock()
            return
        }
        deadlineUptime = ProcessInfo.processInfo.systemUptime + timeoutSec
        deadlineItem = item
        lock.unlock()

        DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + timeoutSec, execute: item)

        let hostToResolve = self.host
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self = self else { return }
            let result = resolvePublicIps(hostToResolve)
            self.queue.async { [weak self] in
                guard let self = self else { return }
                switch result {
                case .blockedPrivate:
                    self.finishError("AiHttp request failed: [invalid_url] Blocked private or loopback IP address.")
                case .lookupFailed(let msg):
                    self.finishError("AiHttp request failed: [network] DNS lookup failed: \(msg)")
                case .publicAddresses(let addrs):
                    self.lock.lock()
                    if self.finished {
                        self.lock.unlock()
                        return
                    }
                    self.remainingAddresses = Array(addrs.prefix(kMaxPinnedIpAttempts))
                    self.lock.unlock()
                    self.tryNextAddress(expectedPrevious: nil, lastError: nil)
                }
            }
        }
    }

    func cancelByUser() {
        finishError("AiHttp request failed: [cancelled] Request cancelled.")
    }

    private func isActiveConnection(_ conn: NWConnection) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return !finished && activeConnection === conn
    }

    private func clearAttemptTimer() {
        lock.lock()
        let item = attemptItem
        attemptItem = nil
        lock.unlock()
        item?.cancel()
    }

    private func scheduleAttemptTimer(for conn: NWConnection, delaySec: TimeInterval) {
        let item = DispatchWorkItem { [weak self, weak conn] in
            guard let self = self, let conn = conn, self.isActiveConnection(conn) else { return }
            self.tryNextAddress(
                expectedPrevious: conn,
                lastError: "Connection attempt timed out.",
                isTimeout: true
            )
        }
        lock.lock()
        guard !finished && activeConnection === conn else {
            lock.unlock()
            return
        }
        let prev = attemptItem
        attemptItem = item
        lock.unlock()
        prev?.cancel()
        queue.asyncAfter(deadline: .now() + max(0.5, delaySec), execute: item)
    }

    private func finishBody(status: Int, body: Data, isGzip: Bool) {
        guard isGzip else {
            finishSuccess(status: status, body: body)
            return
        }
        if body.isEmpty && (status == 204 || status == 205 || status >= 400) {
            finishSuccess(status: status, body: Data())
            return
        }
        switch gunzipBounded(body, maxBytes: kMaxAiHttpResponseBytes) {
        case .ok(let decoded):
            finishSuccess(status: status, body: decoded)
        case .oversized:
            finishError("AiHttp request failed: [bad_response] Response body exceeded maximum allowed size.")
        case .invalid:
            finishError("AiHttp request failed: [bad_response] Invalid compressed AI response.")
        }
    }

    private func finishSuccess(status: Int, body: Data) {
        let shouldFinish = transitionToFinished()
        guard shouldFinish else { return }
        let payload = String(decoding: body, as: UTF8.self)
        call.resolve(["status": status, "data": payload])
        onFinished()
    }

    private func finishError(_ message: String) {
        let shouldFinish = transitionToFinished()
        guard shouldFinish else { return }
        call.reject(message)
        onFinished()
    }

    private func transitionToFinished() -> Bool {
        lock.lock()
        if finished {
            lock.unlock()
            return false
        }
        finished = true
        let item = deadlineItem
        deadlineItem = nil
        let attempt = attemptItem
        attemptItem = nil
        let conn = activeConnection
        activeConnection = nil
        remainingAddresses.removeAll()
        lock.unlock()

        item?.cancel()
        attempt?.cancel()
        conn?.cancel()
        if let conn = conn {
            queue.async { conn.stateUpdateHandler = nil }
        }
        return true
    }

    private func tryNextAddress(
        expectedPrevious: NWConnection?,
        lastError: String?,
        isTimeout: Bool = false
    ) {
        lock.lock()
        if finished {
            lock.unlock()
            return
        }
        if let prev = expectedPrevious, activeConnection !== prev {
            // Stale callback from an already-replaced connection; ignore.
            lock.unlock()
            return
        }
        let displaced = activeConnection
        activeConnection = nil
        let oldAttempt = attemptItem
        attemptItem = nil
        guard !remainingAddresses.isEmpty else {
            lock.unlock()
            oldAttempt?.cancel()
            displaced?.stateUpdateHandler = nil
            displaced?.cancel()
            if isTimeout {
                finishError("AiHttp request failed: [timeout] Request timed out.")
            } else {
                let detail = lastError ?? "Unable to connect to AI endpoint."
                finishError("AiHttp request failed: [network] \(detail)")
            }
            return
        }
        let next = remainingAddresses.removeFirst()
        let hasMore = !remainingAddresses.isEmpty
        let remainingSec = max(1.0, deadlineUptime - ProcessInfo.processInfo.systemUptime)
        lock.unlock()

        oldAttempt?.cancel()
        displaced?.stateUpdateHandler = nil
        displaced?.cancel()

        let tlsOptions = NWProtocolTLS.Options()
        let secOpts = tlsOptions.securityProtocolOptions
        sec_protocol_options_set_min_tls_protocol_version(secOpts, .TLSv12)
        let bareHost = host.hasPrefix("[") && host.hasSuffix("]")
            ? String(host.dropFirst().dropLast())
            : host
        if !isIpLiteral(bareHost) {
            sec_protocol_options_set_tls_server_name(secOpts, bareHost)
        }
        let verifyHost = bareHost
        let verifyQueue = self.queue
        sec_protocol_options_set_verify_block(
            secOpts,
            { _, secTrust, complete in
                let trust = sec_trust_copy_ref(secTrust).takeRetainedValue()
                let policy = SecPolicyCreateSSL(true, verifyHost as CFString)
                SecTrustSetPolicies(trust, policy)
                SecTrustEvaluateAsyncWithError(trust, verifyQueue) { _, ok, _ in
                    complete(ok)
                }
            },
            verifyQueue
        )

        let budget = hasMore
            ? min(4.0, max(1.0, remainingSec - 1.0))
            : min(15.0, max(2.0, remainingSec))
        let tcpOptions = NWProtocolTCP.Options()
        tcpOptions.enableKeepalive = false
        tcpOptions.connectionTimeout = max(2, Int(ceil(budget)))
        let params = NWParameters(tls: tlsOptions, tcp: tcpOptions)
        let conn = NWConnection(host: next.endpointHost, port: port, using: params)

        final class ReceiveState {
            var headerParsed = false
            var infoBlockCount = 0
            var statusCode = 0
            var isChunked = false
            var isGzip = false
            var chunkDecoder: IncrementalChunkedDecoder?
            var expectedContentLength: Int?
            var headerBuf = Data()
            var bodyBuf = Data()
        }
        let attemptDeadlineUptime = ProcessInfo.processInfo.systemUptime + budget
        var sentRequest = false
        var shortenedForWaiting = false
        let rx = ReceiveState()

        conn.stateUpdateHandler = { [weak self, weak conn] state in
            guard let self = self, let conn = conn, self.isActiveConnection(conn) else { return }
            switch state {
            case .ready:
                guard !sentRequest else { return }
                sentRequest = true
                self.clearAttemptTimer()
                conn.send(content: self.requestWireData, completion: .contentProcessed { [weak self] sendErr in
                    guard let self = self, self.isActiveConnection(conn) else { return }
                    if let sendErr = sendErr {
                        self.finishError("AiHttp request failed: [network] \(sendErr.localizedDescription)")
                        return
                    }
                    self.scheduleReceive(
                        conn: conn,
                        onChunk: { [weak self] data, isComplete, error in
                            guard let self = self, self.isActiveConnection(conn) else { return false }
                            return self.processReceiveChunk(
                                conn: conn,
                                data: data,
                                isComplete: isComplete,
                                error: error,
                                headerParsed: &rx.headerParsed,
                                infoBlockCount: &rx.infoBlockCount,
                                statusCode: &rx.statusCode,
                                isChunked: &rx.isChunked,
                                isGzip: &rx.isGzip,
                                chunkDecoder: &rx.chunkDecoder,
                                expectedContentLength: &rx.expectedContentLength,
                                headerBuf: &rx.headerBuf,
                                bodyBuf: &rx.bodyBuf
                            )
                        }
                    )
                })
            case .failed(let err):
                let timedOut: Bool
                if case .posix(let code) = err, code == .ETIMEDOUT {
                    timedOut = true
                } else {
                    timedOut = false
                }
                if !sentRequest {
                    self.tryNextAddress(
                        expectedPrevious: conn,
                        lastError: err.localizedDescription,
                        isTimeout: timedOut
                    )
                } else if timedOut {
                    self.finishError("AiHttp request failed: [timeout] Request timed out.")
                } else {
                    self.finishError("AiHttp request failed: [network] \(err.localizedDescription)")
                }
            case .waiting(let err):
                if !sentRequest {
                    if case .posix(let code) = err,
                       code == .ENETUNREACH || code == .EHOSTUNREACH || code == .ECONNREFUSED || code == .ENETDOWN || code == .EADDRNOTAVAIL || code == .ETIMEDOUT {
                        self.tryNextAddress(
                            expectedPrevious: conn,
                            lastError: err.localizedDescription,
                            isTimeout: code == .ETIMEDOUT
                        )
                    } else if hasMore && !shortenedForWaiting {
                        shortenedForWaiting = true
                        if attemptDeadlineUptime - ProcessInfo.processInfo.systemUptime > 1.5 {
                            self.scheduleAttemptTimer(for: conn, delaySec: 1.5)
                        }
                    }
                }
            default:
                break
            }
        }

        lock.lock()
        if finished {
            lock.unlock()
            conn.stateUpdateHandler = nil
            conn.cancel()
            return
        }
        activeConnection = conn
        conn.start(queue: queue)
        lock.unlock()

        scheduleAttemptTimer(for: conn, delaySec: budget)
    }

    private func scheduleReceive(
        conn: NWConnection,
        onChunk: @escaping (Data?, Bool, NWError?) -> Bool
    ) {
        conn.receive(minimumIncompleteLength: 1, maximumLength: 16384) { [weak self] data, _, isComplete, error in
            guard let self = self, self.isActiveConnection(conn) else { return }
            if onChunk(data, isComplete, error) && self.isActiveConnection(conn) {
                self.scheduleReceive(conn: conn, onChunk: onChunk)
            }
        }
    }

    private func processReceiveChunk(
        conn: NWConnection,
        data: Data?,
        isComplete: Bool,
        error: NWError?,
        headerParsed: inout Bool,
        infoBlockCount: inout Int,
        statusCode: inout Int,
        isChunked: inout Bool,
        isGzip: inout Bool,
        chunkDecoder: inout IncrementalChunkedDecoder?,
        expectedContentLength: inout Int?,
        headerBuf: inout Data,
        bodyBuf: inout Data
    ) -> Bool {
        if let error = error {
            finishError("AiHttp request failed: [network] \(error.localizedDescription)")
            return false
        }
        let separator = Data([0x0d, 0x0a, 0x0d, 0x0a])
        var incomingBody = Data()
        if let data = data, !data.isEmpty {
            if !headerParsed {
                headerBuf.append(data)
                while !headerParsed, let range = headerBuf.range(of: separator) {
                    let headerData = headerBuf.subdata(in: 0..<range.lowerBound)
                    if headerData.count > kMaxAiHttpHeaderBytes {
                        finishError("AiHttp request failed: [bad_response] Response headers exceeded maximum size.")
                        return false
                    }
                    let rest = headerBuf.subdata(in: range.upperBound..<headerBuf.endIndex)
                    guard let headerStr = String(data: headerData, encoding: .utf8) ?? String(data: headerData, encoding: .isoLatin1) else {
                        finishError("AiHttp request failed: [bad_response] Invalid HTTP response headers.")
                        return false
                    }
                    let lines = headerStr.components(separatedBy: "\r\n")
                    guard let statusLine = lines.first else {
                        finishError("AiHttp request failed: [bad_response] Missing HTTP status line.")
                        return false
                    }
                    let parts = statusLine.split(separator: " ", maxSplits: 2)
                    guard parts.count >= 2, parts[0].hasPrefix("HTTP/"), let code = Int(parts[1]), (100...599).contains(code) else {
                        finishError("AiHttp request failed: [bad_response] Malformed HTTP status line.")
                        return false
                    }
                    if code == 101 {
                        finishError("AiHttp request failed: [bad_response] Protocol upgrade is unsupported.")
                        return false
                    }
                    if (100...199).contains(code) {
                        infoBlockCount += 1
                        if infoBlockCount > 5 {
                            finishError("AiHttp request failed: [bad_response] Too many informational HTTP responses.")
                            return false
                        }
                        headerBuf = rest
                        continue
                    }
                    headerBuf.removeAll(keepingCapacity: false)
                    if (300...399).contains(code) {
                        finishError("AiHttp request failed: [bad_response] Redirects are disabled for AI endpoints.")
                        return false
                    }
                    statusCode = code
                    var sawContentLength: Int?
                    var transferCodings: [String] = []
                    var contentEncodings: [String] = []
                    for line in lines.dropFirst() {
                        guard let colon = line.firstIndex(of: ":") else { continue }
                        let name = line[..<colon].trimmingCharacters(in: .whitespaces).lowercased()
                        let val = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
                        if name == "transfer-encoding" {
                            for tok in val.split(separator: ",") {
                                let cleaned = tok.trimmingCharacters(in: .whitespaces).lowercased()
                                if !cleaned.isEmpty { transferCodings.append(cleaned) }
                            }
                        } else if name == "content-length" {
                            guard let parsedLen = Int(val), parsedLen >= 0 else {
                                finishError("AiHttp request failed: [bad_response] Invalid Content-Length header.")
                                return false
                            }
                            if let prev = sawContentLength, prev != parsedLen {
                                finishError("AiHttp request failed: [bad_response] Conflicting Content-Length headers.")
                                return false
                            }
                            sawContentLength = parsedLen
                        } else if name == "content-encoding" {
                            for tok in val.split(separator: ",") {
                                let cleaned = tok.trimmingCharacters(in: .whitespaces).lowercased()
                                if !cleaned.isEmpty && cleaned != "identity" {
                                    contentEncodings.append(cleaned)
                                }
                            }
                        }
                    }
                    if !contentEncodings.isEmpty {
                        guard contentEncodings == ["gzip"] || contentEncodings == ["x-gzip"] else {
                            finishError("AiHttp request failed: [bad_response] Unsupported compressed AI response.")
                            return false
                        }
                        isGzip = true
                    }
                    if code == 204 {
                        expectedContentLength = 0
                    } else if !transferCodings.isEmpty {
                        guard transferCodings == ["chunked"] else {
                            finishError("AiHttp request failed: [bad_response] Unsupported Transfer-Encoding header.")
                            return false
                        }
                        isChunked = true
                        chunkDecoder = IncrementalChunkedDecoder(
                            maxDecodedBytes: kMaxAiHttpResponseBytes,
                            maxRawBytes: kMaxAiHttpResponseBytes + 512 * 1024
                        )
                    } else if let len = sawContentLength {
                        if len > kMaxAiHttpResponseBytes {
                            finishError("AiHttp request failed: [bad_response] Response body exceeded maximum allowed size.")
                            return false
                        }
                        expectedContentLength = len
                    }
                    headerParsed = true
                    incomingBody = rest
                }
                if !headerParsed && headerBuf.count > kMaxAiHttpHeaderBytes {
                    finishError("AiHttp request failed: [bad_response] Response headers exceeded maximum size.")
                    return false
                }
            } else {
                incomingBody = data
            }
        }

        if headerParsed {
            if isChunked, let decoder = chunkDecoder {
                switch decoder.feed(incomingBody) {
                case .complete(let decoded):
                    finishBody(status: statusCode, body: decoded, isGzip: isGzip)
                    return false
                case .invalid(let reason):
                    finishError("AiHttp request failed: [bad_response] \(reason)")
                    return false
                case .incomplete:
                    if isComplete {
                        finishError("AiHttp request failed: [bad_response] Truncated chunked HTTP response.")
                        return false
                    }
                }
            } else {
                if !incomingBody.isEmpty {
                    if incomingBody.count > kMaxAiHttpResponseBytes - bodyBuf.count {
                        finishError("AiHttp request failed: [bad_response] Response body exceeded maximum allowed size.")
                        return false
                    }
                    bodyBuf.append(incomingBody)
                }
                if let expected = expectedContentLength {
                    if bodyBuf.count >= expected {
                        finishBody(status: statusCode, body: Data(bodyBuf.prefix(expected)), isGzip: isGzip)
                        return false
                    }
                    if isComplete {
                        finishError("AiHttp request failed: [network] Connection closed before full response body arrived.")
                        return false
                    }
                } else if isComplete {
                    finishBody(status: statusCode, body: bodyBuf, isGzip: isGzip)
                    return false
                }
            }
        } else if isComplete {
            finishError("AiHttp request failed: [network] Connection closed before HTTP headers arrived.")
            return false
        }
        return true
    }
}

private final class AiLocalTaskState: CancellableAiRequest {
    let requestId: String
    let call: CAPPluginCall
    weak var task: URLSessionDataTask?
    var httpResponse: HTTPURLResponse?
    var data = Data()
    var blockedRedirect = false
    var oversized = false
    var timedOut = false
    private let cancelLock = NSLock()
    private var _cancelledByUser = false
    var deadlineItem: DispatchWorkItem?

    init(requestId: String, call: CAPPluginCall, task: URLSessionDataTask) {
        self.requestId = requestId
        self.call = call
        self.task = task
    }

    func isCancelledByUser() -> Bool {
        cancelLock.lock()
        defer { cancelLock.unlock() }
        return _cancelledByUser
    }

    func cancelByUser() {
        cancelLock.lock()
        _cancelledByUser = true
        let target = task
        cancelLock.unlock()
        target?.cancel()
    }
}

private final class AiRequestCoordinator: NSObject, URLSessionDataDelegate, URLSessionTaskDelegate {
    private let lock = NSLock()
    private var localStatesByTaskId: [Int: AiLocalTaskState] = [:]
    private var activeByRequestId: [String: CancellableAiRequest] = [:]
    private var pendingCancelledSet: Set<String> = []
    private var pendingCancelledOrder: [String] = []

    func consumePendingCancel(requestId: String) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if pendingCancelledSet.remove(requestId) != nil {
            if let idx = pendingCancelledOrder.firstIndex(of: requestId) {
                pendingCancelledOrder.remove(at: idx)
            }
            return true
        }
        return false
    }

    func markCancelled(requestId: String) {
        lock.lock()
        if let active = activeByRequestId.removeValue(forKey: requestId) {
            lock.unlock()
            active.cancelByUser()
            return
        }
        if !pendingCancelledSet.contains(requestId) {
            if pendingCancelledOrder.count >= kMaxPendingCancelIds {
                let oldest = pendingCancelledOrder.removeFirst()
                pendingCancelledSet.remove(oldest)
            }
            pendingCancelledSet.insert(requestId)
            pendingCancelledOrder.append(requestId)
        }
        lock.unlock()
    }

    func cancelAll() {
        lock.lock()
        let items = Array(activeByRequestId.values)
        activeByRequestId.removeAll()
        pendingCancelledSet.removeAll()
        pendingCancelledOrder.removeAll()
        lock.unlock()
        for item in items {
            item.cancelByUser()
        }
    }

    func registerPublic(_ req: PinnedPublicHttpsRequest, requestId: String) -> Bool {
        lock.lock()
        if pendingCancelledSet.remove(requestId) != nil {
            if let idx = pendingCancelledOrder.firstIndex(of: requestId) {
                pendingCancelledOrder.remove(at: idx)
            }
            lock.unlock()
            return false
        }
        let previous = activeByRequestId.updateValue(req, forKey: requestId)
        lock.unlock()
        previous?.cancelByUser()
        return true
    }

    func unregister(requestId: String, instance: CancellableAiRequest) {
        lock.lock()
        if let current = activeByRequestId[requestId], current === instance {
            activeByRequestId.removeValue(forKey: requestId)
        }
        lock.unlock()
    }

    func registerLocal(task: URLSessionDataTask, requestId: String, call: CAPPluginCall, totalTimeoutSec: TimeInterval) -> Bool {
        let taskId = task.taskIdentifier
        lock.lock()
        if pendingCancelledSet.remove(requestId) != nil {
            if let idx = pendingCancelledOrder.firstIndex(of: requestId) {
                pendingCancelledOrder.remove(at: idx)
            }
            lock.unlock()
            return false
        }
        let state = AiLocalTaskState(requestId: requestId, call: call, task: task)
        let deadlineItem = DispatchWorkItem { [weak self, weak task] in
            guard let self = self else { return }
            self.lock.lock()
            self.localStatesByTaskId[taskId]?.timedOut = true
            self.lock.unlock()
            task?.cancel()
        }
        state.deadlineItem = deadlineItem
        localStatesByTaskId[taskId] = state
        let previous = activeByRequestId.updateValue(state, forKey: requestId)
        lock.unlock()

        previous?.cancelByUser()
        DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + totalTimeoutSec, execute: deadlineItem)
        return true
    }

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        lock.lock()
        localStatesByTaskId[task.taskIdentifier]?.blockedRedirect = true
        lock.unlock()
        completionHandler(nil)
        task.cancel()
    }

    func urlSession(
        _ session: URLSession,
        dataTask: URLSessionDataTask,
        didReceive response: URLResponse,
        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
    ) {
        guard let httpResponse = response as? HTTPURLResponse else {
            completionHandler(.cancel)
            return
        }
        if (300...399).contains(httpResponse.statusCode) {
            lock.lock()
            localStatesByTaskId[dataTask.taskIdentifier]?.blockedRedirect = true
            lock.unlock()
            completionHandler(.cancel)
            return
        }
        if httpResponse.expectedContentLength > Int64(kMaxAiHttpResponseBytes) {
            lock.lock()
            localStatesByTaskId[dataTask.taskIdentifier]?.oversized = true
            lock.unlock()
            completionHandler(.cancel)
            return
        }
        lock.lock()
        localStatesByTaskId[dataTask.taskIdentifier]?.httpResponse = httpResponse
        lock.unlock()
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        var shouldCancel = false
        lock.lock()
        if let state = localStatesByTaskId[dataTask.taskIdentifier] {
            if state.data.count + data.count > kMaxAiHttpResponseBytes {
                state.oversized = true
                state.data.removeAll(keepingCapacity: false)
                shouldCancel = true
            } else {
                state.data.append(data)
            }
        }
        lock.unlock()
        if shouldCancel {
            dataTask.cancel()
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        lock.lock()
        let state = localStatesByTaskId.removeValue(forKey: task.taskIdentifier)
        if let st = state, let current = activeByRequestId[st.requestId], current === st {
            activeByRequestId.removeValue(forKey: st.requestId)
        }
        lock.unlock()

        guard let state = state else { return }
        state.deadlineItem?.cancel()
        state.deadlineItem = nil

        if state.isCancelledByUser() {
            state.call.reject("AiHttp request failed: [cancelled] Request cancelled.")
            return
        }
        if state.blockedRedirect {
            state.call.reject("AiHttp request failed: [bad_response] Redirects are disabled for AI endpoints.")
            return
        }
        if state.oversized {
            state.call.reject("AiHttp request failed: [bad_response] Response body exceeded maximum allowed size.")
            return
        }
        if state.timedOut {
            state.call.reject("AiHttp request failed: [timeout] Request timed out.")
            return
        }
        if let error = error {
            let nsErr = error as NSError
            let prefix = (nsErr.domain == NSURLErrorDomain && nsErr.code == NSURLErrorTimedOut)
                ? "[timeout] "
                : "[network] "
            state.call.reject("AiHttp request failed: \(prefix)\(error.localizedDescription)")
            return
        }
        guard let httpResponse = state.httpResponse ?? (task.response as? HTTPURLResponse) else {
            state.call.reject("AiHttp request failed: [bad_response] Received non-HTTP response.")
            return
        }
        let payload = String(decoding: state.data, as: UTF8.self)
        state.call.resolve([
            "status": httpResponse.statusCode,
            "data": payload
        ])
    }
}

/// CORS-free, SSRF-hardened, cancellable HTTPS transport for user-configured BYOK AI endpoints on iOS.
/// Public requests (`allowLocalNetwork == false`) connect strictly to validated literal IPs via
/// `NWConnection` (preventing DNS-rebinding TOCTOU and connection-pool sharing); opted-in local
/// HTTPS requests (`allowLocalNetwork == true`) use an isolated ephemeral `URLSession`.
@objc(AiHttpPlugin)
public class AiHttpPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "AiHttpPlugin"
    public let jsName = "AiHttp"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "request", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise)
    ]

    private let sessionLock = NSLock()
    private let coordinator = AiRequestCoordinator()
    private var _localSession: URLSession?

    private func getLocalSession() -> URLSession {
        sessionLock.lock()
        defer { sessionLock.unlock() }
        if let existing = _localSession { return existing }
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieAcceptPolicy = .never
        config.httpCookieStorage = nil
        config.urlCache = nil
        config.httpMaximumConnectionsPerHost = 4
        config.timeoutIntervalForResource = 305
        let created = URLSession(configuration: config, delegate: coordinator, delegateQueue: nil)
        _localSession = created
        return created
    }

    deinit {
        coordinator.cancelAll()
        _localSession?.invalidateAndCancel()
    }

    @objc public func cancel(_ call: CAPPluginCall) {
        if let requestId = call.getString("requestId"), !requestId.isEmpty, requestId.count <= 64 {
            coordinator.markCancelled(requestId: requestId)
        }
        call.resolve(["cancelled": true])
    }

    @objc public func request(_ call: CAPPluginCall) {
        let providedId = call.getString("requestId") ?? ""
        let requestId = (!providedId.isEmpty && providedId.count <= 64) ? providedId : UUID().uuidString

        if coordinator.consumePendingCancel(requestId: requestId) {
            call.reject("AiHttp request failed: [cancelled] Request cancelled.")
            return
        }

        guard let urlString = call.getString("url"), let url = URL(string: urlString) else {
            call.reject("[invalid_url] Missing or invalid url parameter.")
            return
        }
        guard let scheme = url.scheme?.lowercased(), scheme == "https",
              let host = url.host, !host.isEmpty else {
            call.reject("[invalid_url] AiHttp only allows HTTPS endpoints.")
            return
        }
        if url.user != nil || url.password != nil || url.fragment != nil {
            call.reject("[invalid_url] URL must not contain credentials or fragments.")
            return
        }

        let method = (call.getString("method") ?? "POST").uppercased()
        guard method == "GET" || method == "POST" else {
            call.reject("AiHttp only supports GET and POST requests.")
            return
        }
        let body = call.getString("body") ?? ""
        if method == "GET" && !body.isEmpty {
            call.reject("AiHttp GET requests cannot include a body.")
            return
        }
        let bodyData = body.data(using: .utf8) ?? Data()
        if bodyData.count > kMaxAiHttpRequestBytes {
            call.reject("Request body exceeded maximum allowed size.")
            return
        }

        let reqHeaders = call.getObject("headers") ?? [:]
        let rawTimeout = call.getDouble("timeoutMs") ?? 120_000.0
        let timeoutSec = max(1.0, min(rawTimeout / 1000.0, 300.0))
        let allowLocalNetwork = call.getBool("allowLocalNetwork") ?? false

        var sanitizedHeaders: [String: String] = [:]
        var hasContentType = false
        for (rawKey, rawVal) in reqHeaders {
            guard let value = rawVal as? String else { continue }
            guard rawKey.utf8.allSatisfy({ $0 < 0x80 }) else { continue }
            let lower = rawKey.lowercased()
            guard kAllowedAiHeaders.contains(lower) else { continue }
            if hasControlChars(rawKey) || hasControlChars(value) {
                call.reject("AiHttp header contains invalid control characters.")
                return
            }
            if lower == "content-type" {
                let essence = value.split(separator: ";", maxSplits: 1, omittingEmptySubsequences: false)[0]
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                    .lowercased()
                if essence != "application/json" {
                    call.reject("AiHttp only allows application/json Content-Type.")
                    return
                }
                hasContentType = true
            }
            // Deduplicate case-insensitively using canonical lowercase ASCII names
            // (duplicate case-variant precedence is unspecified).
            sanitizedHeaders[lower] = value
        }

        if allowLocalNetwork {
            var urlRequest = URLRequest(url: url)
            urlRequest.httpMethod = method
            urlRequest.timeoutInterval = timeoutSec
            urlRequest.httpShouldHandleCookies = false
            urlRequest.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
            for (name, val) in sanitizedHeaders {
                urlRequest.setValue(val, forHTTPHeaderField: name)
            }
            if method == "POST" {
                urlRequest.httpBody = bodyData
                if !hasContentType {
                    urlRequest.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
                }
            }
            let session = getLocalSession()
            let task = session.dataTask(with: urlRequest)
            let registered = coordinator.registerLocal(
                task: task,
                requestId: requestId,
                call: call,
                totalTimeoutSec: timeoutSec + 1.0
            )
            if !registered {
                call.reject("AiHttp request failed: [cancelled] Request cancelled.")
                return
            }
            task.resume()
            return
        }

        // Build HTTP/1.1 wire payload for pinned-IP public request.
        guard let comps = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            call.reject("[invalid_url] Invalid URL.")
            return
        }
        let portNum = url.port ?? 443
        guard portNum >= 1 && portNum <= 65535, let nwPort = NWEndpoint.Port(rawValue: UInt16(portNum)) else {
            call.reject("[invalid_url] Invalid port.")
            return
        }
        let rawPath = comps.percentEncodedPath.isEmpty ? "/" : comps.percentEncodedPath
        let target = comps.percentEncodedQuery.map { "\(rawPath)?\($0)" } ?? rawPath
        if hasControlChars(target) || target.contains(" ") {
            call.reject("[invalid_url] Invalid request target.")
            return
        }
        let bareHost = host.hasPrefix("[") && host.hasSuffix("]")
            ? String(host.dropFirst().dropLast())
            : host
        if bareHost.isEmpty || hasControlChars(bareHost) || bareHost.contains(" ") {
            call.reject("[invalid_url] Invalid host.")
            return
        }
        let hostForHeader = bareHost.contains(":") ? "[\(bareHost)]" : bareHost
        let hostHeader = portNum == 443 ? hostForHeader : "\(hostForHeader):\(portNum)"

        var headerLines = "\(method) \(target) HTTP/1.1\r\n"
        headerLines += "Host: \(hostHeader)\r\n"
        headerLines += "Connection: close\r\n"
        headerLines += "Accept-Encoding: gzip\r\n"
        for (name, val) in sanitizedHeaders {
            headerLines += "\(name): \(val)\r\n"
        }
        if method == "POST" {
            if !hasContentType {
                headerLines += "Content-Type: application/json; charset=utf-8\r\n"
            }
            headerLines += "Content-Length: \(bodyData.count)\r\n"
        }
        headerLines += "\r\n"
        var wire = Data(headerLines.utf8)
        if method == "POST" {
            wire.append(bodyData)
        }

        weak var pinnedRef: PinnedPublicHttpsRequest?
        let pinned = PinnedPublicHttpsRequest(
            requestId: requestId,
            host: bareHost,
            port: nwPort,
            requestWireData: wire,
            call: call,
            onFinished: { [weak self] in
                guard let self = self, let ref = pinnedRef else { return }
                self.coordinator.unregister(requestId: requestId, instance: ref)
            }
        )
        pinnedRef = pinned
        if !coordinator.registerPublic(pinned, requestId: requestId) {
            pinnedRef = nil
            call.reject("AiHttp request failed: [cancelled] Request cancelled.")
            return
        }
        pinned.start(timeoutSec: timeoutSec)
    }
}
