import Foundation

/// Library is an explicit local membership scope, never the public catalogue.
enum TranscriptSearchScope { case episode(Int), library }
struct TranscriptSearchHit: Codable {
    let unitID: Int
    let podcastID: Int
    let source: TranscriptSummary
    let citation: EpisodeAnswerCitation
    let score: Double
}
struct TranscriptSearchResult {
    let id: String
    let hits: [TranscriptSearchHit]
    let candidateCount: Int
}

extension LibraryDatabase {
    func migrateTranscriptSearch() throws {
        try execute("""
            CREATE TABLE IF NOT EXISTS transcript_search_sources(
                episode_id INTEGER PRIMARY KEY REFERENCES transcript_assets(episode_id) ON DELETE CASCADE,
                source_json TEXT NOT NULL, version TEXT NOT NULL
            )
            """)
        try execute("""
            CREATE TABLE IF NOT EXISTS transcript_search_units(
                id INTEGER PRIMARY KEY, episode_id INTEGER NOT NULL REFERENCES transcript_search_sources(episode_id) ON DELETE CASCADE,
                position INTEGER NOT NULL, citation_json TEXT NOT NULL, UNIQUE(episode_id,position)
            )
            """)
        try execute("CREATE VIRTUAL TABLE IF NOT EXISTS transcript_search_fts USING fts5(tokens, tokenize='ascii')")
        try execute("""
            CREATE TRIGGER IF NOT EXISTS transcript_search_unit_delete AFTER DELETE ON transcript_search_units BEGIN
                DELETE FROM transcript_search_fts WHERE rowid=OLD.id;
            END
            """)
        for operation in ["INSERT", "DELETE", "UPDATE"] {
            let row = operation == "DELETE" ? "OLD" : "NEW"
            try execute("""
                CREATE TRIGGER IF NOT EXISTS transcript_search_corrected_\(operation.lowercased())
                AFTER \(operation) ON transcript_corrected BEGIN
                    DELETE FROM transcript_search_sources WHERE episode_id=\(row).episode_id;
                END
                """)
        }
        try execute("""
            CREATE TRIGGER IF NOT EXISTS transcript_search_episode_metadata AFTER UPDATE OF title ON episodes BEGIN
                DELETE FROM transcript_search_sources WHERE episode_id=NEW.id;
            END
            """)
        try execute("""
            CREATE TRIGGER IF NOT EXISTS transcript_search_podcast_metadata AFTER UPDATE OF title,artwork_url ON podcasts BEGIN
                DELETE FROM transcript_search_sources WHERE episode_id IN (SELECT id FROM episodes WHERE podcast_id=NEW.id);
            END
            """)
        try execute("""
            CREATE TABLE IF NOT EXISTS transcript_retrieval_runs(
                id TEXT PRIMARY KEY, scope TEXT NOT NULL CHECK(scope IN ('episode','library')), episode_id INTEGER,
                query TEXT NOT NULL, version TEXT NOT NULL, candidates_json TEXT NOT NULL, selected_ids_json TEXT NOT NULL,
                created_at REAL NOT NULL
            )
            """)
        if try !query("PRAGMA table_info(episode_answer_runs)").contains(where: { $0[1] == "retrieval_run_id" }) {
            try execute("ALTER TABLE episode_answer_runs ADD COLUMN retrieval_run_id TEXT REFERENCES transcript_retrieval_runs(id)")
        }
        try execute("PRAGMA user_version=25")
    }

    /// Lazy, atomic, rebuildable index. No model/network call and no second DB connection.
    private func synchronizeTranscriptSearch(episodeID: Int) throws {
        guard let source = try displayTranscript(episodeID: episodeID),
              let episode = try episode(id: episodeID) else { return }
        let encoder = JSONEncoder(); encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        let sourceJSON = String(decoding: try encoder.encode(source), as: UTF8.self)
        if try query("SELECT source_json,version FROM transcript_search_sources WHERE episode_id=?", [String(episodeID)]).first == [sourceJSON, TranscriptSearchText.version] { return }
        let segments = try episodeTranscriptSegments(source: source)
        let citations = TranscriptSearchWindows.citations(episodeID: episodeID, title: episode.title,
            podcast: episode.podcastTitle, image: episode.podcastArtworkUrl,
            layer: source.sourceKind == "transcript_raw" || source.projectionID == nil ? "raw" : "corrected", segments: segments)
        try execute("DELETE FROM transcript_search_sources WHERE episode_id=?", [String(episodeID)])
        try execute("INSERT INTO transcript_search_sources(episode_id,source_json,version) VALUES(?,?,?)",
                    [String(episodeID),sourceJSON,TranscriptSearchText.version])
        for (position, citation) in citations.enumerated() {
            try execute("INSERT INTO transcript_search_units(episode_id,position,citation_json) VALUES(?,?,?)",
                        [String(episodeID),String(position),String(decoding: try encoder.encode(citation), as: UTF8.self)])
            try execute("INSERT INTO transcript_search_fts(rowid,tokens) VALUES(last_insert_rowid(),?)", [TranscriptSearchText.tokens(citation.text)])
        }
    }

