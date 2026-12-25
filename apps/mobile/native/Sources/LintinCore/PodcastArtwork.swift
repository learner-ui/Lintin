import Foundation

enum PodcastArtwork {
    static func secure(_ value: String?) -> String? {
        guard let value, value.lowercased().hasPrefix("http://ichef.bbci.co.uk/images/ic/") else { return value }
        return "https:" + value.dropFirst(5)
    }
}

extension LibraryDatabase {
    /// Existing catalogs must recover without waiting for RSS/Apple TTL or a changed feed.
    /// Only the verified BBC artwork origin changes; media, membership and timestamps do not.
    func migrateSecurePodcastArtwork() throws {
        for table in ["podcasts", "episodes"] {
            try execute("UPDATE \(table) SET artwork_url='https:' || substr(artwork_url,6) WHERE lower(artwork_url) LIKE 'http://ichef.bbci.co.uk/images/ic/%'")
        }
        try execute("PRAGMA user_version=47")
    }
}
