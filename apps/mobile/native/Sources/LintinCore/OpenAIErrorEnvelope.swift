import Foundation

/// Gateways can flush keepalive whitespace with HTTP 200 before returning an
/// upstream error. Recognize that received rejection without exporting its body.
enum OpenAIErrorEnvelope: String, Error, Codable, Sendable {
    case server, authentication, quota, rateLimited, request, unknown

    static func reject(_ data: [String: Any]) throws {
        guard let error = data["error"], !(error is NSNull) else { return }
        let fields = error as? [String: Any] ?? [:]
        let values = [fields["type"] as? String, fields["code"] as? String].compactMap { $0 }
        let categories: [(Self, Set<String>)] = [
            (.authentication, ["authentication_error", "invalid_api_key"]),
            (.quota, ["insufficient_quota"]),
            (.rateLimited, ["rate_limit_error", "rate_limit_exceeded"]),
            (.request, ["invalid_request_error"]),
            (.server, ["server_error", "internal_server_error", "internal_error"])
        ]
        let kind = categories.first { _, allowed in values.contains(where: allowed.contains) }?.0 ?? .unknown
        ProcessingTrace.record(.providerResponseRejected, .init(providerError: kind))
        throw kind
    }

    var safeCode: String {
        switch self {
        case .authentication: return "AUTHENTICATION_FAILED"
        case .quota: return "QUOTA_EXCEEDED"
        case .rateLimited: return "RATE_LIMITED"
        case .request: return "REQUEST_REJECTED"
        case .server, .unknown: return "PROVIDER_UNAVAILABLE"
        }
    }
}
