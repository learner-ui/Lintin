import Foundation

/// Decodes the Capacitor translation command before any provider work.
/// JavaScript randomUUID uses lowercase; Foundation's canonical UUID uses uppercase.
public struct EpisodeTranslationRequest {
    public let languageCode: String
    public let capabilityID: String
    public let requestID: String

    public init(languageCode: String?, capabilityID: String?, requestID: String?, confirmed: Bool?) throws {
        guard confirmed == true else { throw EpisodeTranslationError.confirmationRequired }
        guard let languageCode, EpisodeTranslationLanguages.find(languageCode) != nil,
              let requestID, let uuid = UUID(uuidString: requestID) else {
            throw EpisodeTranslationError.invalidRequest
        }
        guard let capabilityID, !capabilityID.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw EpisodeTranslationError.modelUnavailable
        }
        self.languageCode = languageCode
        self.capabilityID = capabilityID
        self.requestID = uuid.uuidString
    }
}
