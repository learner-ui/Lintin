import Foundation

/// User-supplied non-secret protocol/limit evidence. Registration is not a live probe.
public struct KnowledgeCapabilitySettings: Codable, Equatable, Sendable {
    public let id: String
    public let providerID: String
    public let providerRevision: Int
    public let maximumInputTokens: Int
    public let maximumOutputTokens: Int
    public let sharedContextTokens: Int?
    public let protocolEvidence: String
    public let limitEvidence: String

    init(_ record: StoredResponsesCapability) {
        let limits = record.capability.limits
        id = record.id; providerID = limits.provider.id; providerRevision = limits.providerRevision
        maximumInputTokens = limits.maximumInputTokens; maximumOutputTokens = limits.maximumOutputTokens
        if case let .shared(totalTokens) = limits.window { sharedContextTokens = totalTokens }
        else { sharedContextTokens = nil }
        protocolEvidence = record.capability.protocolEvidenceID; limitEvidence = limits.evidenceID
    }
}
