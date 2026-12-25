import CryptoKit
import Foundation

/// Desktop `discovery/topic_collections.py`: metadata-only keyword rules over the public corpus.
struct TopicBrief: Equatable {
    let id: String
    let name: String
    let description: String
    let keywords: [String]
    let sortOrder: Int
    let windowDays: Int
    let minEpisodes: Int
    let minPodcasts: Int
    let maxPerPodcast: Int
    let limit: Int
    let requiredKeywords: [String]
}

struct TopicCollectionOutcome: Equatable {
    let id: String
    let status: String
    let episodeIDs: [Int]
}

enum DiscoveryTopicCuration {
    struct Config { let briefs: [TopicBrief]; let retired: [String]; let revision: String }

    /// The same `config/editorial-topics.json` the desktop worker reads, bundled unchanged.
    static func bundledConfig() throws -> Config {
        guard let url = Bundle.module.url(forResource: "editorial-topics", withExtension: "json", subdirectory: "Discovery") else {
            throw CocoaError(.fileNoSuchFile)
        }
        return try parse(Data(contentsOf: url))
    }

    static func parse(_ data: Data) throws -> Config {
        guard let payload = try JSONSerialization.jsonObject(with: data) as? [String: Any], let topics = payload["topics"] as? [Any] else {
            throw LibraryDatabaseError.invalidInput
        }
        func words(_ value: Any?) -> [String] {
            var result: [String] = []
            for item in value as? [Any] ?? [] {
                let word = String(describing: item).trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
                if !word.isEmpty && !result.contains(word) { result.append(word) }
            }
            return result
        }
        func integer(_ value: Any?, _ fallback: Int) -> Int { (value as? NSNumber)?.intValue ?? fallback }
        var briefs: [TopicBrief] = []
        for raw in topics {
            guard let item = raw as? [String: Any] else { throw LibraryDatabaseError.invalidInput }
            let text = { (key: String) in (item[key] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines) }
            let brief = TopicBrief(id: text("id"), name: text("name"), description: text("description"), keywords: words(item["keywords"]),
                sortOrder: integer(item["sort_order"], 0), windowDays: integer(item["window_days"], 365),
                minEpisodes: integer(item["min_episodes"], 4), minPodcasts: integer(item["min_podcasts"], 2),
                maxPerPodcast: integer(item["max_per_podcast"], 2), limit: integer(item["limit"], 12), requiredKeywords: words(item["required_keywords"]))
            guard !brief.id.isEmpty, !brief.name.isEmpty, !brief.description.isEmpty, !brief.keywords.isEmpty,
                  1 <= brief.maxPerPodcast, brief.maxPerPodcast <= brief.limit, brief.limit <= 50,
                  1 <= brief.minPodcasts, brief.minPodcasts <= brief.minEpisodes, brief.minEpisodes <= brief.limit,
                  brief.windowDays >= 1, !briefs.contains(where: { $0.id == brief.id }) else { throw LibraryDatabaseError.invalidInput }
            briefs.append(brief)
        }
        var retired: [String] = []
        for value in payload["retire_collection_ids"] as? [Any] ?? [] {
            let id = String(describing: value).trimmingCharacters(in: .whitespacesAndNewlines)
            if !id.isEmpty && !retired.contains(id) { retired.append(id) }
        }
        let revision = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        return Config(briefs: briefs, retired: retired, revision: revision)
    }

    static func containsKeyword(_ text: String, _ keyword: String) -> Bool {
        if keyword.range(of: "^[a-z0-9 ._-]+$", options: .regularExpression) != nil {
            let escaped = NSRegularExpression.escapedPattern(for: keyword)
            return text.range(of: "(?<![a-z0-9])\(escaped)(?![a-z0-9])", options: .regularExpression) != nil
        }
        return text.contains(keyword)
    }

    static func parseDate(_ value: String) -> Date? {
        dateParser()(value)
    }

    /// Per-pass instances: no shared mutable formatter across actors, and no ICU construction per row.
    private static func dateParser() -> (String) -> Date? {
        let fractional = ISO8601DateFormatter(), whole = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        whole.formatOptions = [.withInternetDateTime]
        return { fractional.date(from: $0) ?? whole.date(from: $0) }
    }

