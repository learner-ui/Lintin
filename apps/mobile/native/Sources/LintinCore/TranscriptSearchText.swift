import Foundation

/// Native lexical contract: the existing Python query markers/Latin terms/Han
/// four-grams, with an explicit two-character Han extension for short queries.
/// FTS receives encoded tokens, not raw user syntax or tokenizer-dependent Han.
enum TranscriptSearchText {
    static let version = "lexical-han2-v1"
    static func normalize(_ value: String) -> String {
        value.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    static func queryTerms(_ value: String) -> [String] {
        var text = normalize(value)
        for marker in ["播客数据库里", "播客数据库", "提到了什么", "里说了什么", "说了什么",
            "讲了什么", "谈了什么", "这期节目", "这个播客", "应该如何", "我怎样才能",
            "我如何才能", "更高效地", "怎样", "主要讲了", "为什么", "是什么", "有哪些",
            "怎么样", "怎么做", "如何", "应该", "请问", "关于", "需要", "多久", "内容", "节目", "播客"] {
            text = text.replacingOccurrences(of: marker, with: "")
        }
        text = normalize(text)
        var terms = matches("[A-Za-z0-9][A-Za-z0-9.+:%-]{1,40}", text)
        for run in matches("[\\u4e00-\\u9fff]{2,}", text) {
            terms.append(run) // Includes Han length two, deliberately absent from legacy query_terms.
            let chars = Array(run.unicodeScalars)
            if chars.count >= 4 {
                for offset in 0...(chars.count - 4) {
                    terms.append(String(String.UnicodeScalarView(chars[offset..<(offset + 4)])))
                }
            }
        }
        if terms.isEmpty, !text.isEmpty { terms = [text] }
        var seen: Set<String> = []
        return Array(terms.map { $0.lowercased() }.filter { seen.insert($0).inserted }.prefix(32))
    }

    static func tokens(_ text: String) -> String {
        matches("[A-Za-z0-9]+(?:[.+:%-][A-Za-z0-9]+)*[+]*%?|[\\u4e00-\\u9fff]", text).map { token in
            "t" + token.lowercased().unicodeScalars.map { String($0.value, radix: 16) }.joined(separator: "x")
        }.joined(separator: " ")
    }

    static func match(_ question: String) -> String? {
        let phrases = queryTerms(question).map(tokens).filter { !$0.isEmpty }
        return phrases.isEmpty ? nil : phrases.map { "\"" + $0 + "\"" }.joined(separator: " OR ")
    }

    private static func matches(_ pattern: String, _ value: String) -> [String] {
        // Patterns are compile-time constants, never supplied by a user.
        let regex = try! NSRegularExpression(pattern: pattern)
        return regex.matches(in: value, range: NSRange(value.startIndex..., in: value)).compactMap {
            Range($0.range, in: value).map { String(value[$0]) }
        }
    }
}

/// Faithful, non-overlapping windows matching search/indexing.py's 180/520/90
/// contract. A source segment is never truncated, and retains its original ID.
enum TranscriptSearchWindows {
    static func citations(episodeID: Int, title: String, podcast: String, image: String?,
                          layer: String, segments: [TranscriptSegment]) -> [EpisodeAnswerCitation] {
        var result: [EpisodeAnswerCitation] = [], pending: [TranscriptSegment] = []
        var size = 0
        func flush() {
            guard let first = pending.first, let last = pending.last else { return }
            let speakers = Set(pending.compactMap(\.speaker).filter { !$0.isEmpty })
            result.append(.init(episode_id: episodeID, episode_title: title, podcast_title: podcast,
                podcast_image_url: image, start_seconds: first.start, end_seconds: last.end,
                text: pending.map { KnowledgeTextContract.trim($0.text) }.joined(separator: " "),
                speaker: speakers.count == 1 ? speakers.first : nil, source_layer: layer,
                sentence_ids: pending.map(\.index)))
            pending.removeAll(keepingCapacity: true); size = 0
        }
        for segment in segments {
            let text = KnowledgeTextContract.trim(segment.text)
            if text.isEmpty { continue }
            if let first = pending.first {
                let speakers = Set(pending.compactMap(\.speaker).filter { !$0.isEmpty })
                let changed = segment.speaker.map { !$0.isEmpty && !speakers.isEmpty && !speakers.contains($0) } ?? false
                if size + text.unicodeScalars.count > 520 || segment.end - first.start > 90 || (size >= 180 && changed) { flush() }
            }
            pending.append(segment); size += text.unicodeScalars.count
        }
        flush()
        return result
    }
}
