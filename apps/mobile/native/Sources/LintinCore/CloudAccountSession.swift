import Foundation

public enum CloudAccountError: Error, Equatable {
    case invalidRequest, signedOut, staleSession, invalidResponse, http(Int), httpDetail(Int, String)
}

public struct CloudUser: Codable, Equatable, Sendable {
    public let id: Int
    public let email: String
    public let role: String
    public let status: String
    public let display_name: String?

    public init(id: Int, email: String, role: String, status: String, display_name: String? = nil) {
        self.id = id
        self.email = email
        self.role = role
        self.status = status
        self.display_name = display_name
    }
}

public protocol CloudHTTPTransport: Sendable {
    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse)
    func upload(_ request: URLRequest, fromFile fileURL: URL) async throws -> (Data, HTTPURLResponse)
    func preconnect(origin: URL) async
}

public extension CloudHTTPTransport {
    /// Fallback/test threshold only; `CloudURLTransport` streams directly from disk via `URLSession.upload`.
    static var maxInMemoryUploadBytes: Int { 16 * 1024 * 1024 }

    func upload(_ request: URLRequest, fromFile fileURL: URL) async throws -> (Data, HTTPURLResponse) {
        let values = try fileURL.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
        guard values.isRegularFile == true, values.isSymbolicLink != true,
              let size = values.fileSize, size >= 0, size <= Self.maxInMemoryUploadBytes else {
            throw CloudAccountError.invalidRequest
        }
        var copy = request
        copy.httpBody = try Data(contentsOf: fileURL, options: .mappedIfSafe)
        return try await send(copy)
    }

    func preconnect(origin: URL) async {}
}

/// API credentials must never follow a redirect to another host (or into a media provider).
public final class CloudURLTransport: CloudHTTPTransport, @unchecked Sendable {
    public static let defaultRequestTimeout: TimeInterval = 30
    public static let longMutationRequestTimeout: TimeInterval = 120
    public static let uploadRequestTimeout: TimeInterval = 300
    public static let preconnectRequestTimeout: TimeInterval = 8
    public static let preconnectCooldown: Duration = .seconds(25)

    private final class NoRedirectDelegate: NSObject, URLSessionTaskDelegate, Sendable {
        func urlSession(_ session: URLSession, task: URLSessionTask,
                        willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }

    private let delegate = NoRedirectDelegate()
    private let session: URLSession
    private let preconnectLock = NSLock()
    private var lastWarmAtByOrigin: [String: ContinuousClock.Instant] = [:]
    private var inFlightPreconnects: [String: Task<Void, Never>] = [:]
    private let clock: @Sendable () -> ContinuousClock.Instant
    private let preconnectCooldownDuration: Duration
    private let preconnectProbeOverride: (@Sendable (URLRequest) async throws -> (Data, URLResponse))?

    public convenience init() {
        self.init(
            cooldown: Self.preconnectCooldown,
            clock: { ContinuousClock.now },
            preconnectProbeOverride: nil
        )
    }

    init(
        cooldown: Duration = CloudURLTransport.preconnectCooldown,
        clock: @escaping @Sendable () -> ContinuousClock.Instant = { ContinuousClock.now },
        preconnectProbeOverride: (@Sendable (URLRequest) async throws -> (Data, URLResponse))? = nil
    ) {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.timeoutIntervalForRequest = Self.defaultRequestTimeout
        config.timeoutIntervalForResource = Self.uploadRequestTimeout
        config.networkServiceType = .responsiveData
        config.httpMaximumConnectionsPerHost = 8
        config.tlsMinimumSupportedProtocolVersion = .TLSv12
        self.session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
        self.preconnectCooldownDuration = cooldown
        self.clock = clock
        self.preconnectProbeOverride = preconnectProbeOverride
    }

    public var configurationSnapshot: URLSessionConfiguration {
        session.configuration
    }

    deinit {
        preconnectLock.lock()
        let tasks = Array(inFlightPreconnects.values)
        inFlightPreconnects.removeAll()
        preconnectLock.unlock()
        for task in tasks { task.cancel() }
        session.finishTasksAndInvalidate()
    }

    private static func originKey(for url: URL?) -> String? {
        guard let url, url.scheme?.lowercased() == "https", let host = url.host?.lowercased(), !host.isEmpty else {
            return nil
        }
        if let port = url.port, port != 443 {
            return "https://\(host):\(port)"
        }
        return "https://\(host)"
    }

    private func recordWarmOrigin(for url: URL?) {
        guard let key = Self.originKey(for: url) else { return }
        let now = clock()
        preconnectLock.lock()
        lastWarmAtByOrigin[key] = now
        preconnectLock.unlock()
    }

    public func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let (data, response) = try await session.data(for: request)
        guard let response = response as? HTTPURLResponse else { throw CloudAccountError.invalidResponse }
        recordWarmOrigin(for: request.url)
        return (data, response)
    }

    public func upload(_ request: URLRequest, fromFile fileURL: URL) async throws -> (Data, HTTPURLResponse) {
        var uploadReq = request
        if uploadReq.timeoutInterval < Self.uploadRequestTimeout {
            uploadReq.timeoutInterval = Self.uploadRequestTimeout
        }
        let (data, response) = try await session.upload(for: uploadReq, fromFile: fileURL)
        guard let response = response as? HTTPURLResponse else { throw CloudAccountError.invalidResponse }
        recordWarmOrigin(for: uploadReq.url)
        return (data, response)
    }