    struct Candidate { let episodeID: Int; let podcastID: Int; let title: String; let published: Date; let score: Double }

    static func rank(_ rows: [[String?]], brief: TopicBrief, now: Date) -> [Candidate] {
        let cutoff = now.addingTimeInterval(-Double(brief.windowDays) * 86_400)
        var ranked: [Candidate] = []
        let parse = dateParser()
        for row in rows {
            guard let id = row[0].flatMap(Int.init), let podcast = row[1].flatMap(Int.init), let title = row[2],
                  let published = row[4].flatMap(parse), published >= cutoff, published <= now else { continue }
            let titleFolded = title.lowercased()
            let stripped = (row[3] ?? "").replacingOccurrences(of: "<[^>]+>", with: " ", options: .regularExpression)
            let descriptionFolded = String(stripped.lowercased().prefix(1200))
            if !brief.requiredKeywords.isEmpty && !brief.requiredKeywords.contains(where: { containsKeyword(titleFolded, $0) }) { continue }
            let titleMatched = brief.keywords.filter { containsKeyword(titleFolded, $0) }
            let descriptionMatched = brief.keywords.filter { containsKeyword(descriptionFolded, $0) }
            // A collection needs a title-level anchor; description only ranks it.
            guard !titleMatched.isEmpty else { continue }
            let age = now.timeIntervalSince(published) / 86_400
            let freshness = max(0, 3 * (1 - age / Double(brief.windowDays)))
            let score = Double(min(titleMatched.count, 3)) * 8 + Double(min(min(descriptionMatched.count, 3), 5)) * 2 + freshness
            ranked.append(Candidate(episodeID: id, podcastID: podcast, title: title, published: published, score: score))
        }
        return ranked.sorted {
            if $0.score != $1.score { return $0.score > $1.score }
            if $0.published != $1.published { return $0.published > $1.published }
            return $0.episodeID > $1.episodeID
        }
    }

    static func titleKey(_ title: String) -> String {
        String(String.UnicodeScalarView(title.lowercased().unicodeScalars.filter { CharacterSet.alphanumerics.contains($0) }))
    }

    static func select(_ candidates: [Candidate], brief: TopicBrief) -> [Candidate] {
        var selected: [Candidate] = []
        var perPodcast: [Int: Int] = [:]
        var titles = Set<String>()
        for candidate in candidates {
            let key = titleKey(candidate.title)
            guard !titles.contains(key), (perPodcast[candidate.podcastID] ?? 0) < brief.maxPerPodcast else { continue }
            selected.append(candidate); titles.insert(key); perPodcast[candidate.podcastID, default: 0] += 1
            if selected.count >= brief.limit { break }
        }
        return selected
    }

    static func curate(database: LibraryDatabase, config: Config, now: Date, retire: [String]) throws -> [TopicCollectionOutcome] {
        var outcomes: [TopicCollectionOutcome] = []
        try database.transaction {
            let rows = try database.topicCandidates()
            let seconds = now.timeIntervalSince1970
            for brief in config.briefs {
                if try database.isManualCollection(brief.id) {
                    outcomes.append(TopicCollectionOutcome(id: brief.id, status: "manual_preserved", episodeIDs: [])); continue
                }
                let selected = select(rank(rows, brief: brief, now: now), brief: brief)
                let podcasts = Set(selected.map(\.podcastID)).count
                let publishable = selected.count >= brief.minEpisodes && podcasts >= brief.minPodcasts
                if publishable {
                    try database.replaceEditorialCollection(id: brief.id, name: brief.name, episodeIDs: selected.map(\.episodeID),
                        description: brief.description, curatorName: "Local editorial rules", selectionBasis: "metadata_topic_editorial_v3",
                        sortOrder: brief.sortOrder, automaticOnly: true, now: seconds)
                } else {
                    try database.unpublishAutomaticCollection(brief.id, now: seconds)
                }
                outcomes.append(TopicCollectionOutcome(id: brief.id, status: publishable ? "ready" : "below_threshold",
                                                       episodeIDs: selected.map(\.episodeID)))
            }
            if !retire.isEmpty && outcomes.contains(where: { $0.status == "ready" }) {
                try database.retireManualCollections(retire, now: seconds)
            }
        }
        return outcomes
    }
}
