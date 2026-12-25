import Foundation

/// Desktop `POST /api/clips` with `auto_summary`: the cut and its summary state.
public struct ClipCreation: Codable, Equatable, Sendable {
    public let clip: ClipItem
    public let summary_status: String
    public let summary_error: String?
}

/// One confirmed cut optionally starts one audited summary; never a read side effect (desktop
/// `ClipCreationService`). The request ID binds the cut and its summary together.
public actor ClipCreationService {
    private let clips: ClipService
    private let summaries: ClipSummaryService
    private let database: LibraryDatabase

    public init(writer: NativeDatabaseWriter, clips: ClipService, summaries: ClipSummaryService) throws {
        self.clips = clips; self.summaries = summaries
        database = try LibraryDatabase(url: writer.url, writer: writer)
    }

    public func create(requestID: String, episodeID: Int, start: Double, end: Double, title: String,
                       capabilityID: String, confirmed: Bool) async throws -> ClipCreation {
        guard confirmed else { throw ClipSummaryError.confirmationRequired }
        guard let request = UUID(uuidString: requestID)?.uuidString else { throw ClipSummaryError.invalidRequest }
        if let existing = try database.clip(requestID: request) {
            // A replayed request never cuts twice; it reports the persisted summary state.
            guard existing.episode_id == episodeID, existing.start_seconds == start, existing.end_seconds == end else {
                throw ClipError.requestConflict
            }
            return ClipCreation(clip: existing, summary_status: try await summaries.state(clipID: existing.id).status, summary_error: nil)
        }
        // Reject an absent, disabled or unregistered model before creating any media or record.
        try await summaries.requireCapability(capabilityID)
        let clip = try await clips.create(requestID: request, episodeID: episodeID, start: start, end: end, title: title)
        do {
            let state = try await summaries.enqueue(clipID: clip.id, requestID: request, capabilityID: capabilityID, confirmed: true)
            return ClipCreation(clip: clip, summary_status: state.status, summary_error: nil)
        } catch {
            // The audio Clip exists. Report the summary limitation instead of a failure that invites a second cut.
            return ClipCreation(clip: clip, summary_status: "NOT_STARTED", summary_error: Self.message(error))
        }
    }

    static func message(_ error: Error) -> String {
        switch error as? ClipSummaryError {
        case .noTranscript: return "此片段没有逐字稿，未生成摘要。"
        case .tooLarge: return "片段逐字稿过长，请选择更短的范围。"
        case .running: return "片段摘要仍在生成，请查看状态。"
        default: return "片段已创建，摘要未启动；可在片段详情中重试。"
        }
    }
}
