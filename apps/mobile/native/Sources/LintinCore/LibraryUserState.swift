import Foundation

public enum LibraryStateError: Error { case staleRevision, knowledgeNotReady }
public enum LibraryStateField: String { case starred, completed, isRead, inLibrary }
public enum LibraryPartition: String { case all, inbox, updates, starred, completed, read, process, history, imports, uploads }

public struct LibraryUserState: Codable, Equatable {
    public let episodeID: Int
    public let starred: Bool
    public let completed: Bool
    public let isRead: Bool
    public let inLibrary: Bool
    public let inInbox: Bool
    public let revision: Int
}

extension LibraryDatabase {
    func migrateLibraryUserState() throws {
        try transaction {
            try execute("""
                CREATE TABLE episode_user_state(
                    episode_id INTEGER PRIMARY KEY REFERENCES episodes(id),
                    starred INTEGER NOT NULL DEFAULT 0 CHECK(starred IN (0,1)),
                    completed INTEGER NOT NULL DEFAULT 0 CHECK(completed IN (0,1)),
                    is_read INTEGER NOT NULL DEFAULT 0 CHECK(is_read IN (0,1)),
                    in_library INTEGER NOT NULL DEFAULT 1 CHECK(in_library IN (0,1)),
                    in_inbox INTEGER NOT NULL DEFAULT 0 CHECK(in_inbox IN (0,1)),
                    revision INTEGER NOT NULL DEFAULT 0 CHECK(revision >= 0)
                )
                """)
            try execute("""
                INSERT INTO episode_user_state(episode_id,in_inbox)
                SELECT e.id,p.subscribed FROM episodes e JOIN podcasts p ON p.id=e.podcast_id
                """)
            try execute("""
                CREATE TRIGGER episode_initial_user_state AFTER INSERT ON episodes BEGIN
                    INSERT INTO episode_user_state(episode_id,in_inbox)
                    SELECT NEW.id,subscribed FROM podcasts WHERE id=NEW.podcast_id;
                END
                """)
            try execute("PRAGMA user_version=11")
        }
    }

    public func libraryUserState(episodeID: Int) throws -> LibraryUserState {
        guard episodeID > 0, let row = try query("""
            SELECT starred,completed,is_read,in_library,in_inbox,revision
            FROM episode_user_state WHERE episode_id=?
            """, [String(episodeID)]).first, let revision = row[5].flatMap(Int.init) else {
            throw LibraryDatabaseError.invalidInput
        }
        return LibraryUserState(episodeID: episodeID, starred: row[0] == "1", completed: row[1] == "1",
            isRead: row[2] == "1", inLibrary: row[3] == "1", inInbox: row[4] == "1", revision: revision)
    }

    /// Explicit values plus revision prevent a late row action from overwriting newer state.
    public func setLibraryState(episodeID: Int, field: LibraryStateField, value: Bool,
                                expectedRevision: Int) throws -> LibraryUserState {
        guard expectedRevision >= 0 else { throw LibraryDatabaseError.invalidInput }
        try transaction {
            let current = try libraryUserState(episodeID: episodeID)
            guard current.revision == expectedRevision else { throw LibraryStateError.staleRevision }
            // Match the published workspace contract; raw ASR/audio alone is not reading readiness.
            if field == .isRead && value {
                guard try episode(id: episodeID)?.workspaceReady == true else {
                    throw LibraryStateError.knowledgeNotReady
                }
            }
            let column: String
            let previous: Bool
            switch field {
            case .starred: column = "starred"; previous = current.starred
            case .completed: column = "completed"; previous = current.completed
            case .isRead: column = "is_read"; previous = current.isRead
            case .inLibrary: column = "in_library"; previous = current.inLibrary
            }
            guard previous != value else { return }
            let clearInbox = (field == .completed && value) || (field == .inLibrary && !value)
            try execute("UPDATE episode_user_state SET \(column)=?,in_inbox=?,revision=revision+1 WHERE episode_id=?",
                        [value ? "1" : "0", clearInbox ? "0" : (current.inInbox ? "1" : "0"), String(episodeID)])
        }
        return try libraryUserState(episodeID: episodeID)
    }

    /// Membership change only. Never deletes audio, transcripts, episodes, queue or playback.
    public func dismissLibraryInbox() throws -> Int {
        var count = 0
        try transaction {
            let clause = Self.libraryPartitionClause(.inbox)
            let ids = try query("SELECT e.id FROM episodes e JOIN podcasts p ON p.id=e.podcast_id JOIN episode_user_state u ON u.episode_id=e.id WHERE \(clause)")
            count = ids.count
            for row in ids {
                try execute("UPDATE episode_user_state SET in_inbox=0,revision=revision+1 WHERE episode_id=?", [row[0]])
            }
        }
        return count
    }

    static func libraryPartitionClause(_ partition: LibraryPartition) -> String {
        let imported = "EXISTS(SELECT 1 FROM imported_audio i WHERE i.episode_id=e.id)"
        let ordinary = "u.in_library=1 AND NOT \(imported)"
        switch partition {
        case .all: return "u.in_library=1"
        case .uploads: return "u.in_library=1 AND \(imported)"
        case .inbox: return "\(ordinary) AND p.subscribed=1 AND u.in_inbox=1 AND u.completed=0"
        case .updates: return "\(ordinary) AND p.subscribed=1"
        case .starred: return "\(ordinary) AND u.starred=1"
        case .completed: return "\(ordinary) AND u.completed=1"
        case .read: return "\(ordinary) AND u.is_read=1"
        case .history: return "\(ordinary) AND EXISTS(SELECT 1 FROM playback h WHERE h.episode_id=e.id)"
        case .process: return "\(ordinary) AND EXISTS(SELECT 1 FROM asr_tasks a WHERE a.episode_id=e.id)"
        // Ordinary subscriptions and file uploads are not explicit URL imports.
        case .imports: return "\(ordinary) AND EXISTS(SELECT 1 FROM feed_import_episodes f WHERE f.episode_id=e.id)"
        }
    }
}
