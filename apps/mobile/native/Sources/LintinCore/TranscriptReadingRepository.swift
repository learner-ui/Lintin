import Foundation
import CryptoKit

extension LibraryDatabase {
    func migrateTranscriptReading() throws {
        try execute("""
            CREATE TABLE IF NOT EXISTS transcript_reading_projections(
                episode_id INTEGER PRIMARY KEY REFERENCES transcript_assets(episode_id) ON DELETE CASCADE,
                id TEXT NOT NULL UNIQUE, status TEXT NOT NULL, issue TEXT, segment_count INTEGER NOT NULL)
            """)
        try execute("""
            CREATE TABLE IF NOT EXISTS transcript_reading_segments(
                episode_id INTEGER NOT NULL REFERENCES transcript_reading_projections(episode_id) ON DELETE CASCADE,
                display_index INTEGER NOT NULL, source_index INTEGER NOT NULL,
                start REAL NOT NULL,end REAL NOT NULL,text TEXT NOT NULL,speaker TEXT,
                PRIMARY KEY(episode_id,display_index))
            """)
        try execute("PRAGMA user_version=40")
    }

    /// Materialize a separate, rebuildable reading index. Canonical IDs remain
    /// owned by transcript_segments, so saved AI evidence and raw bytes stay valid.
    func timedReadingSummary(_ original: TranscriptSummary, corrected: CorrectedTranscript?) throws -> TranscriptSummary {
        let eid = String(original.episodeID)
        // Inspect displayed punctuation too: a short raw turn may become several
        // sentences after faithful cleanup. Never rewrite canonical source IDs.
        let text = "COALESCE(c.text,s.text)"
        let punctuationCount = ".!?。！？".map { "length(\(text))-length(replace(\(text),'\($0)',''))" }.joined(separator: "+")
        guard try query("SELECT 1 FROM transcript_segments s LEFT JOIN transcript_corrected_segments c ON c.episode_id=s.episode_id AND c.source_index=s.source_index WHERE s.episode_id=? AND (s.end-s.start>12 OR length(\(text))>32 OR (\(punctuationCount))>1) LIMIT 1", [eid]).first != nil else { return original }
        let fingerprint = [TranscriptTimingProjection.version, eid, original.taskID, String(original.revision), original.rawSHA256,
                           corrected?.id ?? "raw", corrected?.sha256 ?? "raw", String(original.segmentCount)].joined(separator: ":")
        var bytes = Array(SHA256.hash(data: Data(fingerprint.utf8)).prefix(16))
        bytes[6] = (bytes[6] & 0x0f) | 0x80; bytes[8] = (bytes[8] & 0x3f) | 0x80
        let id = UUID(uuid: (bytes[0],bytes[1],bytes[2],bytes[3],bytes[4],bytes[5],bytes[6],bytes[7],bytes[8],bytes[9],bytes[10],bytes[11],bytes[12],bytes[13],bytes[14],bytes[15])).uuidString
        if try query("SELECT id FROM transcript_reading_projections WHERE episode_id=?", [eid]).first?[0] != id {
            var canonical: [TranscriptSegment] = []
            for offset in stride(from: 0, to: original.segmentCount, by: 500) {
                canonical += try transcriptSegments(episodeID: original.episodeID, taskID: original.taskID, offset: offset, limit: 500)
            }
            var display: [String]?
            if corrected != nil {
                display = try query("SELECT text FROM transcript_corrected_segments WHERE episode_id=? ORDER BY source_index", [eid]).compactMap { $0[0] }
            }
            var rows: [TranscriptTimingProjection.Row] = [], issue: TranscriptTimingProjection.Issue?
            do {
                guard let raw = try query("SELECT raw_json FROM transcript_assets WHERE episode_id=?", [eid]).first?[0],
                      // Legacy provider metadata may be unreadable; the saved text
                      // remains usable and the projection records missingWordTimes.
                      let task = try? asrTask(id: original.taskID), task.episodeID == original.episodeID else {
                    throw TranscriptTimingProjection.Issue.missingWordTimes
                }
                rows = try TranscriptTimingProjection.build(raw: Data(raw.utf8), provider: task.provider.provider,
                    canonical: canonical, corrected: display)
            } catch let problem as TranscriptTimingProjection.Issue { issue = problem }
            let unchanged = issue == nil && rows.count == canonical.count && zip(rows, canonical.enumerated()).allSatisfy { row, source in
                row.start == source.element.start && row.end == source.element.end
                    && row.text == (display?[source.offset] ?? source.element.text) && row.speaker == source.element.speaker
            }
            try execute("DELETE FROM transcript_reading_projections WHERE episode_id=?", [eid])
            try execute("INSERT INTO transcript_reading_projections(episode_id,id,status,issue,segment_count) VALUES(?,?,?,?,?)",
                [eid,id,issue != nil ? "UNAVAILABLE" : unchanged ? "UNCHANGED" : "READY",issue?.rawValue,String(rows.count)])
            for (index, row) in rows.enumerated() {
                try execute("INSERT INTO transcript_reading_segments(episode_id,display_index,source_index,start,end,text,speaker) VALUES(?,?,?,?,?,?,?)",
                    [eid,String(index),String(row.sourceIndex),String(row.start),String(row.end),row.text,row.speaker])
            }
        }
        guard let row = try query("SELECT status,segment_count FROM transcript_reading_projections WHERE episode_id=? AND id=?", [eid,id]).first,
              let count = row[1].flatMap(Int.init) else { throw LibraryDatabaseError.invalidInput }
        var summary = original
        summary.sourceKind = corrected == nil ? "transcript_raw" : "transcript_corrected"
        if row[0] == "READY" {
            summary.projectionID = id; summary.segmentCount = count; summary.timingStatus = "word_timestamps"
        } else if row[0] != "UNCHANGED" { summary.timingStatus = "unavailable" }
        return summary
    }