    private func finishPreconnect(forKey key: String) {
        preconnectLock.lock()
        inFlightPreconnects.removeValue(forKey: key)
        preconnectLock.unlock()
    }

    private func claimOrStartPreconnect(forKey key: String, healthURL: URL) -> Task<Void, Never>? {
        preconnectLock.lock()
        defer { preconnectLock.unlock() }
        if let inFlight = inFlightPreconnects[key] {
            return inFlight
        }
        let now = clock()
        if let lastWarm = lastWarmAtByOrigin[key], now - lastWarm < preconnectCooldownDuration {
            return nil
        }
        let probeOverride = self.preconnectProbeOverride
        let urlSession = self.session
        let task = Task<Void, Never> { [weak self] in
            defer { self?.finishPreconnect(forKey: key) }
            var req = URLRequest(url: healthURL)
            req.httpMethod = "GET"
            req.cachePolicy = .reloadIgnoringLocalCacheData
            req.timeoutInterval = Self.preconnectRequestTimeout
            req.setValue("application/json", forHTTPHeaderField: "Accept")
            do {
                let (_, resp): (Data, URLResponse)
                if let probeOverride {
                    (_, resp) = try await probeOverride(req)
                } else {
                    (_, resp) = try await urlSession.data(for: req)
                }
                // Any HTTP response (200, 405, etc.) proves TCP + TLS + ALPN H2 socket establishment succeeded.
                if resp is HTTPURLResponse {
                    self?.recordWarmOrigin(for: healthURL)
                }
            } catch {
                // Best-effort connection warmup; never surface transient warmup failures to callers.
            }
        }
        inFlightPreconnects[key] = task
        return task
    }

    /// Warms DNS + TCP + TLS 1.3 + HTTP/2 connection pool on cold launch or foreground resume without credentials.
    /// Coalesces concurrent callers per origin and skips probing if traffic succeeded within `preconnectCooldown`.
    public func preconnect(origin: URL) async {
        guard let key = Self.originKey(for: origin),
              let healthURL = URL(string: "/api/health", relativeTo: origin)?.absoluteURL,
              healthURL.scheme?.lowercased() == "https",
              healthURL.host?.lowercased() == origin.host?.lowercased() else {
            return
        }
        await claimOrStartPreconnect(forKey: key, healthURL: healthURL)?.value
    }
}

