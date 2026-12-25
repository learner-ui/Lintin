import Foundation

public enum ASRTaskStatus: String, Codable, Sendable {
    case pending = "PENDING", submitting = "SUBMITTING", waitingRemote = "WAITING_REMOTE"
    case completed = "COMPLETED", failed = "FAILED", cancelled = "CANCELLED"
    var active: Bool { [.pending, .submitting, .waitingRemote].contains(self) }
}

public enum ASRFailureCode: String, Codable, Sendable {
    case submissionUnknown = "SUBMISSION_OUTCOME_UNKNOWN", remoteFailed = "REMOTE_FAILED"
    case invalidResult = "INVALID_RESULT", providerUnavailable = "PROVIDER_UNAVAILABLE"
    case requestRejected = "REQUEST_REJECTED", storageFailed = "STORAGE_FAILED"
    case authenticationFailed = "AUTHENTICATION_FAILED", quotaExceeded = "QUOTA_EXCEEDED"
    case rateLimited = "RATE_LIMITED", mediaPreparationFailed = "MEDIA_PREPARATION_FAILED"
}

public enum ASRStorageError: Error { case confirmationRequired, conflict, staleTask, invalidResult, unsupportedSource }

/// Native-only task input. Do not expose the media URL or request configuration as a UI status DTO.
struct ASRTask: Equatable, Sendable {
    let id: String
    let episodeID: Int
    let provider: ProviderConfiguration
    let providerRevision: Int
    let sourceURL: String
    let transcriptRevision: Int
    let status: ASRTaskStatus
    let remoteTaskID: String?
    let error: ASRFailureCode?
}

extension LibraryDatabase {
    func latestASRTask(episodeID: Int) throws -> ASRTask? {
        try asrTaskRows(query("SELECT id,episode_id,provider_json,provider_revision,source_url,transcript_revision,status,remote_task_id,error_code FROM asr_tasks WHERE episode_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1", [String(episodeID)])).first
    }

    func recordASRPollIssue(id: String, code: ASRFailureCode?) throws {
        try transaction {
            guard try requireCurrentASR(id: id).status == .waitingRemote else { throw ASRStorageError.staleTask }
            try execute("UPDATE asr_tasks SET error_code=?,updated_at=? WHERE id=?", [code?.rawValue,String(Date().timeIntervalSince1970),id])
        }
    }

    func asrTask(id: String) throws -> ASRTask? {
        try asrTaskRows(query("SELECT id,episode_id,provider_json,provider_revision,source_url,transcript_revision,status,remote_task_id,error_code FROM asr_tasks WHERE id=?", [id])).first
    }

    func activeASRTasks() throws -> [ASRTask] {
        try asrTaskRows(query("SELECT id,episode_id,provider_json,provider_revision,source_url,transcript_revision,status,remote_task_id,error_code FROM asr_tasks WHERE status IN ('PENDING','SUBMITTING','WAITING_REMOTE') ORDER BY created_at,id"))
    }

    private func asrTaskRows(_ rows: [[String?]]) throws -> [ASRTask] {
        try rows.map { row in
            guard let id = row[0], UUID(uuidString: id) != nil, let episode = row[1].flatMap(Int.init),
                  let json = row[2]?.data(using: .utf8), let revision = row[3].flatMap(Int.init),
                  let source = row[4], let contentRevision = row[5].flatMap(Int.init),
                  let status = row[6].flatMap(ASRTaskStatus.init), revision > 0, contentRevision >= 0 else {
                throw LibraryDatabaseError.invalidInput
            }
            let config = try JSONDecoder().decode(ProviderConfiguration.self, from: json).validated()
            // An enclosure URL, or an imported recording's attempt (never a path).
            if source.hasPrefix(ASRTask.importedSourcePrefix) {
                let attempt = String(source.dropFirst(ASRTask.importedSourcePrefix.count))
                guard UUID(uuidString: attempt)?.uuidString == attempt else { throw LibraryDatabaseError.invalidInput }
            } else { try Self.validateRemoteURL(source) }
            guard config.scope == .asr, row[8] == nil || ASRFailureCode(rawValue: row[8]!) != nil else {
                throw LibraryDatabaseError.invalidInput
            }
            return ASRTask(id: id, episodeID: episode, provider: config, providerRevision: revision,
                sourceURL: source, transcriptRevision: contentRevision, status: status,
                remoteTaskID: row[7], error: row[8].flatMap(ASRFailureCode.init))
        }
    }

