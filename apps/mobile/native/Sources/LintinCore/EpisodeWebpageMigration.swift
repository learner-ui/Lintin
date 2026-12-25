import Foundation

extension LibraryDatabase {
    /// Preserve all content and identity; let the next metadata refresh populate RSS item links.
    func migrateEpisodeWebpageURLs() throws {
        if !(try query("PRAGMA table_info(episodes)")).contains(where: { $0[1] == "webpage_url" }) {
            try execute("ALTER TABLE episodes ADD COLUMN webpage_url TEXT")
        }
        // Require both the import feed namespace and its stable identity; RSS GUIDs are arbitrary.
        for row in try query("""
            SELECT e.id,e.guid,p.feed_url FROM episodes e JOIN podcasts p ON p.id=e.podcast_id
            WHERE e.webpage_url IS NULL AND (e.guid LIKE 'youtube:%' OR e.guid LIKE 'xiaoyuzhou:%')
            """) {
            guard let id = row[0], let guid = row[1], let feedURL = row[2] else { continue }
            let webpage: String?
            if feedURL.hasPrefix(YouTubeMedia.channelPrefix), guid.hasPrefix("youtube:") {
                let videoID = String(guid.dropFirst("youtube:".count))
                webpage = videoID.count == 11 && videoID.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }
                    ? "https://www.youtube.com/watch?v=" + videoID : nil
            } else if feedURL.hasPrefix(XiaoyuzhouPage.canonicalPrefix), guid.hasPrefix("xiaoyuzhou:") {
                let episodeID = String(guid.dropFirst("xiaoyuzhou:".count))
                webpage = !episodeID.isEmpty && episodeID.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber) }
                    ? "https://www.xiaoyuzhoufm.com/episode/" + episodeID : nil
            } else { webpage = nil }
            if let webpage { try execute("UPDATE episodes SET webpage_url=? WHERE id=?", [webpage, id]) }
        }
        // A 304 would preserve the old omission. Invalidate metadata validators once, never media/content.
        try execute("""
            UPDATE podcasts SET etag=NULL,last_modified=NULL,last_refresh_at=NULL
            WHERE feed_url<>? AND id IN (SELECT podcast_id FROM episodes WHERE webpage_url IS NULL)
            """, [Self.importedFeed])
        try execute("PRAGMA user_version=38")
    }
}