/// One server origin, a separate Keychain service, and no cookie/token bridge API.
public actor CloudAccountSession {
    public struct FastSessionRestore: Equatable, Sendable {
        public let user: CloudUser
        public let identity: UUID
        public init(user: CloudUser, identity: UUID) {
            self.user = user
            self.identity = identity
        }
    }

    private struct CachedSessionCredential: Equatable {
        let origin: String
        let account: String
        let cookie: String
    }

    public static let productionOrigin = URL(string: "https://lintin.top")!
    public static let sessionInvalidatedNotification = Notification.Name("LintinCloudSessionInvalidated")
    public static func accountKey(origin: URL, userID: Int) -> String {
        "\(origin.absoluteString)#user:\(userID)"
    }
    public static func requestTimeoutInterval(path: String, method: String) -> TimeInterval {
        if method == "POST",
           !path.hasPrefix("/api/auth/"),
           path != "/api/account/delete-code" {
            return CloudURLTransport.longMutationRequestTimeout
        }
        return CloudURLTransport.defaultRequestTimeout
    }

    public nonisolated let origin: URL
    public nonisolated let stateStore: any CloudPlaybackStateStoring
    private let secrets: any ProviderSecretStore
    private nonisolated let transport: any CloudHTTPTransport
    private var generation = UUID()
    private var user: CloudUser?
    private var cachedCredential: CachedSessionCredential?
    private var authenticating = false
    private var credentialAccount: String { origin.absoluteString }
    private var cachedUserAccount: String { "\(origin.absoluteString)#user" }

    public init(origin: URL = productionOrigin,
                secrets: any ProviderSecretStore = ProviderKeychain(service: "app.lintin.mobile.cloud-session"),
                transport: any CloudHTTPTransport = CloudURLTransport(),
                playbackStore: (any CloudPlaybackStateStoring)? = nil) {
        self.origin = origin
        self.secrets = secrets
        self.transport = transport
        self.stateStore = playbackStore ?? (origin == Self.productionOrigin ? FileCloudPlaybackStateStore.shared : InMemoryCloudPlaybackStateStore())
    }

    /// Non-isolated connection warmup so cold start and foreground resume never contend with the session actor.
    public nonisolated func preconnect() async {
        await transport.preconnect(origin: origin)
    }

    private func readSessionCookie() throws -> String? {
        let expectedOrigin = origin.absoluteString
        let expectedAccount = credentialAccount
        if let cached = cachedCredential,
           cached.origin == expectedOrigin,
           cached.account == expectedAccount,
           !cached.cookie.isEmpty {
            return cached.cookie
        }
        cachedCredential = nil
        guard let stored = try secrets.read(account: expectedAccount), !stored.isEmpty else {
            return nil
        }
        cachedCredential = CachedSessionCredential(
            origin: expectedOrigin,
            account: expectedAccount,
            cookie: stored
        )
        return stored
    }

    private func writeSessionCookie(_ cookie: String) throws {
        let expectedOrigin = origin.absoluteString
        let expectedAccount = credentialAccount
        cachedCredential = nil
        try secrets.remove(account: expectedAccount)
        try secrets.insert(cookie, account: expectedAccount)
        cachedCredential = CachedSessionCredential(
            origin: expectedOrigin,
            account: expectedAccount,
            cookie: cookie
        )
    }

    private func clearCachedSessionCookie() {
        cachedCredential = nil
    }

    public func requestCode(email: String) async throws {
        guard email.count <= 254, email.contains("@") else { throw CloudAccountError.invalidRequest }
        _ = try await perform(path: "/api/auth/request-code", method: "POST", body: ["email": email], authenticated: false)
    }

    public func verify(email: String, code: String) async throws -> CloudUser {
        guard email.count <= 254, email.contains("@"), code.count == 6, code.allSatisfy(\.isNumber) else {
            throw CloudAccountError.invalidRequest
        }
        return try await establishSession(path: "/api/auth/verify", body: ["email": email, "code": code])
    }

    public func passwordLogin(email: String, password: String) async throws -> CloudUser {
        guard email.count <= 254, email.contains("@"), !password.isEmpty, password.count <= 256 else {
            throw CloudAccountError.invalidRequest
        }
        return try await establishSession(path: "/api/auth/password/login", body: ["email": email, "password": password])
    }

    public func passwordSignup(email: String, password: String) async throws {
        guard email.count <= 254, email.contains("@"), !password.isEmpty, password.count <= 256 else {
            throw CloudAccountError.invalidRequest
        }
        _ = try await perform(path: "/api/auth/password/signup", method: "POST", body: ["email": email, "password": password], authenticated: false)
    }

    public func requestPasswordReset(email: String) async throws {
        guard email.count <= 254, email.contains("@") else { throw CloudAccountError.invalidRequest }
        _ = try await perform(path: "/api/auth/password/request-reset", method: "POST", body: ["email": email], authenticated: false)
    }

    public func resetPassword(email: String, code: String, password: String) async throws {
        guard email.count <= 254, email.contains("@"), code.count == 6, code.allSatisfy(\.isNumber),
              !password.isEmpty, password.count <= 256 else { throw CloudAccountError.invalidRequest }
        _ = try await perform(path: "/api/auth/password/reset", method: "POST", body: ["email": email, "code": code, "password": password], authenticated: false)
    }

    public func requestDeleteCode() async throws {
        guard user != nil else { throw CloudAccountError.signedOut }
        _ = try await perform(path: "/api/account/delete-code", method: "POST", body: [:], authenticated: true)
    }

    public func deleteAccount(code: String) async throws -> Data {
        guard user != nil, code.count == 6, code.allSatisfy(\.isNumber) else { throw CloudAccountError.invalidRequest }
        let (data, _) = try await perform(path: "/api/account", method: "DELETE", body: ["code": code], authenticated: true)
        try forget()
        return data
    }

    private func establishSession(path: String, body: [String: Any]) async throws -> CloudUser {
        guard !authenticating else { throw CloudAccountError.invalidRequest }
        authenticating = true
        defer { authenticating = false }
        let token = generation
        let (data, response) = try await perform(path: path, method: "POST", body: body, authenticated: false)
        let user = try decodeUser(data)
        guard token == generation, let header = response.value(forHTTPHeaderField: "Set-Cookie"),
              let cookie = HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": header], for: origin)
                .first(where: { $0.name == "lintin_session" && !$0.value.isEmpty && $0.isSecure && $0.domain == origin.host }) else {
            throw CloudAccountError.invalidResponse
        }
        if let previousID = self.user?.id ?? readCachedUser()?.id, previousID != user.id {
            stateStore.clear(accountKey: Self.accountKey(origin: origin, userID: previousID))
        }
        try writeSessionCookie(cookie.value)
        saveCachedUser(user)
        self.user = user
        generation = UUID()
        return user
    }

    public func restore() async throws -> CloudUser {
        let (data, _) = try await perform(path: "/api/auth/me", authenticated: true)
        let restored = try decodeUser(data)
        if let previousID = self.user?.id ?? readCachedUser()?.id, previousID != restored.id {
            stateStore.clear(accountKey: Self.accountKey(origin: origin, userID: previousID))
        }
        saveCachedUser(restored)
        user = restored
        return restored
    }

    /// Instant cold-start session hydration from Keychain cookie + last verified `CloudUser` metadata (`<1ms`, zero network I/O).
    /// Returns `nil` when a session cookie exists without cached user metadata so the caller can perform an online `restore()`.
    public func restoreFast() throws -> FastSessionRestore? {
        guard let cookie = try readSessionCookie(), !cookie.isEmpty else {
            clearCachedSessionCookie()
            clearCachedUser()
            stateStore.clearOrigin(origin.absoluteString)
            suspend()
            throw CloudAccountError.signedOut
        }
        if let cached = readCachedUser() {
            if user == nil {
                generation = UUID()
            }
            user = cached
            return FastSessionRestore(user: cached, identity: generation)
        }
        clearCachedUser()
        return nil
    }

    /// Background revalidation after `restoreFast()`. Preserves `expectedIdentity` (`scope`) when the same user remains active,
    /// updates stored `role`/`display_name`, and revokes credentials ONLY on real `401`/`403` or disabled/mismatched user status.
    public func revalidate(expectedIdentity: UUID) async throws -> CloudUser {
        guard expectedIdentity == generation, let existingUser = user else {
            throw CloudAccountError.staleSession
        }
        let (data, _) = try await perform(path: "/api/auth/me", authenticated: true)
        struct Response: Decodable { let user: CloudUser }
        let decoded: CloudUser
        do {
            decoded = try JSONDecoder().decode(Response.self, from: data).user
        } catch {
            throw CloudAccountError.invalidResponse
        }
        guard expectedIdentity == generation else { throw CloudAccountError.staleSession }
        guard decoded.id > 0, decoded.status == "active",
              ["admin", "member"].contains(decoded.role),
              decoded.id == existingUser.id else {
            let invalidated = generation
            try forget()
            NotificationCenter.default.post(name: Self.sessionInvalidatedNotification, object: invalidated)
            throw CloudAccountError.signedOut
        }
        user = decoded
        saveCachedUser(decoded)
        return decoded
    }

    public func logout() async throws {
        // Revocation is best-effort online; local erasure must succeed even while offline.
        _ = try? await perform(path: "/api/auth/logout", method: "POST", authenticated: true)
        try forget()
    }

    public func forget() throws {
        clearCachedSessionCookie()
        if let currentUser = user {
            stateStore.clear(accountKey: Self.accountKey(origin: origin, userID: currentUser.id))
        }
        stateStore.clearOrigin(origin.absoluteString)
        suspend()
        clearCachedUser()
        try secrets.remove(account: credentialAccount)
    }

    /// Keep the saved login, but invalidate requests/repositories after leaving cloud mode.
    public func suspend() {
        generation = UUID()
        user = nil
        clearCachedSessionCookie()
    }

    public func identity() throws -> UUID {
        guard user != nil else { throw CloudAccountError.signedOut }
        return generation
    }

    public func isCurrentIdentity(_ candidate: UUID) -> Bool {
        user != nil && candidate == generation
    }

    public func accountKey(for identity: UUID) throws -> String {
        guard identity == generation, let currentUser = user else {
            throw CloudAccountError.staleSession
        }
        return Self.accountKey(origin: origin, userID: currentUser.id)
    }

    /// Restricted application API. Callers cannot supply an origin, headers or an auth/admin-secret endpoint.
    public func request(path: String, method: String = "GET", body: Data? = nil, identity: UUID? = nil) async throws -> Data {
        if let identity, identity != generation { throw CloudAccountError.staleSession }
        guard let currentUser = user, Self.allowed(path: path, method: method, role: currentUser.role), (body?.count ?? 0) <= 512_000 else {
            throw CloudAccountError.invalidRequest
        }
        let rawJSONBody: Data?
        if let body {
            if body == Data([0x7B, 0x7D]) {
                rawJSONBody = body
            } else {
                let parsed = try JSONSerialization.jsonObject(with: body)
                rawJSONBody = ((parsed as AnyObject) is NSDictionary) ? body : nil
            }
        } else {
            rawJSONBody = nil
        }
        return try await performRaw(path: path, method: method, rawJSONBody: rawJSONBody, authenticated: true).0
    }

    public func downloadText(path: String, identity: UUID? = nil) async throws -> (text: String, filename: String?) {
        if let identity, identity != generation { throw CloudAccountError.staleSession }
        guard user != nil, Self.allowed(path: path, method: "GET") else { throw CloudAccountError.invalidRequest }
        let (data, response) = try await performRaw(path: path, method: "GET", rawJSONBody: nil, authenticated: true)
        guard let text = String(data: data, encoding: .utf8) else { throw CloudAccountError.invalidResponse }
        return (text, Self.parseDispositionFilename(response.value(forHTTPHeaderField: "Content-Disposition")))
    }

    public func uploadMultipart(path: String = "/api/uploads", fileURL: URL, filename: String, mimeType: String,
                                fields: [String: String], identity: UUID? = nil,
                                temporaryDirectory: URL = FileManager.default.temporaryDirectory) async throws -> Data {
        if let identity, identity != generation { throw CloudAccountError.staleSession }
        guard user != nil, path == "/api/uploads", origin.scheme == "https",
              let url = URL(string: path, relativeTo: origin)?.absoluteURL,
              url.host == origin.host, url.scheme == "https" else {
            throw CloudAccountError.invalidRequest
        }
        let boundary = "Boundary-\(UUID().uuidString)"
        let safeFilename = filename.replacingOccurrences(of: "\"", with: "_").replacingOccurrences(of: "\r", with: "").replacingOccurrences(of: "\n", with: "")
        try FileManager.default.createDirectory(at: temporaryDirectory, withIntermediateDirectories: true)
        let tempURL = temporaryDirectory.appendingPathComponent("lintin-upload-\(UUID().uuidString).multipart")
        defer { try? FileManager.default.removeItem(at: tempURL) }
        FileManager.default.createFile(atPath: tempURL.path, contents: nil)
        let handle = try FileHandle(forWritingTo: tempURL)
        defer { try? handle.close() }
        for key in fields.keys.sorted() {
            if let value = fields[key] {
                try handle.write(contentsOf: Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(key)\"\r\n\r\n\(value)\r\n".utf8))
            }
        }
        try handle.write(contentsOf: Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"\(safeFilename)\"\r\nContent-Type: \(mimeType)\r\n\r\n".utf8))
        let reader = try FileHandle(forReadingFrom: fileURL)
        defer { try? reader.close() }
        while true {
            try Task.checkCancellation()
            let done: Bool = try autoreleasepool {
                let chunk = try reader.read(upToCount: 262_144) ?? Data()
                if chunk.isEmpty { return true }
                try handle.write(contentsOf: chunk)
                return false
            }
            if done { break }
        }
        try handle.write(contentsOf: Data("\r\n--\(boundary)--\r\n".utf8))
        try handle.close()
        guard let sessionCookie = try readSessionCookie() else { throw CloudAccountError.signedOut }
        let token = generation
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.timeoutInterval = CloudURLTransport.uploadRequestTimeout
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        request.setValue("lintin_session=\(sessionCookie)", forHTTPHeaderField: "Cookie")
        let (data, response) = try await transport.upload(request, fromFile: tempURL)
        try Task.checkCancellation()
        guard token == generation else { throw CloudAccountError.staleSession }
        if response.statusCode == 401 {
            let invalidated = generation
            try forget()
            NotificationCenter.default.post(name: Self.sessionInvalidatedNotification, object: invalidated)
            throw CloudAccountError.signedOut
        }
        guard (200..<300).contains(response.statusCode) else { throw Self.httpFailure(status: response.statusCode, data: data) }
        guard data.count <= 32_000_000 else { throw CloudAccountError.invalidResponse }
        return data
    }

    public static func allowed(path: String, method: String, role: String = "member") -> Bool {
        guard !path.contains("\\"), !path.contains(".."), !path.contains("#"),
              let parts = URLComponents(string: path), parts.scheme == nil, parts.host == nil else { return false }
        let route = parts.path
        // Allow canonical `encodeURIComponent` percent-encoding of `:` (`%3A`/`%3a`, e.g. `asr%3A<sha256>`)
        // while still rejecting percent-encoded slashes (`%2F`), backslashes (`%5C`), dots (`%2E`),
        // double-encoding (`%25`), control characters, and obfuscated ASCII letters (`/api/%65pisodes`).
        let canonicalEncodedPath = parts.percentEncodedPath
            .replacingOccurrences(of: "%3A", with: ":", options: .caseInsensitive)
        guard canonicalEncodedPath == route,
              !route.contains("\\"),
              !route.contains(".."),
              !route.contains("//"),
              route.unicodeScalars.allSatisfy({ $0.value > 0x20 && $0.value != 0x7F }) else {
            return false
        }
        let isAdmin = role == "admin"
        switch method {
        case "GET":
            return matchesAny(route, Self.allowedGETRegexes)
                || (isAdmin && matchesAny(route, Self.adminGETRegexes))
        case "POST":
            return matchesAny(route, Self.allowedPOSTRegexes)
                || (isAdmin && matchesAny(route, Self.adminPOSTRegexes))
        case "PUT":
            return parts.query == nil && (
                matchesAny(route, Self.allowedPUTRegexes)
                || (isAdmin && matchesAny(route, Self.adminPUTRegexes))
            )
        case "PATCH":
            return parts.query == nil && (
                route == "/api/account"
                || (isAdmin && matchesAny(route, Self.adminPATCHRegexes))
            )
        case "DELETE":
            return parts.query == nil && (
                matchesAny(route, Self.allowedDELETERegexes)
                || (isAdmin && matchesAny(route, Self.adminDELETERegexes))
            )
        default:
            return false
        }
    }

    private static func compilePatterns(_ patterns: [String]) -> [NSRegularExpression] {
        patterns.map { try! NSRegularExpression(pattern: $0) }
    }

    private static let allowedGETRegexes: [NSRegularExpression] = compilePatterns([
        #"^/api/account$"#,
        #"^/api/user/credits$"#,
        #"^/api/stats$"#,
        #"^/api/discovery/(?:home|episodes|podcasts|collections)$"#,
        #"^/api/discovery/collections/[A-Za-z0-9][A-Za-z0-9_-]{0,63}$"#,
        #"^/api/discovery/podcasts/[1-9][0-9]*/episodes$"#,
        #"^/api/public/samples$"#,
        #"^/api/search(?:/transcripts|/corpora)?$"#,
        #"^/api/search/preview/(?:episode|podcast)/[A-Za-z0-9_:-]{1,128}$"#,
        #"^/api/apple/(?:search|content-search)$"#,
        #"^/api/episodes$"#,
        #"^/api/episodes/[1-9][0-9]*(?:/(?:transcript|state|related|speakers|processing|estimate-credits|translations|chat-history|asr-runs))?$"#,
        #"^/api/episodes/[1-9][0-9]*/export/(?:markdown|srt)$"#,
        #"^/api/jobs(?:/[A-Za-z0-9_:-]{1,128})?$"#,
        #"^/api/ai/runs(?:/[A-Za-z0-9_:-]{1,128})?$"#,
        #"^/api/ai/providers$"#,
        #"^/api/asr/providers$"#,
        #"^/api/podcasts$"#,
        #"^/api/podcasts/[1-9][0-9]*(?:/catalog-history)?$"#,
        #"^/api/lists$"#,
        #"^/api/lists/[1-9][0-9]*(?:/share)?$"#,
        #"^/api/clips$"#,
        #"^/api/clips/[A-Za-z0-9_-]{1,64}(?:/(?:summary|share))?$"#,
        #"^/api/highlights$"#,
        #"^/api/uploads/usage$"#
    ])

    private static let allowedPOSTRegexes: [NSRegularExpression] = compilePatterns([
        #"^/api/user/credits/checkin$"#,
        #"^/api/playback/diagnostics$"#,
        #"^/api/ask$"#,
        #"^/api/search/retrieve$"#,
        #"^/api/apple/catalog/resolve$"#,
        #"^/api/podcasts/(?:import|import-preview|refresh)$"#,
        #"^/api/podcasts/[1-9][0-9]*/(?:catalog-refresh|catalog-history)$"#,
        #"^/api/episodes/inbox/dismiss$"#,
        #"^/api/episodes/[1-9][0-9]*/(?:process|process-ai|ai|summary-preview|translations|unlock|clip-range|playback/start|playback/advance)$"#,
        #"^/api/lists$"#,
        #"^/api/clips$"#,
        #"^/api/clips/[A-Za-z0-9_-]{1,64}/summary$"#,
        #"^/api/highlights$"#
    ])

    private static let allowedPUTRegexes: [NSRegularExpression] = compilePatterns([
        #"^/api/episodes/[1-9][0-9]*/(?:state|chat-history)$"#,
        #"^/api/podcasts/[1-9][0-9]*/state$"#,
        #"^/api/lists/[1-9][0-9]*(?:/(?:episodes|podcasts)/[1-9][0-9]*|/clips/[A-Za-z0-9_-]{1,64}|/share)?$"#,
        #"^/api/clips/[A-Za-z0-9_-]{1,64}/share$"#
    ])

    private static let allowedDELETERegexes: [NSRegularExpression] = compilePatterns([
        #"^/api/episodes/[1-9][0-9]*/library$"#,
        #"^/api/uploads/[1-9][0-9]*$"#,
        #"^/api/podcasts/[1-9][0-9]*/list$"#,
        #"^/api/lists/[1-9][0-9]*(?:/episodes/[1-9][0-9]*)?$"#,
        #"^/api/clips/[A-Za-z0-9_-]{1,64}(?:/list)?$"#,
        #"^/api/highlights/[1-9][0-9]*$"#
    ])

    private static let adminGETRegexes: [NSRegularExpression] = compilePatterns([
        #"^/api/admin/users(?:/[1-9][0-9]*)?$"#,
        #"^/api/admin/credits$"#,
        #"^/api/admin/asr-pool$"#,
        #"^/api/ai/settings$"#,
        #"^/api/ai/providers/[1-9][0-9]*/keys$"#,
        #"^/api/asr/providers/[1-9][0-9]*/verification-runs$"#,
        #"^/api/asr/providers/verification-runs/[A-Za-z0-9_:-]{1,128}$"#,
        #"^/api/public-corpus/feeds$"#
    ])

    private static let adminPOSTRegexes: [NSRegularExpression] = compilePatterns([
        #"^/api/admin/users(?:/disable)?$"#,
        #"^/api/admin/users/[1-9][0-9]*/(?:actions|credits)$"#,
        #"^/api/admin/public-samples$"#,
        #"^/api/ai/providers(?:/[1-9][0-9]*/(?:activate|keys))?$"#,
        #"^/api/ai/models(?:/preview)?$"#,
        #"^/api/ai/test$"#,
        #"^/api/asr/providers(?:/[1-9][0-9]*/(?:credentials|probe|paid-verification))?$"#,
        #"^/api/public-corpus/feeds(?:/sync-due|/[1-9][0-9]*/sync)?$"#
    ])

    private static let adminPUTRegexes: [NSRegularExpression] = compilePatterns([
        #"^/api/ai/settings$"#,
        #"^/api/ai/providers/[1-9][0-9]*(?:/keys/[1-9][0-9]*)?$"#,
        #"^/api/asr/providers/[1-9][0-9]*(?:/credentials/[1-9][0-9]*)?$"#
    ])

    private static let adminPATCHRegexes: [NSRegularExpression] = compilePatterns([
        #"^/api/public-corpus/feeds/[1-9][0-9]*$"#
    ])

    private static let adminDELETERegexes: [NSRegularExpression] = compilePatterns([
        #"^/api/admin/public-samples/[1-9][0-9]*$"#,
        #"^/api/ai/providers/[1-9][0-9]*(?:/keys/[1-9][0-9]*)?$"#,
        #"^/api/asr/providers/[1-9][0-9]*(?:/credentials/[1-9][0-9]*)?$"#
    ])

    private static func matchesAny(_ route: String, _ regexes: [NSRegularExpression]) -> Bool {
        let range = NSRange(route.startIndex..<route.endIndex, in: route)
        return regexes.contains { $0.firstMatch(in: route, options: [], range: range) != nil }
    }

    /// Native AVURLAsset only. Cookies are scoped to the server media paths and never serialized to JavaScript.
    public func mediaCookies(identity: UUID) throws -> [HTTPCookie] {
        guard identity == generation, user != nil, let value = try readSessionCookie(),
              let host = origin.host,
              let episodeCookie = HTTPCookie(properties: [.name: "lintin_session", .value: value,
                .domain: host, .path: "/api/episodes/", .secure: "TRUE"]),
              let clipCookie = HTTPCookie(properties: [.name: "lintin_session", .value: value,
                .domain: host, .path: "/api/clips/", .secure: "TRUE"]) else { throw CloudAccountError.signedOut }
        return [episodeCookie, clipCookie]
    }

    private func saveCachedUser(_ user: CloudUser) {
        guard let data = try? JSONEncoder().encode(user),
              let json = String(data: data, encoding: .utf8) else { return }
        try? secrets.remove(account: cachedUserAccount)
        try? secrets.insert(json, account: cachedUserAccount)
    }

    private func readCachedUser() -> CloudUser? {
        guard let raw = try? secrets.read(account: cachedUserAccount),
              let data = raw.data(using: .utf8),
              let cached = try? JSONDecoder().decode(CloudUser.self, from: data),
              cached.id > 0, cached.status == "active",
              ["admin", "member"].contains(cached.role) else {
            return nil
        }
        return cached
    }

    private func clearCachedUser() {
        try? secrets.remove(account: cachedUserAccount)
    }

    private func decodeUser(_ data: Data) throws -> CloudUser {
        struct Response: Decodable { let user: CloudUser }
        let result = try JSONDecoder().decode(Response.self, from: data).user
        guard result.id > 0, result.status == "active", ["admin", "member"].contains(result.role) else { throw CloudAccountError.invalidResponse }
        return result
    }

    private static func httpFailure(status: Int, data: Data) -> CloudAccountError {
        if let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            let raw = (object["detail"] as? String) ?? ((object["detail"] as? [String: Any])?["message"] as? String)
            if let raw {
                let cleaned = String(raw.unicodeScalars.filter { $0.value >= 0x20 }.prefix(240)).trimmingCharacters(in: .whitespacesAndNewlines)
                if !cleaned.isEmpty { return .httpDetail(status, cleaned) }
            }
        }
        return .http(status)
    }

    private static func parseDispositionFilename(_ header: String?) -> String? {
        guard let header else { return nil }
        let pattern = #"filename=\"?([^";\r\n]+)\"?"#
        guard let range = header.range(of: pattern, options: .regularExpression) else { return nil }
        let matched = String(header[range])
        return matched.replacingOccurrences(of: #"^filename=\"?|\"$"#, with: "", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func perform(path: String, method: String = "GET", body: [String: Any]? = nil,
                         authenticated: Bool) async throws -> (Data, HTTPURLResponse) {
        let encoded = try body.map { try JSONSerialization.data(withJSONObject: $0) }
        return try await performRaw(path: path, method: method, rawJSONBody: encoded, authenticated: authenticated)
    }

    private func performRaw(path: String, method: String = "GET", rawJSONBody: Data? = nil,
                            authenticated: Bool) async throws -> (Data, HTTPURLResponse) {
        guard origin.scheme == "https", let url = URL(string: path, relativeTo: origin)?.absoluteURL,
              url.host == origin.host, url.scheme == "https" else { throw CloudAccountError.invalidRequest }
        let token = generation
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.timeoutInterval = Self.requestTimeoutInterval(path: url.path, method: method)
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let rawJSONBody {
            request.httpBody = rawJSONBody
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        if authenticated {
            guard let value = try readSessionCookie() else { throw CloudAccountError.signedOut }
            request.setValue("lintin_session=\(value)", forHTTPHeaderField: "Cookie")
        }
        let result = try await transport.send(request)
        try Task.checkCancellation()
        guard token == generation else { throw CloudAccountError.staleSession }
        if authenticated && (result.1.statusCode == 401 || (path == "/api/auth/me" && result.1.statusCode == 403)) {
            let invalidated = generation
            try forget()
            NotificationCenter.default.post(name: Self.sessionInvalidatedNotification, object: invalidated)
            throw CloudAccountError.signedOut
        }
        guard (200..<300).contains(result.1.statusCode) else { throw Self.httpFailure(status: result.1.statusCode, data: result.0) }
        guard result.0.count <= 32_000_000 else { throw CloudAccountError.invalidResponse }
        return result
    }
}


public struct CloudAudioUploadDraft: Equatable, Sendable {
    public let token: String
    public let name: String
    public let bytes: Int64
    public let mimeType: String
}

/// Manages temporary audio copies selected for upload without creating any SQLite database.
public actor CloudAudioStaging {
    public static let maxBytes = 500 * 1024 * 1024
    public static let supportedSuffixes: Set<String> = ["mp3", "m4a", "mp4", "wav", "aac", "flac", "ogg"]
    private let rootURL: URL
    private var drafts: [String: (draft: CloudAudioUploadDraft, fileURL: URL)] = [:]

    public init(rootURL: URL? = nil) {
        if let rootURL {
            self.rootURL = rootURL
        } else {
            let caches = (try? FileManager.default.url(for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: true))
                ?? FileManager.default.temporaryDirectory
            self.rootURL = caches.appendingPathComponent("cloud-upload-temp", isDirectory: true)
        }
    }

    public func stage(from source: URL) throws -> CloudAudioUploadDraft {
        let ext = source.pathExtension.lowercased()
        guard source.isFileURL, Self.supportedSuffixes.contains(ext) else { throw DownloadError.invalidFile }
        let values = try source.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
        guard values.isRegularFile == true, values.isSymbolicLink != true,
              let bytes = values.fileSize, bytes > 0, bytes <= Self.maxBytes else { throw DownloadError.invalidFile }
        try FileManager.default.createDirectory(at: rootURL, withIntermediateDirectories: true)
        let token = UUID().uuidString
        let target = rootURL.appendingPathComponent("\(token).\(ext)")
        do {
            try FileManager.default.copyItem(at: source, to: target)
            guard try target.resourceValues(forKeys: [.fileSizeKey]).fileSize == bytes else { throw DownloadError.invalidFile }
            let draft = CloudAudioUploadDraft(token: token, name: source.lastPathComponent, bytes: Int64(bytes), mimeType: Self.mimeType(for: ext))
            drafts[token] = (draft, target)
            return draft
        } catch {
            try? FileManager.default.removeItem(at: target)
            throw error
        }
    }

    public func fileURL(for token: String) -> (url: URL, draft: CloudAudioUploadDraft)? {
        guard let entry = drafts[token] else { return nil }
        return (entry.fileURL, entry.draft)
    }

    public func discard(token: String) {
        guard let entry = drafts.removeValue(forKey: token) else { return }
        try? FileManager.default.removeItem(at: entry.fileURL)
    }

    public func clearAll() {
        for (_, entry) in drafts { try? FileManager.default.removeItem(at: entry.fileURL) }
        drafts.removeAll()
        if let contents = try? FileManager.default.contentsOfDirectory(at: rootURL, includingPropertiesForKeys: nil) {
            for item in contents { try? FileManager.default.removeItem(at: item) }
        }
    }

    private static func mimeType(for ext: String) -> String {
        switch ext {
        case "mp3": return "audio/mpeg"
        case "m4a", "mp4": return "audio/mp4"
        case "wav": return "audio/wav"
        case "aac": return "audio/aac"
        case "flac": return "audio/flac"
        case "ogg": return "audio/ogg"
        default: return "application/octet-stream"
        }
    }
}

/// Thread-safe registry for concurrent Capacitor cloud requests so `CloudAccountPlugin.request`, `uploadAudio`,
/// and `cancel` never block or serialize on `@MainActor`.
public final class CloudBridgeRequestRegistry: @unchecked Sendable {
    private enum Entry {
        case reserved(token: UInt64, cancelled: Bool)
        case running(token: UInt64, task: Task<Void, Never>)
    }

    private let lock = NSLock()
    private var nextToken: UInt64 = 1
    private var entries: [String: Entry] = [:]

    public init() {}

    /// Atomically reserves `id` when not already active. Returns a unique reservation token, or `nil` on duplicate `id`.
    public func begin(id: String) -> UInt64? {
        guard !id.isEmpty else { return nil }
        lock.lock()
        defer { lock.unlock() }
        guard entries[id] == nil else { return nil }
        let token = nextToken
        nextToken &+= 1
        entries[id] = .reserved(token: token, cancelled: false)
        return token
    }

    /// Attaches the spawned background task to an active reservation; immediately cancels if `cancel(id:)` raced ahead.
    public func attach(_ task: Task<Void, Never>, for id: String, token: UInt64) {
        var shouldCancel = false
        lock.lock()
        if case let .reserved(existingToken, wasCancelled) = entries[id], existingToken == token {
            entries[id] = .running(token: token, task: task)
            shouldCancel = wasCancelled
        }
        lock.unlock()
        if shouldCancel {
            task.cancel()
        }
    }

    public func cancel(id: String) {
        var runningTask: Task<Void, Never>?
        lock.lock()
        if let entry = entries[id] {
            switch entry {
            case let .reserved(token, _):
                entries[id] = .reserved(token: token, cancelled: true)
            case let .running(_, task):
                runningTask = task
            }
        }
        lock.unlock()
        runningTask?.cancel()
    }

    public func finish(id: String, token: UInt64) {
        lock.lock()
        defer { lock.unlock() }
        switch entries[id] {
        case let .reserved(existingToken, _) where existingToken == token,
             let .running(existingToken, _) where existingToken == token:
            entries.removeValue(forKey: id)
        default:
            break
        }
    }

    public func cancelAll() {
        var tasks: [Task<Void, Never>] = []
        lock.lock()
        for (_, entry) in entries {
            if case let .running(_, task) = entry {
                tasks.append(task)
            }
        }
        entries.removeAll()
        lock.unlock()
        for task in tasks {
            task.cancel()
        }
    }

    public var activeCount: Int {
        lock.lock()
        defer { lock.unlock() }
        return entries.count
    }
}