    /// The same confirmed request UUID is idempotent. A terminal attempt is never reset or resubmitted.
    func reserveASR(id: String, episodeID: Int, provider: ProviderConfiguration,
                    providerRevision: Int, confirmed: Bool) throws -> ASRTask {
        guard confirmed else { throw ASRStorageError.confirmationRequired }
        guard UUID(uuidString: id)?.uuidString == id, episodeID > 0 else { throw ASRStorageError.conflict }
        let config = try provider.validated()
        try transaction {
            if let previous = try asrTask(id: id) {
                guard previous.episodeID == episodeID, previous.provider == config,
                      previous.providerRevision == providerRevision else { throw ASRStorageError.conflict }
                return
            }
            guard config.scope == .asr, config.enabled,
                  let stored = try providerRecords().first(where: { $0.configuration.id == config.id }),
                  stored.revision == providerRevision, stored.configuration == config, stored.account != nil,
                  !(try activeASRTasks()).contains(where: { $0.episodeID == episodeID }) else {
                throw ASRStorageError.conflict
            }
            let source = try asrSourceSnapshot(episodeID: episodeID, provider: config.provider)
            try execute("INSERT OR IGNORE INTO episode_content_state(episode_id) VALUES(?)", [String(episodeID)])
            let revision = try transcriptRevision(episodeID: episodeID)
            let json = String(decoding: try JSONEncoder().encode(config), as: UTF8.self)
            let now = String(Date().timeIntervalSince1970)
            try execute("""
                INSERT INTO asr_tasks(id,episode_id,provider_json,provider_revision,source_url,transcript_revision,status,created_at,updated_at)
                VALUES(?,?,?,?,?,?,'PENDING',?,?)
                """, [id,String(episodeID),json,String(providerRevision),source,String(revision),now,now])
        }
        return try asrTask(id: id)!
    }

    /// Commit before sending any paid request. After a crash this state is outcome-unknown, not retryable.
    func beginASRSubmission(id: String) throws -> ASRTask {
        try transitionASR(id: id, from: [.pending], to: .submitting)
        return try asrTask(id: id)!
    }

    func recordASRRemoteID(id: String, remoteID: String) throws {
        guard !remoteID.isEmpty, remoteID.utf8.count <= 512,
              !remoteID.unicodeScalars.contains(where: CharacterSet.whitespacesAndNewlines.contains),
              !remoteID.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains) else {
            throw ASRStorageError.invalidResult
        }
        try transaction {
            let task = try requireCurrentASR(id: id)
            if task.status == .waitingRemote && task.remoteTaskID == remoteID { return }
            guard task.status == .submitting else { throw ASRStorageError.staleTask }
            try execute("UPDATE asr_tasks SET status='WAITING_REMOTE',remote_task_id=?,updated_at=? WHERE id=?",
                [remoteID,String(Date().timeIntervalSince1970),id])
        }
    }

    func failASR(id: String, code: ASRFailureCode) throws {
        try transitionASR(id: id, from: [.pending, .submitting, .waitingRemote], to: .failed, error: code)
    }

    func cancelASR(id: String) throws {
        try transitionASR(id: id, from: [.pending, .submitting, .waitingRemote], to: .cancelled)
    }

    /// Call once on process startup, before launching workers. Never during a live submission.
    func recoverInterruptedASRSubmissions() throws {
        try execute("UPDATE asr_tasks SET status='FAILED',error_code='SUBMISSION_OUTCOME_UNKNOWN',updated_at=? WHERE status='SUBMITTING'",
            [String(Date().timeIntervalSince1970)])
    }

    func transcriptRevision(episodeID: Int) throws -> Int {
        guard let row = try query("SELECT transcript_revision FROM episode_content_state WHERE episode_id=?", [String(episodeID)]).first,
              let value = row[0].flatMap(Int.init) else { throw LibraryDatabaseError.invalidInput }
        return value
    }

    func requireCurrentASR(id: String) throws -> ASRTask {
        guard let task = try asrTask(id: id), task.status.active,
              try transcriptRevision(episodeID: task.episodeID) == task.transcriptRevision else {
            throw ASRStorageError.staleTask
        }
        return task
    }

    private func transitionASR(id: String, from: [ASRTaskStatus], to: ASRTaskStatus, error: ASRFailureCode? = nil) throws {
        try transaction {
            let task = try requireCurrentASR(id: id)
            guard from.contains(task.status) else { throw ASRStorageError.staleTask }
            try execute("UPDATE asr_tasks SET status=?,error_code=?,updated_at=? WHERE id=?",
                [to.rawValue,error?.rawValue,String(Date().timeIntervalSince1970),id])
        }
    }
}
