import Foundation

public enum SavedListKind: String, Codable, Sendable { case episodes, podcasts, clips }
public enum SavedListError: Error { case notFound, nameConflict, kindMismatch, staleMembers }

extension LibraryDatabase {
    public func savedListShareText(id: Int) throws -> String {
        var text = ""
        try transaction {
            let list = try savedList(id: id)
            var lines = [list.name]
            if let description = list.description, !description.isEmpty { lines.append(description) }
            for row in try query("SELECT e.title,p.title FROM episode_list_memberships m JOIN episodes e ON e.id=m.episode_id JOIN podcasts p ON p.id=e.podcast_id WHERE m.list_id=? ORDER BY m.position", [String(id)]) {
                lines.append("• " + (row[0] ?? "") + " — " + (row[1] ?? ""))
            }
            text = lines.joined(separator: "\n\n")
            for row in try query("SELECT p.title,p.feed_url FROM podcast_list_memberships m JOIN podcasts p ON p.id=m.podcast_id WHERE m.list_id=? ORDER BY m.position", [String(id)]) {
                text += "\n\n• " + (row[0] ?? "") + "\n" + (row[1] ?? "")
            }
        }
        return text
    }
    func migrateSavedListMetadata() throws {
        try execute("""
            CREATE TABLE IF NOT EXISTS list_metadata(
                list_id INTEGER PRIMARY KEY REFERENCES episode_lists(id) ON DELETE CASCADE,
                kind TEXT CHECK(kind IS NULL OR kind IN ('episodes','podcasts','clips')),
                description TEXT, icon TEXT NOT NULL DEFAULT 'list-music'
            )
            """)
        try execute("PRAGMA user_version=27")
    }

    public func savedList(id: Int) throws -> SavedEpisodeList {
        guard let list = try episodeLists().first(where: { $0.id == id }) else { throw SavedListError.notFound }
        return list
    }

    public func createSavedList(name: String, kind: SavedListKind, description: String? = nil, icon: String = "list-music") throws -> SavedEpisodeList {
        let name = try normalizedListName(name)
        guard !icon.isEmpty else { throw LibraryDatabaseError.invalidInput }
        var result: SavedEpisodeList!
        try transaction {
            guard try savedListID(name: name, kind: kind) == nil else { throw SavedListError.nameConflict }
            try execute("INSERT INTO episode_lists(name) VALUES(?)", [name])
            guard let id = try query("SELECT last_insert_rowid()").first?[0].flatMap(Int.init) else { throw LibraryDatabaseError.invalidInput }
            try execute("INSERT INTO list_metadata(list_id,kind,description,icon) VALUES(?,?,?,?)", [String(id), kind.rawValue, description, icon])
            result = try savedList(id: id)
        }
        return result
    }

    public func updateSavedList(id: Int, name: String, description: String?, icon: String) throws -> SavedEpisodeList {
        let name = try normalizedListName(name)
        guard !icon.isEmpty else { throw LibraryDatabaseError.invalidInput }
        var result: SavedEpisodeList!
        try transaction {
            let current = try savedList(id: id)
            if let other = try savedListID(name: name, kind: current.kind ?? .episodes), other != id { throw SavedListError.nameConflict }
            try execute("UPDATE episode_lists SET name=? WHERE id=?", [name, String(id)])
            try execute("""
                INSERT INTO list_metadata(list_id,kind,description,icon) VALUES(?,?,?,?)
                ON CONFLICT(list_id) DO UPDATE SET description=excluded.description,icon=excluded.icon
                """, [String(id), current.kind?.rawValue, description, icon])
            result = try savedList(id: id)
        }
        return result
    }

    public func deleteSavedList(id: Int) throws {
        try transaction {
            _ = try savedList(id: id)
            try execute("DELETE FROM episode_list_memberships WHERE list_id=?", [String(id)])
            try execute("DELETE FROM episode_lists WHERE id=?", [String(id)])
        }
    }

    public func moveEpisodeToList(episodeID: Int, listID: Int) throws -> SavedEpisodeList {
        var result: SavedEpisodeList!
        try transaction {
            let list = try savedList(id: listID)
            guard list.kind == nil || list.kind == .episodes else { throw SavedListError.kindMismatch }
            guard try !query("SELECT id FROM episodes WHERE id=?", [String(episodeID)]).isEmpty else { throw LibraryDatabaseError.invalidInput }
            if !list.episodeIDs.contains(episodeID) {
                try execute("DELETE FROM episode_list_memberships WHERE episode_id=?", [String(episodeID)])
                try execute("INSERT INTO episode_list_memberships(episode_id,list_id,position) SELECT ?,?,COALESCE(MAX(position),-1)+1 FROM episode_list_memberships WHERE list_id=?", [String(episodeID), String(listID), String(listID)])
            }
            result = try savedList(id: listID)
        }
        return result
    }

    public func removeListEpisode(episodeID: Int, listID: Int) throws -> SavedEpisodeList {
        var result: SavedEpisodeList!
        try transaction {
            _ = try savedList(id: listID)
            try execute("DELETE FROM episode_list_memberships WHERE episode_id=? AND list_id=?", [String(episodeID), String(listID)])
            result = try savedList(id: listID)
        }
        return result
    }

    public func reorderListEpisodes(listID: Int, episodeIDs: [Int], expectedIDs: [Int]) throws -> SavedEpisodeList {
        var result: SavedEpisodeList!
        try transaction {
            let list = try savedList(id: listID)
            guard list.episodeIDs == expectedIDs else { throw SavedListError.staleMembers }
            guard episodeIDs.count == Set(episodeIDs).count, Set(episodeIDs) == Set(expectedIDs) else { throw LibraryDatabaseError.invalidInput }
            try execute("DELETE FROM episode_list_memberships WHERE list_id=?", [String(listID)])
            for (position, id) in episodeIDs.enumerated() {
                try execute("INSERT INTO episode_list_memberships(episode_id,list_id,position) VALUES(?,?,?)", [String(id), String(listID), String(position)])
            }
            result = try savedList(id: listID)
        }
        return result
    }

    private func normalizedListName(_ value: String) throws -> String {
        let name = value.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
        guard !name.isEmpty else { throw LibraryDatabaseError.invalidInput }
        return name
    }

    /// Legacy mixed lists retain their episode-name namespace. Every writer calls this inside a transaction.
    func savedListID(name: String, kind: SavedListKind) throws -> Int? {
        try query("""
            SELECT l.id FROM episode_lists l LEFT JOIN list_metadata m ON m.list_id=l.id
            WHERE l.name=? AND COALESCE(m.kind,'episodes')=?
            """, [name, kind.rawValue]).first?[0].flatMap(Int.init)
    }
}
