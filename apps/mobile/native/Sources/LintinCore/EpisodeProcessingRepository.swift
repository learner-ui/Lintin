import Foundation

public struct EpisodeProcessingRequest: Codable, Equatable, Sendable {
    public let episodeID: Int
    public let requestID: String
    public let capabilityID: String
    public let asrTaskID: String?
    public let asrProviderID: String?
    public let asrProviderRevision: Int?
    public let replacingUnknownTaskID: String?

    public init(episodeID: Int, requestID: String, capabilityID: String, asrTaskID: String? = nil,
                asrProviderID: String? = nil, asrProviderRevision: Int? = nil, replacingUnknownTaskID: String? = nil) {
        self.episodeID = episodeID; self.requestID = requestID; self.capabilityID = capabilityID
        self.asrTaskID = asrTaskID; self.asrProviderID = asrProviderID; self.asrProviderRevision = asrProviderRevision
        self.replacingUnknownTaskID = replacingUnknownTaskID
    }
}

public struct EpisodeProcessingSnapshot: Codable, Sendable {
    public let request: EpisodeProcessingRequest
    public let status: String
    public let errorCode: String?
    public init(request: EpisodeProcessingRequest, status: String, errorCode: String? = nil) {
        self.request = request; self.status = status; self.errorCode = errorCode
    }
    public var finished: Bool { ["SUCCEEDED", "FAILED", "RESULT_UNKNOWN", "PAUSED"].contains(status) }
}

public enum EpisodeProcessingError: Error { case invalidInput, conflict, busy, modelChanged }

extension LibraryDatabase {
    func migrateEpisodeProcessing() throws {
        try execute("""
            CREATE TABLE IF NOT EXISTS episode_processing_jobs(
                id TEXT PRIMARY KEY, episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
                request_json TEXT NOT NULL, status TEXT NOT NULL
                    CHECK(status IN ('QUEUED','TRANSCRIBING','GENERATING','SUCCEEDED','FAILED','RESULT_UNKNOWN','PAUSED')),
                error_code TEXT, source_task_id TEXT, source_generation INTEGER NOT NULL,
                created_at REAL NOT NULL, updated_at REAL NOT NULL
            )
            """)
        try execute("PRAGMA user_version=44")
    }

    func processingJob(id: String) throws -> EpisodeProcessingSnapshot? {
        guard let row = try query("SELECT request_json,status,error_code FROM episode_processing_jobs WHERE id=?", [id]).first,
              let json = row[0], let status = row[1] else { return nil }
        return .init(request: try JSONDecoder().decode(EpisodeProcessingRequest.self, from: Data(json.utf8)), status: status, errorCode: row[2])
    }

    func reserveProcessingJob(_ request: EpisodeProcessingRequest) throws -> EpisodeProcessingSnapshot {
        guard request.episodeID > 0, UUID(uuidString: request.requestID)?.uuidString == request.requestID,
              !request.capabilityID.isEmpty,
              request.asrTaskID == nil || UUID(uuidString: request.asrTaskID!)?.uuidString == request.asrTaskID,
              (request.asrProviderID == nil) == (request.asrProviderRevision == nil),
              request.asrProviderID == nil || (request.asrTaskID != nil && (request.asrProviderRevision ?? 0) > 0)
        else { throw EpisodeProcessingError.invalidInput }
        if let existing = try processingJob(id: request.requestID) {
            guard existing.request == request else { throw EpisodeProcessingError.conflict }
            return existing
        }
        try transaction {
            guard try pendingProcessingJobs().isEmpty else { throw EpisodeProcessingError.busy }
            do { _ = try requireActiveResponsesCapability(id: request.capabilityID) }
            catch { throw EpisodeProcessingError.modelChanged }
            guard try episode(id: request.episodeID) != nil else { throw EpisodeProcessingError.invalidInput }
            if let id = request.asrTaskID {
                if let asr = try asrTask(id: id) {
                    guard asr.episodeID == request.episodeID else { throw EpisodeProcessingError.conflict }
                } else if request.asrProviderID == nil { throw EpisodeProcessingError.invalidInput }
            } else if try transcript(episodeID: request.episodeID) == nil { throw AIContentError.transcriptRequired }
            let json = String(decoding: try JSONEncoder().encode(request), as: UTF8.self)
            let now = String(Date().timeIntervalSince1970)
            let source = try transcript(episodeID: request.episodeID)
            let generation = try aiGeneration(episodeID: request.episodeID)
            try execute("INSERT INTO episode_processing_jobs(id,episode_id,request_json,status,source_task_id,source_generation,created_at,updated_at) VALUES(?,?,?,'QUEUED',?,?,?,?)",
                        [request.requestID,String(request.episodeID),json,source?.taskID,String(generation),now,now])
        }
        return try processingJob(id: request.requestID)!
    }

    func updateProcessingJob(_ id: String, status: String, error: String? = nil) throws {
        try execute("UPDATE episode_processing_jobs SET status=?,error_code=?,updated_at=? WHERE id=?",
                    [status,error,String(Date().timeIntervalSince1970),id])
    }

    func requireProcessingSource(_ request: EpisodeProcessingRequest) throws {
        if let id = request.asrTaskID {
            guard try transcript(episodeID: request.episodeID)?.taskID == id else { throw AIContentError.staleAttempt }
        } else if try aiBundleAttempt(id: request.requestID) == nil {
            guard let row = try query("SELECT source_task_id,source_generation FROM episode_processing_jobs WHERE id=?", [request.requestID]).first,
                  row[0] == (try transcript(episodeID: request.episodeID)?.taskID),
                  row[1] == String(try aiGeneration(episodeID: request.episodeID)) else { throw AIContentError.staleAttempt }
        }
    }

    func pendingProcessingJobs() throws -> [EpisodeProcessingSnapshot] {
        try query("SELECT id FROM episode_processing_jobs WHERE status IN ('QUEUED','TRANSCRIBING','GENERATING') ORDER BY created_at,id")
            .compactMap { try $0[0].flatMap { try processingJob(id: $0) } }
    }

    /// Jobs paused only because the OS execution grant ended. Foreground recovery
    /// may resume them without a new user action or a new system grant.
    func resumablePausedProcessingJobs() throws -> [EpisodeProcessingSnapshot] {
        try query("""
            SELECT id FROM episode_processing_jobs
            WHERE status='PAUSED' AND error_code='EXECUTION_EXPIRED'
            ORDER BY created_at,id
            """).compactMap { try $0[0].flatMap { try processingJob(id: $0) } }
    }
}
