import Foundation

public actor SavedListService {
    private let database: LibraryDatabase
    public init(writer: NativeDatabaseWriter) throws {
        database = try LibraryDatabase(url: writer.url, writer: writer)
    }
    public func all() throws -> [SavedEpisodeList] { try database.episodeLists() }
    public func read(id: Int) throws -> SavedEpisodeList { try database.savedList(id: id) }
    public func podcasts(id: Int) throws -> [SavedListPodcast] { try database.savedListPodcasts(listID: id) }
    public func podcastState(id: Int, starred: Bool?, following: Bool?, notifications: Bool? = nil) throws {
        try database.setListPodcastState(podcastID: id, starred: starred, following: following, notifications: notifications)
    }
    public func shareText(id: Int) throws -> String { try database.savedListShareText(id: id) }
    public func podcastShareText(id: Int, listID: Int? = nil) throws -> String {
        let podcast = try database.podcast(id: id)
        if let listID, podcast.list_id != listID { throw LibraryDatabaseError.invalidInput }
        return podcast.title + "\n" + podcast.feed_url
    }
    public func podcastFeed(id: Int) throws -> String { try database.podcast(id: id).feed_url }
    public func create(name: String, kind: SavedListKind, description: String?, icon: String) throws -> SavedEpisodeList {
        try database.createSavedList(name: name, kind: kind, description: description, icon: icon)
    }
    public func update(id: Int, name: String, description: String?, icon: String) throws -> SavedEpisodeList {
        try database.updateSavedList(id: id, name: name, description: description, icon: icon)
    }
    public func delete(id: Int) throws { try database.deleteSavedList(id: id) }
    public func movePodcast(id: Int, listID: Int) throws -> SavedEpisodeList {
        try database.movePodcastToList(podcastID: id, listID: listID)
    }
    public func removePodcast(id: Int, listID: Int) throws -> SavedEpisodeList {
        try database.removeListPodcast(podcastID: id, listID: listID)
    }
    public func moveEpisode(id: Int, listID: Int) throws -> SavedEpisodeList {
        try database.moveEpisodeToList(episodeID: id, listID: listID)
    }
    public func removeEpisode(id: Int, listID: Int) throws -> SavedEpisodeList {
        try database.removeListEpisode(episodeID: id, listID: listID)
    }
    public func reorder(id: Int, episodeIDs: [Int], expectedIDs: [Int]) throws -> SavedEpisodeList {
        try database.reorderListEpisodes(listID: id, episodeIDs: episodeIDs, expectedIDs: expectedIDs)
    }
}
