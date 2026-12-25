import Foundation
import XCTest
@testable import LintinCore

final class CatalogSpamTests: XCTestCase {
    private struct Fixture: Decodable {
        struct Podcast: Decodable {
            let title: String, author: String?, episode_count: Int?, label: String
            let spam: Bool, promo_score: Int, site_domain: Bool
        }
        struct Episode: Decodable { let title: String, podcast_title: String, label: String, spam: Bool }
        let podcasts: [Podcast]
        let episodes: [Episode]
    }

    private func fixture() throws -> Fixture {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "CatalogSpamParity", withExtension: "json"))
        return try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url))
    }

    func testVerdictsMatchThePythonRulesAndTheLabels() throws {
        let cases = try fixture()
        XCTAssertGreaterThan(cases.podcasts.count, 20)
        for item in cases.podcasts {
            XCTAssertEqual(CatalogSpam.promoScore("\(item.title) \(item.author ?? "")"), item.promo_score, item.title)
            XCTAssertEqual(CatalogSpam.hasSiteDomain("\(item.title) \(item.author ?? "")"), item.site_domain, item.title)
            let verdict = CatalogSpam.isSpamPodcast(title: item.title, author: item.author, episodeCount: item.episode_count)
            XCTAssertEqual(verdict, item.spam, item.title)
            XCTAssertEqual(verdict, item.label == "spam", item.title)
        }
        for item in cases.episodes {
            let verdict = CatalogSpam.isSpamEpisode(title: item.title, podcastTitle: item.podcast_title)
            XCTAssertEqual(verdict, item.spam, item.title)
            XCTAssertEqual(verdict, item.label == "spam", item.title)
        }
    }

    func testDirectoryParsingDropsAdvertsBeforeAnyCaller() throws {
        let cases = try fixture()
        let advert = try XCTUnwrap(cases.podcasts.first { $0.label == "spam" })
        let results: [[String: Any]] = [
            ["wrapperType": "track", "kind": "podcast", "collectionId": 1794422481, "collectionName": "资讯早7点",
             "artistName": "王子Wz", "trackCount": 434],
            ["wrapperType": "track", "kind": "podcast", "collectionId": 6803021900, "collectionName": advert.title,
             "artistName": advert.author ?? "", "trackCount": advert.episode_count ?? 5],
        ]
        XCTAssertEqual(AppleDirectoryParse.podcasts(results).map(\.title), ["资讯早7点"])

        let spamEpisode = try XCTUnwrap(cases.episodes.first { $0.label == "spam" })
        let episodes = AppleDirectoryParse.episodes([
            ["wrapperType": "podcastEpisode", "trackId": 11, "collectionId": 1, "trackName": "0917 今天可买“十一”车票",
             "collectionName": "资讯早7点"],
            ["wrapperType": "podcastEpisode", "trackId": 12, "collectionId": 2, "trackName": spamEpisode.title,
             "collectionName": spamEpisode.podcast_title],
        ], podcasts: [:])
        XCTAssertEqual(episodes.map(\.track_id), ["11"])
    }

    func testAnOldLinkToAnAdvertIsNotResolvedIntoTheCatalog() throws {
        let advert = try XCTUnwrap(try fixture().podcasts.first { $0.label == "spam" })
        let payload: [String: Any] = ["resultCount": 1, "results": [[
            "kind": "podcast", "wrapperType": "track", "collectionId": 6803021900, "collectionName": advert.title,
            "artistName": advert.author ?? "", "trackCount": 5, "feedUrl": "https://feed.firstory.me/rss/user/spam",
        ]]]
        XCTAssertThrowsError(try AppleDirectory.parseLookup(JSONSerialization.data(withJSONObject: payload), expectedID: "6803021900")) {
            XCTAssertEqual($0 as? AppleDirectoryError, .invalidLookup("advert"))
        }
    }
}
