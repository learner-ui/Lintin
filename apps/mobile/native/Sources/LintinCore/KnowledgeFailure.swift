import Foundation

/// Classify only local validator diagnostics. Never expose the diagnostic text,
/// selected source passages, provider bodies, or credentials across the bridge.
enum KnowledgeValidationFailure {
    static let codes: Set<String> = ["INVALID_SOURCE_SUPPORT", "INVALID_HIGHLIGHT", "INVALID_CHAPTER_STRUCTURE", "INVALID_SUMMARY"]
    static func code(_ message: String) -> String {
        let text = message.lowercased()
        if text.contains("highlight") { return "INVALID_HIGHLIGHT" }
        if text.contains("summary") { return "INVALID_SUMMARY" }
        if text.contains("source") || text.contains("support") || text.contains("excerpt") { return "INVALID_SOURCE_SUPPORT" }
        if text.contains("chapter") || text.contains("topic") || text.contains("mindmap") { return "INVALID_CHAPTER_STRUCTURE" }
        return "INVALID_OUTPUT"
    }
}

extension KnowledgeStageError {
    /// Whitelisted diagnostics only; provider bodies and validator text stay native.
    var safeCode: String {
        switch self {
        case .providerRejected(let reason): return reason.safeCode
        case .httpStatus(401), .httpStatus(403): return "AUTHENTICATION_FAILED"
        case .httpStatus(402): return "QUOTA_EXCEEDED"
        case .httpStatus(429): return "RATE_LIMITED"
        case .httpStatus(400), .httpStatus(404), .httpStatus(405), .httpStatus(422): return "REQUEST_REJECTED"
        case .httpStatus: return "PROVIDER_UNAVAILABLE"
        case .incompleteResponse: return "INCOMPLETE_OUTPUT"
        case .emptyResponse: return "EMPTY_OUTPUT"
        case .invalidOutput: return "INVALID_OUTPUT"
        case .inputLimit, .outputLimit, .contextLimit, .requestTooLarge, .responseTooLarge: return "CONTEXT_LIMIT"
        case .authorityRejected: return "CONFIGURATION_CHANGED"
        case .requestTimedOut: return "REQUEST_TIMEOUT"
        case .localEndpointTimedOut: return "LOCAL_ENDPOINT_TIMEOUT"
        case .connectionLost: return "CONNECTION_LOST"
        default: return "FAILED"
        }
    }
}
