import Foundation
import XCTest
@testable import LintinCore

private final class StubCloudSecrets: ProviderSecretStore, @unchecked Sendable {
    var values: [String: String] = [:]
    func insert(_ secret: String, account: String) throws { values[account] = secret }
    func read(account: String) throws -> String? { values[account] }
    func remove(account: String) throws { values.removeValue(forKey: account) }
}

private final class StubCloudHTTP: CloudHTTPTransport, @unchecked Sendable {
    private let origin = URL(string: "https://lintin.top")!
    private var responses: [(Data, HTTPURLResponse)] = []

    func enqueue(_ json: Any, status: Int = 200, cookie: String? = nil) throws {
        let data = try JSONSerialization.data(withJSONObject: json)
        var headers: [String: String] = ["Content-Type": "application/json"]
        if let cookie { headers["Set-Cookie"] = cookie }
        let response = HTTPURLResponse(url: origin, statusCode: status, httpVersion: nil, headerFields: headers)!
        responses.append((data, response))
    }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        guard !responses.isEmpty else {
            return (Data("{}".utf8), HTTPURLResponse(url: request.url ?? origin, statusCode: 500, httpVersion: nil, headerFields: nil)!)
        }
        return responses.removeFirst()
    }

    func upload(_ request: URLRequest, fromFile fileURL: URL) async throws -> (Data, HTTPURLResponse) {
        throw CloudAccountError.invalidResponse
    }
}

final class CloudPlaybackYouTubeTests: XCTestCase {
    func testYouTubePlaybackSourceAndQueueMetadataMapOrigin() async throws {
        let http = StubCloudHTTP()
        let user: [String: Any] = ["user": ["id": 7, "email": "u@example.test", "role": "member", "status": "active"]]
        try http.enqueue(user, cookie: "lintin_session=abc; Path=/; HttpOnly; Secure")
        try http.enqueue([
            [
                "id": 101,
                "title": "YT Talk",
                "podcast_title": "Chan",
                "podcast_id": 12,
                "audio_origin": "youtube",
                "enclosure_url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
                "duration_seconds": 125.0,
                "play_position_seconds": 15.0,
                "workspace_ready": true,
            ],
            [
                "id": 102,
                "title": "Uploaded Note",
                "podcast_title": "Uploads",
                "podcast_id": 13,
                "audio_origin": "imported",
                "enclosure_url": "https://lintin.top/api/episodes/102/audio",
                "duration_seconds": 60.0,
                "play_position_seconds": 0.0,
                "workspace_ready": false,
            ],
        ])
        try http.enqueue([
            "episode": [
                "id": 101,
                "title": "YT Talk",
                "podcast_title": "Chan",
                "duration_seconds": 125.0,
            ],
            "state": ["play_position_seconds": 42.5],
            "media": [
                "kind": "youtube",
                "youtube_video_id": "dQw4w9WgXcQ",
                "source_url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            ],
        ])

        let session = CloudAccountSession(origin: URL(string: "https://lintin.top")!, secrets: StubCloudSecrets(), transport: http)
        _ = try await session.verify(email: "u@example.test", code: "123456")
        let repo = CloudPlaybackRepository(session: session, identity: try await session.identity())

        let queue = try await repo.playbackQueue()
        XCTAssertEqual(queue.episodeIDs, [101, 102])

        let metadata = try await repo.queueMetadata()
        XCTAssertEqual(metadata.episodes.map(\.audioOrigin), ["rss", "rss"])
        XCTAssertEqual(metadata.episodes[0].remoteAudioUrl, "https://www.youtube.com/watch?v=dQw4w9WgXcQ")
        XCTAssertEqual(metadata.episodes[1].remoteAudioUrl, "https://lintin.top/api/episodes/102/audio")

        let source = try await repo.playbackSource(episodeID: 101)
        XCTAssertEqual(source.youtubeVideoID, "dQw4w9WgXcQ")
        XCTAssertEqual(source.url.absoluteString, "https://www.youtube.com/watch?v=dQw4w9WgXcQ")
        XCTAssertEqual(source.position, 42.5)
    }
}
