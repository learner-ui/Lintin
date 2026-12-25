import Foundation

/// Production speech-display alignment, not a paraphrase or semantic-equivalence checker.
enum KnowledgeHighlightDisplay {
    private struct Token { let text: String; let key: String; let start: Int; let end: Int }
    private struct State: Hashable { let source: Int; let target: Int }
    private struct Change { let start: Int; let stop: Int; let target: Int; let targetStop: Int; let kind: String }
    private enum Alignment { case success([Change]); case failure }
    private static let pattern = try! NSRegularExpression(pattern: #"[A-Za-z]+(?:['’][A-Za-z]+)*|\d+(?:\.\d+)*|[\u3400-\u9fff]|[%‰+−-]"#)
    private static let fillers: Set<String> = ["uh", "um", "er", "erm", "like", "嗯", "呃", "啊", "呀", "哦"]
    private static let protected: Set<String> = ["no", "not", "never", "only", "may", "might", "must", "不", "没", "未", "无",
                                               "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"]

    static func validate(source original: String, display value: Any) throws -> (String, [[String: Any]]) {
        guard let value = value as? String, KnowledgeTextContract.compact(value).unicodeScalars.count >= 12 else {
            throw KnowledgeSpineError.invalid("Highlight display needs a complete source thought")
        }
        let source = KnowledgeHighlightText.normalize(original), display = KnowledgeHighlightText.normalize(value)
        let left = try tokens(source), right = try tokens(display)
        var cache: [State: Alignment] = [:]
        func align(_ i: Int, _ j: Int) -> Alignment {
            let state = State(source: i, target: j)
            if let cached = cache[state] { return cached }
            if i == left.count { return j == right.count ? .success([]) : .failure }
            // Priority matches Python: equal, filler, pair, then repetition/acronym by length.
            var options: [(Int, Int, String?)] = []
            if j < right.count && left[i].key == right[j].key { options.append((i + 1, j + 1, nil)) }
            if fillers.contains(left[i].key) { options.append((i + 1, j, "filler")) }
            if i + 1 < left.count && [["you", "know"], ["i", "mean"], ["哎", "呀"]]
                .contains([left[i].key, left[i + 1].key]) { options.append((i + 2, j, "filler")) }
            for count in 1...min(5, left.count - i) {
                let part = left[i..<(i + count)]
                if !part.contains(where: { protected.contains($0.key)
                    || $0.key.range(of: #"\d|[零一二三四五六七八九十百千万亿]"#, options: .regularExpression) != nil })
                    && i + count * 2 <= left.count
                    && part.map(\.key) == left[(i + count)..<(i + count * 2)].map(\.key) {
                    options.append((i + count, j, "repetition"))
                }
                if j < right.count && count > 1 && KnowledgeHighlightEdits.isAcronym(right[j].text)
                    && KnowledgeTextContract.equal(part.map(\.text).joined(), right[j].text) {
                    options.append((i + count, j + 1, "word_boundary"))
                }
            }
            for (stop, targetStop, kind) in options {
                if case let .success(rest) = align(stop, targetStop) {
                    let changes = kind.map { [Change(start: i, stop: stop, target: j, targetStop: targetStop, kind: $0)] } ?? []
                    let result = Alignment.success(changes + rest)
                    cache[state] = result
                    return result
                }
            }
            cache[state] = .failure
            return .failure
        }
        guard case let .success(changes) = align(0, 0) else {
            throw KnowledgeSpineError.invalid("Highlight display changes source words; only fillers, immediate repetitions and acronym spaces may change. Keep all other words and their order.")
        }
        return (display, changes.map { change in
            ["kind": change.kind,
             "source": left[change.start..<change.stop].map(\.key),
             "target": right[change.target..<change.targetStop].map(\.key),
             "start_character": left[change.start].start,
             "end_character": left[change.stop - 1].end]
        })
    }

    private static func tokens(_ text: String) throws -> [Token] {
        let value = text as NSString
        let matches = pattern.matches(in: text, range: NSRange(location: 0, length: value.length))
        var cursor = 0, result: [Token] = []
        for match in matches {
            let gap = value.substring(with: NSRange(location: cursor, length: match.range.location - cursor))
            guard gap.unicodeScalars.allSatisfy(KnowledgeHighlightText.isLayout) else {
                throw KnowledgeSpineError.invalid("Highlight display contains unsupported lexical symbols")
            }
            let raw = value.substring(with: match.range)
            let start = value.substring(to: match.range.location).unicodeScalars.count
            result.append(Token(text: raw, key: raw.replacingOccurrences(of: "’", with: "'").lowercased(),
                                start: start, end: start + raw.unicodeScalars.count))
            cursor = match.range.location + match.range.length
        }
        guard value.substring(from: cursor).unicodeScalars.allSatisfy(KnowledgeHighlightText.isLayout) else {
            throw KnowledgeSpineError.invalid("Highlight display contains unsupported lexical symbols")
        }
        return result
    }
}
