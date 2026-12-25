import Foundation

extension LibraryDatabase {
    /// Explicit AI start only. Earlier builds persisted provider turns instead
    /// of Web's word-derived sentences. Rebuild only this derived index, before
    /// reserving a new attempt; never touch raw response bytes or published work.
    func repairUnprocessedTranscriptSentences(episodeID: Int) throws {
        try transaction {
            let id = String(episodeID)
            guard try correctedTranscript(episodeID: episodeID) == nil,
                  try currentAIBundle(episodeID: episodeID) == nil,
                  try query("SELECT id FROM ai_bundle_attempts WHERE episode_id=? AND status='PENDING'", [id]).isEmpty,
                  let row = try query("SELECT task_id,raw_json FROM transcript_assets WHERE episode_id=?", [id]).first,
                  let taskID = row[0], let raw = row[1], let task = try asrTask(id: taskID) else { return }
            guard let payload = try JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any],
                  let words = payload["words"] as? [Any], !words.isEmpty else { return }
            let result: ASRTranscriptResult
            switch task.provider.provider {
            case .assemblyAI: result = try ASRResponseParser.assemblyAI(Data(raw.utf8))
            case .elevenLabs: result = try ASRResponseParser.elevenLabs(Data(raw.utf8))
            case .openAICompatible: return
            }
            _ = try result.validate()
            guard !result.spans.isEmpty else { return }
            let existing = try query("SELECT start,end,text,speaker FROM transcript_segments WHERE episode_id=? ORDER BY source_index", [id])
            let projected = result.spans.map { [String($0.start), String($0.end), $0.text, $0.speaker] }
            let same = existing.count == result.spans.count && zip(existing, result.spans).allSatisfy { row, span in
                row[0].flatMap(Double.init) == span.start && row[1].flatMap(Double.init) == span.end && row[2] == span.text && row[3] == span.speaker
            }
            guard !same else { return }
            // Asset identity/revision/raw JSON/hash are unchanged. Historical
            // failed attempts keep their old fingerprint; no active task can race.
            try execute("DELETE FROM transcript_segments WHERE episode_id=?", [id])
            for (index, row) in projected.enumerated() {
                try execute("INSERT INTO transcript_segments(episode_id,source_index,start,end,text,speaker) VALUES(?,?,?,?,?,?)", [id, String(index)] + row)
            }
        }
    }
}