    func readingTranscriptSegments(episodeID: Int, taskID: String, projectionID: String?, offset: Int, limit: Int) throws -> [TranscriptSegment] {
        guard offset >= 0, (1...500).contains(limit) else { throw LibraryDatabaseError.invalidInput }
        var result: [TranscriptSegment] = []
        try transaction {
            guard let source = try displayTranscript(episodeID: episodeID), source.taskID == taskID,
                  source.projectionID == projectionID else { throw ASRStorageError.staleTask }
            if source.timingStatus == "word_timestamps" {
                result = try query("SELECT display_index,start,end,text,speaker FROM transcript_reading_segments WHERE episode_id=? AND display_index>=? ORDER BY display_index LIMIT ?",
                    [String(episodeID),String(offset),String(limit)]).map { row in
                    guard let index = row[0].flatMap(Int.init), let start = row[1].flatMap(Double.init),
                          let end = row[2].flatMap(Double.init), let text = row[3] else { throw LibraryDatabaseError.invalidInput }
                    return .init(index: index, start: start, end: end, text: text, speaker: row[4])
                }
            } else if let projectionID {
                result = try correctedTranscriptSegments(episodeID: episodeID, taskID: taskID, projectionID: projectionID, offset: offset, limit: limit)
            } else { result = try transcriptSegments(episodeID: episodeID, taskID: taskID, offset: offset, limit: limit) }
        }
        return result
    }

    /// SRT remains raw ASR, but can use its real word clocks instead of an old
    /// provider turn. Never substitute corrected prose into a raw export.
    func rawReadingTranscriptSegments(episodeID: Int) throws -> [TranscriptSegment] {
        guard let source = try transcript(episodeID: episodeID) else { return [] }
        var canonical: [TranscriptSegment] = []
        for offset in stride(from: 0, to: source.segmentCount, by: 500) {
            canonical += try transcriptSegments(episodeID: episodeID, taskID: source.taskID, offset: offset, limit: 500)
        }
        guard TranscriptTimingProjection.needed(canonical),
              let raw = try query("SELECT raw_json FROM transcript_assets WHERE episode_id=?", [String(episodeID)]).first?[0],
              let task = try? asrTask(id: source.taskID) else { return canonical }
        do {
            return try TranscriptTimingProjection.build(raw: Data(raw.utf8), provider: task.provider.provider, canonical: canonical, corrected: nil)
                .enumerated().map { index, row in .init(index: index, start: row.start, end: row.end, text: row.text, speaker: row.speaker) }
        } catch is TranscriptTimingProjection.Issue { return canonical }
    }
}
