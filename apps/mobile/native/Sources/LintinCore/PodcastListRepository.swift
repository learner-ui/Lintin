import Foundation

public struct SavedListPodcast: Codable, Equatable, Sendable {
    public let id: Int
    public let title: String
    public let image_url: String?
    public let feed_url: String
    public let following: Bool
    public let starred: Bool
    public let episode_count: Int
    public let latest_published_at: String?
    public let list_id: Int?
    public let list_name: String?
    public let author: String?
    public let description: String?
    public let notifications_enabled: Bool
    /// Episodes still in the user's Library; desktop `in_library` is this count above zero.
    public let library_episode_count: Int
    /// When this device first saved the podcast (desktop `resolved_at`); unknown for rows saved before schema 30.
    public let resolved_at: String?
}

extension LibraryDatabase {
    func migratePodcastDetail() throws {
        let columns = try query("PRAGMA table_info(podcasts)").compactMap { $0[1] }
        if !columns.contains("author") { try execute("ALTER TABLE podcasts ADD COLUMN author TEXT") }
        if !columns.contains("description") { try execute("ALTER TABLE podcasts ADD COLUMN description TEXT") }
        // Existing rows keep NULL: their first-save time was never recorded and is not reconstructed.
        if !columns.contains("resolved_at") { try execute("ALTER TABLE podcasts ADD COLUMN resolved_at TEXT") }
        if try !query("PRAGMA table_info(podcast_user_state)").contains(where: { $0[1] == "notifications_enabled" }) {
            try execute("ALTER TABLE podcast_user_state ADD COLUMN notifications_enabled INTEGER NOT NULL DEFAULT 0 CHECK(notifications_enabled IN (0,1))")
        }
        try execute("PRAGMA user_version=30")
    }
    func migratePodcastStars() throws {
        try execute("CREATE TABLE IF NOT EXISTS podcast_user_state(podcast_id INTEGER PRIMARY KEY REFERENCES podcasts(id),starred INTEGER NOT NULL DEFAULT 0 CHECK(starred IN (0,1)))")
        try execute("PRAGMA user_version=29")
    }
    public func setListPodcastState(podcastID: Int, starred: Bool?, following: Bool?, notifications: Bool? = nil) throws {
        try transaction {
            guard try !query("SELECT id FROM podcasts WHERE id=?", [String(podcastID)]).isEmpty,
                  starred != nil || following != nil || notifications != nil else { throw LibraryDatabaseError.invalidInput }
            if let starred {
                try execute("INSERT INTO podcast_user_state(podcast_id,starred) VALUES(?,?) ON CONFLICT(podcast_id) DO UPDATE SET starred=excluded.starred", [String(podcastID), starred ? "1" : "0"])
            }
            if let following { try setSubscribed(podcastID: podcastID, subscribed: following) }
            if let notifications {
                try execute("INSERT INTO podcast_user_state(podcast_id,notifications_enabled) VALUES(?,?) ON CONFLICT(podcast_id) DO UPDATE SET notifications_enabled=excluded.notifications_enabled", [String(podcastID), notifications ? "1" : "0"])
            }
        }
    }
    public func savedListPodcasts(listID: Int) throws -> [SavedListPodcast] {
        var result: [SavedListPodcast] = []
        try transaction {
            _ = try savedList(id: listID)
            result = try podcastRows(clause: "m.list_id=?", arguments: [String(listID)], order: "m.position")
        }
        return result
    }
    /// Library / Podcasts: the desktop rule — followed, starred, notified or listed; newest update first.
    public func libraryPodcasts() throws -> [SavedListPodcast] {
        try podcastRows(clause: """
            p.feed_url<>? AND (p.subscribed=1 OR m.list_id IS NOT NULL OR EXISTS(SELECT 1 FROM podcast_user_state s
              WHERE s.podcast_id=p.id AND (s.starred=1 OR s.notifications_enabled=1)))
            """, arguments: [Self.importedFeed],
            order: "(SELECT MAX(published_at) FROM episodes e WHERE e.podcast_id=p.id) DESC,p.id DESC")
    }
    public func podcast(id: Int) throws -> SavedListPodcast {
        guard id > 0, let result = try podcastRows(clause: "p.id=?", arguments: [String(id)], order: "p.id").first else {
            throw LibraryDatabaseError.invalidInput
        }
        return result
    }
    private func podcastRows(clause: String, arguments: [String?], order: String) throws -> [SavedListPodcast] {
        try query("""
                SELECT p.id,p.title,p.artwork_url,p.feed_url,p.subscribed,
                  (SELECT COUNT(*) FROM episodes e WHERE e.podcast_id=p.id),
                  (SELECT MAX(published_at) FROM episodes e WHERE e.podcast_id=p.id),
                  COALESCE((SELECT starred FROM podcast_user_state s WHERE s.podcast_id=p.id),0),m.list_id,l.name,
                  p.author,p.description,COALESCE((SELECT notifications_enabled FROM podcast_user_state s WHERE s.podcast_id=p.id),0),
                  (SELECT COUNT(*) FROM episodes e JOIN episode_user_state u ON u.episode_id=e.id
                    WHERE e.podcast_id=p.id AND u.in_library=1),p.resolved_at
                FROM podcasts p LEFT JOIN podcast_list_memberships m ON p.id=m.podcast_id
                LEFT JOIN episode_lists l ON l.id=m.list_id
                WHERE \(clause) ORDER BY \(order)
                """, arguments).map { row in
                guard let id = row[0].flatMap(Int.init), let title = row[1], let feed = row[3],
                      let count = row[5].flatMap(Int.init), let libraryCount = row[13].flatMap(Int.init) else {
                    throw LibraryDatabaseError.invalidInput
                }
                return SavedListPodcast(id: id, title: title, image_url: row[2], feed_url: feed,
                    following: row[4] == "1", starred: row[7] == "1", episode_count: count, latest_published_at: row[6],
                    list_id: row[8].flatMap(Int.init), list_name: row[9], author: row[10], description: row[11], notifications_enabled: row[12] == "1",
                    library_episode_count: libraryCount, resolved_at: row[14])
            }
    }
    func migratePodcastListMembers() throws {
        try execute("""
            CREATE TABLE IF NOT EXISTS podcast_list_memberships(
                podcast_id INTEGER PRIMARY KEY REFERENCES podcasts(id),
                list_id INTEGER NOT NULL REFERENCES episode_lists(id) ON DELETE CASCADE,
                position INTEGER NOT NULL CHECK(position>=0), UNIQUE(list_id,position)
            )
            """)
        try execute("PRAGMA user_version=28")
    }

