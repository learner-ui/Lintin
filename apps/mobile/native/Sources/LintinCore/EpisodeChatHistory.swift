import Foundation

public enum EpisodeChatHistoryError: Error { case invalidInput, missingEpisode, staleRevision }

public struct EpisodeChatSnapshot: Codable, Equatable, Sendable {
    public let revision: Int
    public let messagesJSON: String
}

/// Local history only: no provider, transcript or AI-bundle ownership.
public actor EpisodeChatHistoryService {
    private let database: LibraryDatabase

    public init(writer: NativeDatabaseWriter) throws {
        database = try LibraryDatabase(url: writer.url, writer: writer)
    }

    public func read(episodeID: Int) throws -> EpisodeChatSnapshot {
        try database.episodeChatHistory(episodeID: episodeID)
    }

    public func save(episodeID: Int, revision: Int, messagesJSON: String) throws -> EpisodeChatSnapshot {
        try database.saveEpisodeChatHistory(episodeID: episodeID, revision: revision, messagesJSON: messagesJSON)
    }
}

extension LibraryDatabase {
    func migrateEpisodeChatHistory() throws {
        try execute("""
            CREATE TABLE IF NOT EXISTS episode_chat_history(
                episode_id INTEGER PRIMARY KEY REFERENCES episodes(id) ON DELETE CASCADE,
                revision INTEGER NOT NULL DEFAULT 0 CHECK(revision >= 0),
                messages_json TEXT NOT NULL DEFAULT '[]'
            )
            """)
        try execute("PRAGMA user_version=23")
    }

    func episodeChatHistory(episodeID: Int) throws -> EpisodeChatSnapshot {
        guard episodeID > 0, try !query("SELECT id FROM episodes WHERE id=?", [String(episodeID)]).isEmpty else {
            throw EpisodeChatHistoryError.missingEpisode
        }
        guard let row = try query("SELECT revision,messages_json FROM episode_chat_history WHERE episode_id=?",
                                  [String(episodeID)]).first else { return .init(revision: 0, messagesJSON: "[]") }
        guard let revision = row[0].flatMap(Int.init), let json = row[1] else { throw EpisodeChatHistoryError.invalidInput }
        return .init(revision: revision, messagesJSON: json)
    }

    func saveEpisodeChatHistory(episodeID: Int, revision: Int, messagesJSON: String) throws -> EpisodeChatSnapshot {
        guard revision >= 0, revision < 9_007_199_254_740_991,
              let messages = try JSONSerialization.jsonObject(with: Data(messagesJSON.utf8)) as? [[String: Any]],
              messages.count <= 2000 else { throw EpisodeChatHistoryError.invalidInput }
        for message in messages {
            guard let id = message["id"] as? String, (1...100).contains(id.unicodeScalars.count),
                  let role = message["role"] as? String, ["user", "assistant"].contains(role),
                  let content = message["content"] as? String, content.unicodeScalars.count <= 100_000,
                  message["incomplete"] == nil || message["incomplete"] is Bool else {
                throw EpisodeChatHistoryError.invalidInput
            }
            if role == "assistant" {
                guard let result = message["result"] as? [String: Any], result["answer"] as? String == content,
                      let citations = (result["citations"] ?? []) as? [[String: Any]],
                      citations.allSatisfy({ $0["episode_id"] as? Int == episodeID }) else {
                    throw EpisodeChatHistoryError.invalidInput
                }
            }
        }
        try transaction {
            let current = try episodeChatHistory(episodeID: episodeID)
            guard current.revision == revision else { throw EpisodeChatHistoryError.staleRevision }
            try execute("INSERT OR IGNORE INTO episode_chat_history(episode_id) VALUES(?)", [String(episodeID)])
            try execute("UPDATE episode_chat_history SET revision=revision+1,messages_json=? WHERE episode_id=? AND revision=?",
                        [messagesJSON, String(episodeID), String(revision)])
            guard try query("SELECT changes()").first?[0] == "1" else { throw EpisodeChatHistoryError.staleRevision }
            if messages.isEmpty {
                try execute("UPDATE episode_chat_history SET epoch=epoch+1 WHERE episode_id=?", [String(episodeID)])
                try execute("UPDATE episode_answer_runs SET status='CANCELLED',safe_error='HISTORY_CLEARED',finished_at=? WHERE episode_id=? AND status IN ('PREPARING','IN_FLIGHT')",
                            [String(Date().timeIntervalSince1970), String(episodeID)])
                try execute("UPDATE episode_answer_runs SET result_json=NULL WHERE episode_id=?", [String(episodeID)])
            }
        }
        // Empty history is a revisioned tombstone, never a DELETE/reset to revision zero.
        return .init(revision: revision + 1, messagesJSON: messagesJSON)
    }
}
