import CryptoKit
import Foundation

/// An independent transcript projection, not an AI bundle field. Deleting AI
/// retains this transcript; deleting/replacing its canonical ASR cascades it away.
struct CorrectedTranscript {
    let id: String
    let sha256: String
    let auditJSON: String
}

extension LibraryDatabase {
    func migrateTranscriptCleanup() throws {
        try execute("""
            CREATE TABLE IF NOT EXISTS transcript_corrected(
                episode_id INTEGER PRIMARY KEY REFERENCES transcript_assets(episode_id) ON DELETE CASCADE,
                id TEXT NOT NULL UNIQUE, source_task_id TEXT NOT NULL, source_revision INTEGER NOT NULL,
                source_sha256 TEXT NOT NULL, output_sha256 TEXT NOT NULL, audit_json TEXT NOT NULL,
                provider_id TEXT NOT NULL, model TEXT NOT NULL, prompt_version TEXT NOT NULL, published_at REAL NOT NULL
            )
            """)
        try execute("""
            CREATE TABLE IF NOT EXISTS transcript_corrected_segments(
                episode_id INTEGER NOT NULL REFERENCES transcript_corrected(episode_id) ON DELETE CASCADE,
                source_index INTEGER NOT NULL, text TEXT NOT NULL, PRIMARY KEY(episode_id,source_index)
            )
            """)
        try execute("PRAGMA user_version=22")
    }

    func correctedTranscript(episodeID: Int) throws -> CorrectedTranscript? {
        guard let row = try query("""
            SELECT c.id,c.output_sha256,c.audit_json FROM transcript_corrected c
            JOIN transcript_assets a ON a.episode_id=c.episode_id AND a.task_id=c.source_task_id
                AND a.revision=c.source_revision AND a.raw_sha256=c.source_sha256 WHERE c.episode_id=?
            """, [String(episodeID)]).first, let id = row[0], let hash = row[1], let audit = row[2] else { return nil }
        return .init(id: id, sha256: hash, auditJSON: audit)
    }

    func displayTranscript(episodeID: Int) throws -> TranscriptSummary? {
        var result: TranscriptSummary?
        try transaction {
            guard var source = try transcript(episodeID: episodeID) else { return }
            let corrected = try correctedTranscript(episodeID: episodeID)
            source.projectionID = corrected?.id
            result = try timedReadingSummary(source, corrected: corrected)
        }
        return result
    }

    func correctedTranscriptSegments(episodeID: Int, taskID: String, projectionID: String, offset: Int, limit: Int) throws -> [TranscriptSegment] {
        var result: [TranscriptSegment] = []
        try transaction {
            guard try correctedTranscript(episodeID: episodeID)?.id == projectionID else { throw ASRStorageError.staleTask }
            let original = try transcriptSegments(episodeID: episodeID, taskID: taskID, offset: offset, limit: limit)
            let texts = try query("SELECT source_index,text FROM transcript_corrected_segments WHERE episode_id=? AND source_index>=? ORDER BY source_index LIMIT ?",
                                  [String(episodeID), String(offset), String(limit)])
            guard texts.count == original.count else { throw LibraryDatabaseError.invalidInput }
            result = try zip(original, texts).map { segment, row in
                guard row[0].flatMap(Int.init) == segment.index, let text = row[1] else { throw LibraryDatabaseError.invalidInput }
                // Timing/speaker stay canonical: a text LLM cannot invent word timestamps.
                return .init(index: segment.index, start: segment.start, end: segment.end, text: text, speaker: segment.speaker)
            }
        }
        return result
    }

    func publishTranscriptCleanup(_ result: TranscriptCleanupGeneration.Result, attempt: AIBundleAttempt, input: KnowledgeEpisodeInput) throws {
        try transaction {
            try requireKnowledgeInput(input, attempt: attempt)
            try requireKnowledgeInput(knowledgeEpisodeInput(for: attempt), attempt: attempt)
            if let saved = try correctedTranscript(episodeID: attempt.episodeID) {
                guard saved.id == attempt.id, saved.sha256 == result.sha256 else { throw AIContentError.staleAttempt }
                return
            }
            guard result.segments.count == input.source.segmentCount,
                  result.segments.enumerated().allSatisfy({ $0.element["segment_id"] as? String == String($0.offset) }) else { throw KnowledgeStageError.invalidOutput }
            let p = attempt.input.provenance, source = input.source
            try execute("INSERT INTO transcript_corrected(episode_id,id,source_task_id,source_revision,source_sha256,output_sha256,audit_json,provider_id,model,prompt_version,published_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                [String(attempt.episodeID), attempt.id, source.taskID, String(source.revision), source.rawSHA256,
                 result.sha256, result.auditJSON, p.providerID, p.model, result.promptVersion, String(Date().timeIntervalSince1970)])
            for (index, segment) in result.segments.enumerated() {
                guard let text = segment["corrected_text"] as? String, !text.isEmpty else { throw KnowledgeStageError.invalidOutput }
                try execute("INSERT INTO transcript_corrected_segments(episode_id,source_index,text) VALUES(?,?,?)", [String(attempt.episodeID), String(index), text])
            }
        }
    }
}
