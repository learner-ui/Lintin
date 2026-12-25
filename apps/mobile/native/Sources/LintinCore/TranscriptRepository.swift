import CryptoKit
import Foundation

public struct TranscriptSegment: Codable, Equatable, Sendable {
    public let index: Int
    public let start: Double
    public let end: Double
    public let text: String
    public let speaker: String?
}

struct ASRSpan: Equatable, Sendable {
    let start: Double
    let end: Double
    let text: String
    let speaker: String?
}

/// Constructed only by native ASR adapters from the exact response bytes, never by an LLM or JavaScript.
struct ASRTranscriptResult: Sendable {
    let rawResponse: Data
    let spans: [ASRSpan]
    let language: String?

    func validate() throws -> (raw: String, hash: String) {
        guard !rawResponse.isEmpty, rawResponse.count <= 32 * 1024 * 1024,
              let raw = String(data: rawResponse, encoding: .utf8), !raw.contains("\0"),
              (try? JSONSerialization.jsonObject(with: rawResponse)) is [String: Any],
              spans.count <= 200_000,
              language == nil || (language!.utf8.count <= 64 && !language!.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains)) else {
            throw ASRStorageError.invalidResult
        }
        var previous = 0.0
        var textBytes = 0
        for span in spans {
            textBytes += span.text.utf8.count
            guard span.start.isFinite, span.end.isFinite, span.start >= previous, span.end >= span.start,
                  span.end <= 7 * 24 * 3600, !span.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  !span.text.contains("\0"), textBytes <= 16 * 1024 * 1024,
                  span.speaker == nil || (span.speaker!.utf8.count <= 256 && !span.speaker!.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains)) else {
                throw ASRStorageError.invalidResult
            }
            previous = span.start
        }
        return (raw, SHA256.hash(data: rawResponse).map { String(format: "%02x", $0) }.joined())
    }
}

public struct TranscriptSummary: Codable, Equatable, Sendable {
    public let episodeID: Int
    public let taskID: String
    public let revision: Int
    public let rawSHA256: String
    public let language: String?
    public var segmentCount: Int
    public let contentBytes: Int
    public var projectionID: String? = nil
    public var sourceKind: String? = nil
    public var timingStatus: String? = nil
}

extension LibraryDatabase {
    func transcript(episodeID: Int) throws -> TranscriptSummary? {
        guard let row = try query("""
            SELECT task_id,revision,raw_sha256,language,
                (SELECT count(*) FROM transcript_segments WHERE episode_id=a.episode_id),
                length(CAST(raw_json AS BLOB)) + COALESCE((SELECT sum(length(CAST(text AS BLOB)) + COALESCE(length(CAST(speaker AS BLOB)),0)) FROM transcript_segments WHERE episode_id=a.episode_id),0)
            + COALESCE((SELECT length(CAST(audit_json AS BLOB)) FROM transcript_corrected WHERE episode_id=a.episode_id),0)
                + COALESCE((SELECT sum(length(CAST(text AS BLOB))) FROM transcript_corrected_segments WHERE episode_id=a.episode_id),0)
            FROM transcript_assets a WHERE episode_id=?
            """, [String(episodeID)]).first else { return nil }
        guard let task = row[0], let revision = row[1].flatMap(Int.init), let hash = row[2],
              let count = row[4].flatMap(Int.init), let bytes = row[5].flatMap(Int.init) else { throw LibraryDatabaseError.invalidInput }
        return TranscriptSummary(episodeID: episodeID, taskID: task, revision: revision, rawSHA256: hash,
            language: row[3], segmentCount: count, contentBytes: bytes)
    }

    /// Bounded native paging; the UI need not receive thousands of segments at once.
    func transcriptSegments(episodeID: Int, taskID: String, offset: Int = 0, limit: Int = 100) throws -> [TranscriptSegment] {
        guard offset >= 0, (1...500).contains(limit) else { throw LibraryDatabaseError.invalidInput }
        var result: [TranscriptSegment] = []
        try transaction {
            guard try transcript(episodeID: episodeID)?.taskID == taskID else { throw ASRStorageError.staleTask }
            result = try query("SELECT source_index,start,end,text,speaker FROM transcript_segments WHERE episode_id=? AND source_index>=? ORDER BY source_index LIMIT ?",
                [String(episodeID),String(offset),String(limit)]).map { row in
                guard let index = row[0].flatMap(Int.init), let start = row[1].flatMap(Double.init),
                      let end = row[2].flatMap(Double.init), let text = row[3] else { throw LibraryDatabaseError.invalidInput }
                return TranscriptSegment(index: index, start: start, end: end, text: text, speaker: row[4])
            }
        }
        return result
    }

    /// Raw bytes, canonical segments, generation and task completion commit together, or not at all.
    func publishASRTranscript(id: String, result: ASRTranscriptResult) throws -> TranscriptSummary {
        let validated = try result.validate()
        var episodeID = 0
        try transaction {
            if let completed = try asrTask(id: id), completed.status == .completed,
               let current = try transcript(episodeID: completed.episodeID), current.taskID == id,
               current.rawSHA256 == validated.hash {
                episodeID = completed.episodeID
                return // A duplicate delivery must not recreate or invalidate derived content.
            }
            let task = try requireCurrentASR(id: id)
            guard [.submitting, .waitingRemote].contains(task.status) else { throw ASRStorageError.staleTask }
            episodeID = task.episodeID
            let revision = task.transcriptRevision + 1
            // AI invalidation shares this transaction: any later insert failure restores both categories.
            try invalidateAIContent(episodeID: episodeID, retainCurrent: false)
            try execute("DELETE FROM transcript_assets WHERE episode_id=?", [String(episodeID)])
            try execute("INSERT INTO transcript_assets(episode_id,task_id,revision,raw_json,raw_sha256,language,created_at) VALUES(?,?,?,?,?,?,?)",
                [String(episodeID),id,String(revision),validated.raw,validated.hash,result.language,String(Date().timeIntervalSince1970)])
            for (index, span) in result.spans.enumerated() {
                try execute("INSERT INTO transcript_segments(episode_id,source_index,start,end,text,speaker) VALUES(?,?,?,?,?,?)",
                    [String(episodeID),String(index),String(span.start),String(span.end),span.text,span.speaker])
            }
            try execute("UPDATE episode_content_state SET transcript_revision=? WHERE episode_id=?", [String(revision),String(episodeID)])
            try execute("UPDATE asr_tasks SET status='COMPLETED',error_code=NULL,updated_at=? WHERE id=?", [String(Date().timeIntervalSince1970),id])
        }
        return try transcript(episodeID: episodeID)!
    }

    /// CAS protects newly generated content from a delete pressed against an older screen.
    func deleteTranscript(episodeID: Int, expectedRevision: Int, confirmed: Bool) throws {
        guard confirmed else { throw ASRStorageError.confirmationRequired }
        try transaction {
            guard try transcriptRevision(episodeID: episodeID) == expectedRevision else { throw ASRStorageError.conflict }
            // Manual deletion retains completed AI, but cancels staged work against the removed source.
            try invalidateAIContent(episodeID: episodeID, retainCurrent: true)
            try execute("DELETE FROM transcript_assets WHERE episode_id=?", [String(episodeID)])
            try execute("UPDATE episode_content_state SET transcript_revision=transcript_revision+1 WHERE episode_id=?", [String(episodeID)])
            try execute("UPDATE asr_tasks SET status='CANCELLED',updated_at=? WHERE episode_id=? AND status IN ('PENDING','SUBMITTING','WAITING_REMOTE')",
                [String(Date().timeIntervalSince1970),String(episodeID)])
        }
    }
}