    public func movePodcastToList(podcastID: Int, listID: Int) throws -> SavedEpisodeList {
        var result: SavedEpisodeList!
        try transaction {
            let list = try savedList(id: listID)
            guard list.kind == nil || list.kind == .podcasts else { throw SavedListError.kindMismatch }
            guard try !query("SELECT id FROM podcasts WHERE id=?", [String(podcastID)]).isEmpty else { throw LibraryDatabaseError.invalidInput }
            if !list.podcastIDs.contains(podcastID) {
                try execute("DELETE FROM podcast_list_memberships WHERE podcast_id=?", [String(podcastID)])
                try execute("INSERT INTO podcast_list_memberships(podcast_id,list_id,position) SELECT ?,?,COALESCE(MAX(position),-1)+1 FROM podcast_list_memberships WHERE list_id=?", [String(podcastID), String(listID), String(listID)])
            }
            result = try savedList(id: listID)
        }
        return result
    }

    public func removeListPodcast(podcastID: Int, listID: Int) throws -> SavedEpisodeList {
        var result: SavedEpisodeList!
        try transaction {
            _ = try savedList(id: listID)
            try execute("DELETE FROM podcast_list_memberships WHERE podcast_id=? AND list_id=?", [String(podcastID), String(listID)])
            result = try savedList(id: listID)
        }
        return result
    }
}
