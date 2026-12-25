import Foundation

public enum ProviderTransportError: Error, Equatable { case unavailable, timedOut, connectionLost, invalidResponse, responseTooLarge, http(Int) }

struct ProviderHTTPResponse: Sendable {
    let data: Data
    let status: Int
}

protocol ProviderHTTPTransport: Sendable {
    func send(_ request: URLRequest) async throws -> ProviderHTTPResponse
}

protocol ProviderHTTPStreamingTransport: ProviderHTTPTransport {
    /// Return false after a terminal event to close the connection immediately.
    func stream(_ request: URLRequest, onEvent: @Sendable (Data) async throws -> Bool) async throws
}

/// A custom API key header must never be forwarded to a redirect destination.
private final class ProviderRedirectPolicy: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

struct ProviderHTTPClient: ProviderHTTPStreamingTransport {
    private let session: URLSession
    private let redirects = ProviderRedirectPolicy()
    private let maximumResponseBytes: Int

    init(session: URLSession? = nil, maximumResponseBytes: Int = 32 * 1024 * 1024) {
        self.maximumResponseBytes = min(max(1, maximumResponseBytes), 32 * 1024 * 1024)
        if let session { self.session = session }
        else {
            let config = URLSessionConfiguration.ephemeral
            config.httpCookieStorage = nil; config.httpShouldSetCookies = false
            config.urlCache = nil; config.urlCredentialStorage = nil
            self.session = URLSession(configuration: config)
        }
    }

    // iOS15+ URLSession bytes(for:delegate:) permits bounded reads and an explicit redirect policy.
    // https://developer.apple.com/documentation/foundation/urlsession/bytes(for:delegate:)
    func send(_ request: URLRequest) async throws -> ProviderHTTPResponse {
        let diagnostic = ProviderRequestDiagnostics(request)
        do {
            try Task.checkCancellation()
            let (bytes, response) = try await session.bytes(for: request, delegate: redirects)
            defer { bytes.task.cancel() }
            guard let response = response as? HTTPURLResponse else { throw ProviderTransportError.invalidResponse }
            diagnostic.headers(response)
            let maximum = (200..<300).contains(response.statusCode) ? maximumResponseBytes : min(maximumResponseBytes, 32 * 1024)
            guard response.expectedContentLength <= maximum else { throw ProviderTransportError.responseTooLarge }
            var data = Data()
            for try await byte in bytes {
                try Task.checkCancellation()
                guard data.count < maximum else { throw ProviderTransportError.responseTooLarge }
                data.append(byte)
            }
            diagnostic.completed(bytes: data.count, status: response.statusCode)
            return ProviderHTTPResponse(data: data, status: response.statusCode)
        } catch {
            diagnostic.failed(error)
            if Task.isCancelled || error is CancellationError { throw CancellationError() }
            if let error = error as? ProviderTransportError { throw error }
            // Never surface NSError URLs, response bodies, or a provider's reflected credential.
            throw Self.networkError(error)
        }
    }

    func stream(_ request: URLRequest, onEvent: @Sendable (Data) async throws -> Bool) async throws {
        let diagnostic = ProviderRequestDiagnostics(request)
        do { try await streamRecorded(request, diagnostic: diagnostic, onEvent: onEvent) }
        catch { diagnostic.failed(error); throw error }
    }

    private func streamRecorded(_ request: URLRequest, diagnostic: ProviderRequestDiagnostics,
                                onEvent: @Sendable (Data) async throws -> Bool) async throws {
        try Task.checkCancellation()
        let result: (URLSession.AsyncBytes, URLResponse)
        do { result = try await session.bytes(for: request, delegate: redirects) }
        catch { throw Self.streamNetworkError(error) }
        let (bytes, response) = result
        defer { bytes.task.cancel() }
        guard let response = response as? HTTPURLResponse else { throw ProviderTransportError.invalidResponse }
        diagnostic.headers(response)
        guard (200..<300).contains(response.statusCode) else { throw ProviderTransportError.http(response.statusCode) }
        guard response.mimeType?.lowercased() == "text/event-stream" else { throw ProviderTransportError.invalidResponse }
        guard response.expectedContentLength <= maximumResponseBytes else { throw ProviderTransportError.responseTooLarge }
        var iterator = bytes.makeAsyncIterator()
        var decoder = ProviderSSEDecoder(maximumBytes: maximumResponseBytes)
        var received = 0
        while true {
            try Task.checkCancellation()
            let byte: UInt8?
            do { byte = try await iterator.next() }
            catch { throw Self.streamNetworkError(error) }
            guard let byte else { diagnostic.completed(bytes: received, status: response.statusCode); return }
            received += 1
            if let event = try decoder.append(byte) {
                try Task.checkCancellation()
                // Consumer failures are domain errors, not network failures; preserve them.
                if try await !onEvent(event) { diagnostic.completed(bytes: received, status: response.statusCode); return }
            }
        }
    }

    private static func streamNetworkError(_ error: Error) -> Error {
        if Task.isCancelled || error is CancellationError { return CancellationError() }
        return networkError(error)
    }

    private static func networkError(_ error: Error) -> ProviderTransportError {
        let code = (error as NSError).code
        guard (error as NSError).domain == NSURLErrorDomain else { return .unavailable }
        if code == URLError.timedOut.rawValue { return .timedOut }
        if code == URLError.networkConnectionLost.rawValue { return .connectionLost }
        return .unavailable
    }
}
