import Foundation

/// Read-only projections of already persisted attempts. Export never fetches a
/// provider result, starts work, opens Keychain or returns source/response text.
public actor ProcessingDiagnosticRepository {
    public struct Snapshot: Encodable, Sendable {
        let processingJobs: [TaskSummary]
        let asrTasks: [TaskSummary]
        let knowledgeAttempts: [TaskSummary]
        let knowledgeSteps: [StepSummary]
        let transcriptTiming: [TranscriptTimingSummary]
    }
    struct TranscriptTimingSummary: Encodable, Sendable {
        let episodeID: Int?
        let canonicalSegments: Int
        let readingSegments: Int
        let status: String
        let issue: String?
    }
    struct TaskSummary: Encodable, Sendable {
        let id: UUID?
        let episodeID: Int?
        let status: String
        let error: String?
        let createdAt: Double?
        let hasRemoteTask: Bool?
    }
    struct StepSummary: Encodable, Sendable {
        let taskID: UUID?
        let step: String?
        let status: String
        let error: String?
        let updatedAt: Double?
        let sourceRejection: ProcessingDiagnosticJournal.Detail.SourceRejection?
    }
    private let database: LibraryDatabase
    public init(writer: NativeDatabaseWriter) throws { database = try LibraryDatabase(url: writer.url, writer: writer) }

    public func snapshot() throws -> Snapshot {
        let jobs = try database.query("""
            SELECT id,episode_id,status,error_code,created_at FROM episode_processing_jobs
            ORDER BY created_at DESC,rowid DESC LIMIT 30
            """).map { row in
                TaskSummary(id: row[0].flatMap(UUID.init(uuidString:)), episodeID: row[1].flatMap(Int.init),
                    status: Self.status(row[2]), error: Self.error(row[3]), createdAt: row[4].flatMap(Double.init), hasRemoteTask: nil)
            }
        let asr = try database.query("""
            SELECT id,episode_id,status,error_code,created_at,remote_task_id IS NOT NULL
            FROM asr_tasks ORDER BY created_at DESC,rowid DESC LIMIT 30
            """).map { row in
                TaskSummary(id: row[0].flatMap(UUID.init(uuidString:)), episodeID: row[1].flatMap(Int.init),
                    status: Self.status(row[2]), error: Self.error(row[3]), createdAt: row[4].flatMap(Double.init), hasRemoteTask: row[5] == "1")
            }
        let attempts = try database.query("""
            SELECT id,episode_id,status,created_at FROM ai_bundle_attempts ORDER BY created_at DESC,rowid DESC LIMIT 30
            """).map { row in
                TaskSummary(id: row[0].flatMap(UUID.init(uuidString:)), episodeID: row[1].flatMap(Int.init),
                    status: Self.status(row[2]), error: nil, createdAt: row[3].flatMap(Double.init), hasRemoteTask: nil)
            }
        let steps = try database.query("""
            SELECT attempt_id,step_key,status,safe_error,updated_at FROM knowledge_steps
            WHERE attempt_id IN (SELECT id FROM ai_bundle_attempts ORDER BY created_at DESC,rowid DESC LIMIT 30)
            ORDER BY updated_at DESC,rowid DESC LIMIT 200
            """).map { row in
                StepSummary(taskID: row[0].flatMap(UUID.init(uuidString:)), step: row[1].flatMap(ProcessingDiagnosticJournal.Context.safeStep),
                    status: Self.status(row[2]), error: Self.error(row[3]), updatedAt: row[4].flatMap(Double.init),
                    sourceRejection: Self.sourceRejection(row[3]))
            }
        let timing = try database.query("""
            SELECT r.episode_id,r.status,r.issue,r.segment_count,
                (SELECT count(*) FROM transcript_segments s WHERE s.episode_id=r.episode_id)
            FROM transcript_reading_projections r ORDER BY r.rowid DESC LIMIT 30
            """).map { row in
                TranscriptTimingSummary(episodeID: row[0].flatMap(Int.init), canonicalSegments: row[4].flatMap(Int.init) ?? 0,
                    readingSegments: row[3].flatMap(Int.init) ?? 0, status: row[1] == "READY" ? "READY" : "UNAVAILABLE",
                    issue: row[2].flatMap(TranscriptTimingProjection.Issue.init(rawValue:))?.rawValue)
            }
        return .init(processingJobs: jobs, asrTasks: asr, knowledgeAttempts: attempts, knowledgeSteps: steps, transcriptTiming: timing)
    }
    private static func sourceRejection(_ value: String?) -> ProcessingDiagnosticJournal.Detail.SourceRejection? {
        // Older builds saved first-pass feedback locally. Classify only fixed
        // validator phrases; never export the feedback or ask the provider again.
        guard let value, value.hasPrefix("INVALID_OUTPUT:") else { return nil }
        if value.contains("needs a selected original support unit with 12 to 800 nonspace characters;") { return .displayExcerpt }
        if value.contains("needs a selected original support unit with at least 12 nonspace characters;") { return .displayExcerpt }
        if value.contains("needs nonempty unique source_indices from its supplied source; allowed") { return .indexSelection }
        if value.contains("Reading editor requires valid source packets") { return .packetShape }
        if value.contains("Highlight source indices must be consecutive and ascending") { return .highlightOrder }
        return nil
    }
    private static func status(_ value: String?) -> String {
        let allowed: Set<String> = ["PENDING", "SUBMITTING", "WAITING_REMOTE", "COMPLETED", "FAILED", "CANCELLED", "READY", "IN_FLIGHT", "SUCCEEDED", "RESULT_UNKNOWN", "RETIRED",
            "QUEUED", "TRANSCRIBING", "GENERATING", "PAUSED"]
        return value.flatMap { allowed.contains($0) ? $0 : nil } ?? "UNRECOGNIZED"
    }
    private static func error(_ value: String?) -> String? {
        guard let value else { return nil }
        // INVALID_OUTPUT feedback can contain local source excerpts. Export only
        // the category before the separator, never the diagnostic suffix.
        let prefix = String(value.split(separator: ":", maxSplits: 1).first ?? "")
        let allowed: Set<String> = ["SUBMISSION_OUTCOME_UNKNOWN", "REMOTE_FAILED", "INVALID_RESULT", "PROVIDER_UNAVAILABLE",
            "REQUEST_REJECTED", "STORAGE_FAILED", "AUTHENTICATION_FAILED", "QUOTA_EXCEEDED", "RATE_LIMITED", "MEDIA_PREPARATION_FAILED",
            "REQUEST_TIMEOUT", "LOCAL_ENDPOINT_TIMEOUT", "CONNECTION_LOST", "REQUEST_INTERRUPTED", "INVALID_OUTPUT", "INVALID_SOURCE_SUPPORT", "INVALID_HIGHLIGHT",
            "INVALID_CHAPTER_STRUCTURE", "INVALID_SUMMARY", "INCOMPLETE_OUTPUT", "EMPTY_OUTPUT", "CONTEXT_LIMIT", "CONFIGURATION_CHANGED",
            "FAILED", "RESULT_UNKNOWN", "EXECUTION_EXPIRED", "USER_CANCELLED", "PROCESSING_FAILED", "ASR_NOT_COMPLETED", "KNOWLEDGE_NOT_COMPLETED"]
        return allowed.contains(prefix) ? prefix : "REDACTED"
    }
}