    func retrieveTranscript(question: String, scope: TranscriptSearchScope, limit: Int = 6) throws -> TranscriptSearchResult {
        guard (2...500).contains(question.unicodeScalars.count), (1...20).contains(limit) else { throw EpisodeAnswerError.invalidInput }
        var result: TranscriptSearchResult!
        try transaction {
            let episodeID: Int?, scopeName: String, scopeClause: String
            switch scope {
            case .episode(let id):
                guard id > 0 else { throw EpisodeAnswerError.invalidInput }
                episodeID = id; scopeName = "episode"; scopeClause = " AND u.episode_id=?"
            case .library:
                episodeID = nil; scopeName = "library"; scopeClause = " AND state.in_library=1"
            }
            let ids: [Int]
            if let episodeID { ids = [episodeID] }
            else {
                ids = try query("SELECT a.episode_id FROM transcript_assets a JOIN episode_user_state s ON s.episode_id=a.episode_id WHERE s.in_library=1 ORDER BY a.episode_id").compactMap { $0[0].flatMap(Int.init) }
            }
            for id in ids { try synchronizeTranscriptSearch(episodeID: id) }
            var candidates: [TranscriptSearchHit] = []
            if let match = TranscriptSearchText.match(question) {
                var values: [String?] = [match]
                if let episodeID { values.append(String(episodeID)) }
                let rows = try query("""
                    SELECT u.id,e.podcast_id,s.source_json,u.citation_json,bm25(transcript_search_fts)
                    FROM transcript_search_fts
                    JOIN transcript_search_units u ON u.id=transcript_search_fts.rowid
                    JOIN transcript_search_sources s ON s.episode_id=u.episode_id
                    JOIN episodes e ON e.id=u.episode_id
                    JOIN episode_user_state state ON state.episode_id=e.id
                    WHERE transcript_search_fts MATCH ? \(scopeClause)
                    ORDER BY bm25(transcript_search_fts),u.episode_id,u.position LIMIT 80
                    """, values)
                candidates = try rows.map { row in
                    guard let id = row[0].flatMap(Int.init), let podcastID = row[1].flatMap(Int.init),
                          let source = row[2], let citation = row[3], let score = row[4].flatMap(Double.init) else { throw LibraryDatabaseError.invalidInput }
                    return .init(unitID: id, podcastID: podcastID,
                        source: try JSONDecoder().decode(TranscriptSummary.self, from: Data(source.utf8)),
                        citation: try JSONDecoder().decode(EpisodeAnswerCitation.self, from: Data(citation.utf8)), score: -score)
                }
            }
            // Single lexical ranking needs no synthetic RRF or pretend semantic scores.
            // Library diversity follows the existing two-per-episode/three-per-podcast caps.
            var selected: [TranscriptSearchHit] = [], episodes: [Int: Int] = [:], podcasts: [Int: Int] = [:]
            for hit in candidates {
                if episodeID == nil && (episodes[hit.citation.episode_id, default: 0] >= 2 || podcasts[hit.podcastID, default: 0] >= 3) { continue }
                selected.append(hit)
                episodes[hit.citation.episode_id, default: 0] += 1; podcasts[hit.podcastID, default: 0] += 1
                if selected.count == limit { break }
            }
            let id = UUID().uuidString, encoder = JSONEncoder()
            try execute("INSERT INTO transcript_retrieval_runs(id,scope,episode_id,query,version,candidates_json,selected_ids_json,created_at) VALUES(?,?,?,?,?,?,?,?)",
                [id,scopeName,episodeID.map(String.init),question,TranscriptSearchText.version,
                 String(decoding: try encoder.encode(candidates), as: UTF8.self),
                 String(decoding: try encoder.encode(selected.map(\.unitID)), as: UTF8.self),String(Date().timeIntervalSince1970)])
            result = .init(id: id, hits: selected, candidateCount: candidates.count)
        }
        return result
    }
}
