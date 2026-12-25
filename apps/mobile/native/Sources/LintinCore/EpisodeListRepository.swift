import Foundation

public struct SavedEpisodeList: Codable, Equatable, Sendable {
    public let id: Int
    public let name: String
    public let episodeIDs: [Int]
    public var kind: SavedListKind? = nil
    public var description: String? = nil
    public var icon: String = "list-music"
    public var podcastIDs: [Int] = []
    public var clipIDs: [String] = []
}

extension LibraryDatabase {
    func migrateEpisodeLists() throws {
        try execute("CREATE TABLE episode_lists(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE CHECK(length(name)>0))")
        try execute("""
            CREATE TABLE episode_list_memberships(
                episode_id INTEGER PRIMARY KEY REFERENCES episodes(id),
                list_id INTEGER NOT NULL REFERENCES episode_lists(id),
                position INTEGER NOT NULL CHECK(position>=0), UNIQUE(list_id,position)
            )
            """)
        try execute("PRAGMA user_version=12")
    }

    public func episodeLists() throws -> [SavedEpisodeList] {
        var lists: [SavedEpisodeList] = []
        try transaction {
            for row in try query("SELECT l.id,l.name,m.kind,m.description,COALESCE(m.icon,'list-music') FROM episode_lists l LEFT JOIN list_metadata m ON m.list_id=l.id ORDER BY l.id") {
                guard let id = row[0].flatMap(Int.init), let name = row[1] else { throw LibraryDatabaseError.invalidInput }
                let ids = try query("SELECT episode_id FROM episode_list_memberships WHERE list_id=? ORDER BY position", [String(id)])
                    .map { row -> Int in
                        guard let id = row[0].flatMap(Int.init) else { throw LibraryDatabaseError.invalidInput }; return id
                    }
                let podcasts = try query("SELECT podcast_id FROM podcast_list_memberships WHERE list_id=? ORDER BY position", [String(id)]).map { row -> Int in
                    guard let id = row[0].flatMap(Int.init) else { throw LibraryDatabaseError.invalidInput }; return id
                }
                let clips = try query("SELECT clip_id FROM clip_list_memberships WHERE list_id=? ORDER BY created_at,clip_id", [String(id)]).map { row -> String in
                    guard let id = row[0] else { throw LibraryDatabaseError.invalidInput }; return id
                }
                lists.append(SavedEpisodeList(id: id, name: name, episodeIDs: ids, kind: row[2].flatMap(SavedListKind.init(rawValue:)), description: row[3], icon: row[4] ?? "list-music", podcastIDs: podcasts, clipIDs: clips))
            }
        }
        return lists
    }

    /// Web episodes have one list membership. Saving to another list moves, rather than copies, it.
    public func saveQueueAsList(name: String, expectedRevision: Int) throws -> SavedEpisodeList {
        let normalized = name.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
        guard !normalized.isEmpty else { throw LibraryDatabaseError.invalidInput }
        var result: SavedEpisodeList!
        try transaction {
            let queue = try playbackQueue()
            guard queue.revision == expectedRevision else { throw PlaybackQueueError.staleRevision }
            guard !queue.episodeIDs.isEmpty else { throw LibraryDatabaseError.invalidInput }
            if try savedListID(name: normalized, kind: .episodes) == nil {
                _ = try createSavedList(name: normalized, kind: .episodes)
            }
            guard let listID = try savedListID(name: normalized, kind: .episodes) else {
                throw LibraryDatabaseError.invalidInput
            }
            let id = String(listID)
            let kind = try query("SELECT kind FROM list_metadata WHERE list_id=?", [id]).first?[0]
            guard kind == nil || kind == "episodes" else { throw SavedListError.kindMismatch }
            for episodeID in queue.episodeIDs {
                try execute("DELETE FROM episode_list_memberships WHERE episode_id=?", [String(episodeID)])
            }
            guard let start = try query("SELECT COALESCE(MAX(position),-1)+1 FROM episode_list_memberships WHERE list_id=?", [id]).first?[0].flatMap(Int.init) else {
                throw LibraryDatabaseError.invalidInput
            }
            for (offset, episodeID) in queue.episodeIDs.enumerated() {
                try execute("INSERT INTO episode_list_memberships(episode_id,list_id,position) VALUES(?,?,?)", [String(episodeID), id, String(start + offset)])
            }
            result = try episodeLists().first { String($0.id) == id }
        }
        return result
    }
}
