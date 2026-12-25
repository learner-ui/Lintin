import Foundation

/// Selection options and conservative display cleanup used by the production reading editor.
enum KnowledgeHighlightSuggestions {
    struct Source { let index: Int; let text: String }
    private static let whitespace = #"[\u0009-\u000D\u001C-\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]"#
    private static let beforeWord = #"(?<![\p{L}\p{N}_])"#
    private static let afterWord = #"(?![\p{L}\p{N}_])"#

    static func cleanSelected(_ quote: String) throws -> String {
        var text = KnowledgeHighlightText.normalize(quote)
        text = replace(text, beforeWord + "(?:uh|um|er|erm)" + afterWord + "[,，]?" + whitespace + "*", "", insensitive: true)
        text = replace(text, "," + whitespace + "*you know" + whitespace + "*," + whitespace + "*", " ", insensitive: true)
        text = replace(text, #"(^|[，,；;。.!?！？“" ])(?:嗯|呃|哎呀)[，, ]*"#, "$1")
        text = replace(text, beforeWord + "(to|the|a|an|I|we|you)" + afterWord + #"[ ,]+\1"# + afterWord, "$1", insensitive: true)
        text = replace(text, #"(就是|我|你|他|它|才)\1+(?!们)"#, "$1")
        let expression = try! NSRegularExpression(pattern: beforeWord + "(?:[A-Z]{1,3} +){1,4}[A-Z]{1,3}" + afterWord)
        let original = text as NSString
        let acronyms: Set<String> = ["AI", "API", "CEO", "CTO", "CFO", "PC", "LLM", "GPU", "CPU", "SDK"]
        for match in expression.matches(in: text, range: NSRange(location: 0, length: original.length)).reversed() {
            let joined = original.substring(with: match.range).replacingOccurrences(of: " ", with: "")
            if acronyms.contains(joined) { text = (text as NSString).replacingCharacters(in: match.range, with: joined) }
        }
        text = replace(text, "([，,])(?:" + whitespace + "*[，,])+", "$1")
        for (opening, closing) in [("“", "”"), ("‘", "’"), ("「", "」"), ("『", "』")] {
            var scalars = Array(text.unicodeScalars)
            let left = opening.unicodeScalars.first!, right = closing.unicodeScalars.first!
            if scalars.filter({ $0 == right }).count > scalars.filter({ $0 == left }).count && scalars.last == right { scalars.removeLast() }
            if scalars.filter({ $0 == left }).count > scalars.filter({ $0 == right }).count && scalars.first == left { scalars.removeFirst() }
            text = String(String.UnicodeScalarView(scalars))
        }
        text = KnowledgeHighlightText.normalize(text)
        if let first = text.unicodeScalars.first, (97...122).contains(first.value) {
            text = String(Unicode.Scalar(first.value - 32)!) + String(text.unicodeScalars.dropFirst())
        }
        return try KnowledgeHighlightDisplay.validate(source: quote, display: text).0
    }

    static func candidates(sources: [Source], sentencesOnly: Bool = false) -> [[String: Any]] {
        let originals = sources.map(\.text)
        let text = originals.map(KnowledgeHighlightText.normalize).joined(separator: " ")
        let scalars = Array(text.unicodeScalars), value = text as NSString
        let boundary = try! NSRegularExpression(pattern: #"[，。！？；!?;]|(?<!\d)[,.](?!\d)"#)
        var boundaries: Set<Int> = [0, scalars.count]
        for match in boundary.matches(in: text, range: NSRange(location: 0, length: value.length)) {
            boundaries.insert(value.substring(to: match.range.location + match.range.length).unicodeScalars.count)
        }
        let cuts = boundaries.sorted()
        var result: [[String: Any]] = [], seen: Set<Data> = []
        let trailing = Set(" \t\n。！？.!?；;\"'”’」』".unicodeScalars)
        for left in cuts.indices.dropLast() {
            for end in cuts[(left + 1)..<min(left + 7, cuts.count)] {
                let quote = KnowledgeTextContract.trim(String(String.UnicodeScalarView(scalars[cuts[left]..<end])))
                if sentencesOnly {
                    var body = Array(quote.unicodeScalars)
                    while let last = body.last, trailing.contains(last) { body.removeLast() }
                    if String(String.UnicodeScalarView(body)).range(of: #"[。！？!?]|(?<!\d)\.(?!\d)"#, options: .regularExpression) != nil
                        || quote.range(of: #"[。！？.!?；;]["'”’」』]*$"#, options: .regularExpression) == nil { continue }
                }
                let cjk = quote.unicodeScalars.filter { (0x3400...0x9FFF).contains($0.value) }.count > 5
                let size = cjk ? KnowledgeTextContract.compact(quote).unicodeScalars.count
                    : quote.unicodeScalars.split(whereSeparator: KnowledgeTextContract.isWhitespace).count
                if size < (cjk ? 12 : sentencesOnly ? 4 : 6) { continue }
                if size > (cjk ? 85 : 40) { break }
                let identity = Data(quote.utf8)
                if seen.contains(identity) { continue }
                guard let selected = try? KnowledgeHighlightQuote.select(quote: quote, sources: originals),
                      let spans = selected["display_span"] as? [[String: Int]] else { continue }
                seen.insert(identity)
                let indices = spans.map { sources[$0["unit_index"]!].index }
                result.append(["quote_id": "q\(result.count)", "text": quote, "source_indices": indices,
                               cjk ? "characters" : "words": size])
            }
        }
        return result
    }

    private static func replace(_ text: String, _ pattern: String, _ template: String, insensitive: Bool = false) -> String {
        let expression = try! NSRegularExpression(pattern: pattern, options: insensitive ? [.caseInsensitive] : [])
        return expression.stringByReplacingMatches(in: text, range: NSRange(location: 0, length: (text as NSString).length), withTemplate: template)
    }
}
