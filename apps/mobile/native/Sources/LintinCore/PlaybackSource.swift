import Foundation

public enum PlaybackSourceError: Error, Equatable { case embeddedYouTube, offlineAudioMissing }

public struct PlaybackSource: Sendable {
    public let episodeID: Int
    public let title: String
    public let podcastTitle: String
    public let url: URL
    public let position: Double
    let localAudio: ManagedAudioReference?
    let remoteFallback: URL?
    /// A managed Clip file played by the same engine; it never carries an episode resume point.
    public let clipID: String?
    /// Canonical YouTube identity. The watch page is resolved in memory before AVPlayer receives a media URL.
    public let youtubeVideoID: String?
    public let artworkURL: URL?
    public let duration: Double?
    let httpCookies: [HTTPCookie]

    init(episodeID: Int, title: String, podcastTitle: String, url: URL, position: Double,
         localAudio: ManagedAudioReference? = nil, remoteFallback: URL? = nil, clipID: String? = nil, youtubeVideoID: String? = nil, artworkURL: URL? = nil, duration: Double? = nil, httpCookies: [HTTPCookie] = []) {
        self.episodeID = episodeID; self.title = title; self.podcastTitle = podcastTitle
        self.url = url; self.position = position; self.localAudio = localAudio; self.remoteFallback = remoteFallback
        self.clipID = clipID; self.youtubeVideoID = youtubeVideoID
        self.artworkURL = artworkURL
        self.httpCookies = httpCookies
        self.duration = duration.flatMap { $0.isFinite && $0 > 0 ? $0 : nil }
    }

    func validate() throws {
        if let youtubeVideoID {
            guard url.absoluteString == YouTubeMedia.watchPrefix + youtubeVideoID, YouTubeMedia.validVideoID(youtubeVideoID),
                  clipID == nil, localAudio == nil, remoteFallback == nil else { throw DownloadError.invalidFile }
            return
        }
        if let clipID {
            guard url.isFileURL, ManagedClipFiles.valid(clipID), url.lastPathComponent == clipID + ".m4a",
                  localAudio == nil, remoteFallback == nil else { throw DownloadError.invalidFile }
            return
        }
        if let localAudio {
            guard url == (try localAudio.files.playbackURL(episodeID: episodeID, attempt: localAudio.attempt)) else { throw DownloadError.invalidFile }
        } else { try LibraryDatabase.validateRemoteURL(url.absoluteString) }
        if let remoteFallback {
            try LibraryDatabase.validateRemoteURL(remoteFallback.absoluteString)
        }
    }

    func remote(position: Double) -> PlaybackSource? {
        guard let remoteFallback else { return nil }
        return PlaybackSource(episodeID: episodeID, title: title, podcastTitle: podcastTitle, url: remoteFallback, position: position, artworkURL: artworkURL, duration: duration, httpCookies: httpCookies)
    }

    func withPosition(_ nextPosition: Double) -> PlaybackSource {
        PlaybackSource(episodeID: episodeID, title: title, podcastTitle: podcastTitle, url: url,
            position: nextPosition.isFinite ? max(0, nextPosition) : position,
            localAudio: localAudio, remoteFallback: remoteFallback, clipID: clipID,
            youtubeVideoID: youtubeVideoID, artworkURL: artworkURL, duration: duration, httpCookies: httpCookies)
    }

    func offlineOnly() throws -> PlaybackSource {
        guard url.isFileURL, localAudio != nil else { throw PlaybackSourceError.offlineAudioMissing }
        try validate()
        return PlaybackSource(episodeID: episodeID, title: title, podcastTitle: podcastTitle, url: url,
                              position: position, localAudio: localAudio, artworkURL: nil)
    }
}

struct ManagedAudioReference: Sendable {
    let files: ManagedAudioFiles
    let attempt: String
}

extension LibraryDatabase {
    /// `embedded`: the player may select a YouTube episode (external media); downloads and ASR never pass it.
    public func playbackSource(episodeID: Int, preferLocal: Bool = true, embedded: Bool = false) throws -> PlaybackSource {
        guard episodeID > 0,
              let row = try query("""
                SELECT e.title,p.title,e.audio_url,COALESCE(s.position,0),COALESCE(NULLIF(e.artwork_url,''),p.artwork_url),e.duration
                FROM episodes e JOIN podcasts p ON p.id=e.podcast_id
                LEFT JOIN playback s ON s.episode_id=e.id WHERE e.id=?
                """, [String(episodeID)]).first,
              let title = row[0], let podcast = row[1],
              let position = row[3].flatMap(Double.init), position.isFinite else {
            throw LibraryDatabaseError.invalidInput
        }
        let artworkURL = row[4].flatMap(URL.init(string:))
        // Keep expiring media URLs out of storage. The player resolves this canonical identity on explicit playback.
        if let videoID = YouTubeMedia.videoID(fromStored: row[2]) {
            guard embedded, let url = URL(string: YouTubeMedia.watchPrefix + videoID) else { throw PlaybackSourceError.embeddedYouTube }
            return PlaybackSource(episodeID: episodeID, title: title, podcastTitle: podcast, url: url, position: position, youtubeVideoID: videoID, artworkURL: artworkURL, duration: row[5].flatMap(Double.init))
        }
        let fallback: URL? = row[2].flatMap { raw in
            guard (try? Self.validateRemoteURL(raw)) != nil else { return nil }
            return URL(string: raw)
        }
        if preferLocal, let local = try availableLocalAudio(episodeID: episodeID) {
            do {
                let url = try local.files.playbackURL(episodeID: episodeID, attempt: local.attempt)
                return PlaybackSource(episodeID: episodeID, title: title, podcastTitle: podcast, url: url, position: position,
                                      localAudio: local, remoteFallback: fallback, artworkURL: artworkURL)
            } catch { try markDownloadMissing(attempt: local.attempt) }
        }
        guard let rawURL = row[2], let url = fallback else { throw LibraryDatabaseError.invalidInput }
        try Self.validateRemoteURL(rawURL)
        return PlaybackSource(episodeID: episodeID, title: title, podcastTitle: podcast, url: url, position: position, artworkURL: artworkURL)
    }

    func availableLocalAudio(episodeID: Int) throws -> ManagedAudioReference? {
        if let imported = try availableImportedAudio(episodeID: episodeID) { return imported }
        guard let record = try download(episodeID: episodeID), record.state == "DOWNLOADED" else { return nil }
        guard try !hasPendingDownloadRemoval(attempt: record.attempt) else { throw DownloadError.inUse }
        let files = try ManagedAudioFiles(root: audioRoot)
        guard (try? files.byteCount(episodeID: episodeID, attempt: record.attempt)) == record.receivedBytes else {
            try markDownloadMissing(attempt: record.attempt); return nil
        }
        return ManagedAudioReference(files: files, attempt: record.attempt)
    }
}
