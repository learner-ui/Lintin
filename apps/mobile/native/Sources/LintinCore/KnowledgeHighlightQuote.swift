import Foundation

/// Production contiguous lexical selection; original units are never rewritten.
enum KnowledgeHighlightQuote {
    static func select(quote value: Any, sources: [String]) throws -> [String: Any] {
        guard let quote = value as? String,
              (12...800).contains(KnowledgeTextContract.compact(quote).unicodeScalars.count) else {
            throw KnowledgeSpineError.invalid("Highlight quote needs 12 to 800 nonspace source characters")
        }
        let display = KnowledgeHighlightText.normalize(quote)
        let source = Array(sources.map(KnowledgeHighlightText.normalize).joined(separator: " ").unicodeScalars)
        let positions = source.indices.filter { !KnowledgeHighlightText.isLayout(source[$0]) }
        let key = positions.map { source[$0] }
        let needle = Array(display.unicodeScalars.filter { !KnowledgeHighlightText.isLayout($0) })
        guard let offset = find(needle, in: key) else {
            throw KnowledgeSpineError.invalid("Highlight quote is not a contiguous passage of its selected source")
        }
        guard find(needle, in: key, startingAt: offset + 1) == nil else {
            throw KnowledgeSpineError.invalid("Highlight quote is ambiguous within its selected source")
        }
        let excerpt = string(source[positions[offset]...positions[offset + needle.count - 1]])
        guard KnowledgeHighlightText.punctuationIsLossless(source: excerpt, target: display) else {
            throw KnowledgeSpineError.invalid("Highlight quote changes source words, numbers or their meaning")
        }
        let original = Array(sources.joined(separator: " ").unicodeScalars)
        let originalPositions = original.indices.filter { !KnowledgeHighlightText.isLayout(original[$0]) }
        let start = originalPositions[offset]
        let end = originalPositions[offset + needle.count - 1] + 1
        var cursor = 0
        var span: [[String: Int]] = []
        for (index, text) in sources.enumerated() {
            let length = text.unicodeScalars.count
            let stop = cursor + length
            if start < stop && end > cursor {
                span.append(["unit_index": index, "start_character": max(0, start - cursor),
                             "end_character": min(length, end - cursor)])
            }
            cursor = stop + 1
        }
        return ["text": display, "source_quote": excerpt, "display_span": span,
                "display_unit_index": span[0]["unit_index"]!]
    }

    /// Exact source anchors used by the editor when ASR omitted sentence punctuation.
    static func between(start: Any, end: Any, sources: [String]) throws -> String {
        guard let first = start as? String, let last = end as? String,
              !KnowledgeTextContract.trim(first).isEmpty, !KnowledgeTextContract.trim(last).isEmpty else {
            throw KnowledgeSpineError.invalid("Highlight needs exact source start and end anchors")
        }
        let source = Array(sources.map(KnowledgeHighlightText.normalize).joined(separator: " ").unicodeScalars)
        let positions = source.indices.filter { !KnowledgeHighlightText.isLayout(source[$0]) }
        let key = positions.map { source[$0] }
        let firstKey = Array(first.unicodeScalars.filter { !KnowledgeHighlightText.isLayout($0) })
        let lastKey = Array(last.unicodeScalars.filter { !KnowledgeHighlightText.isLayout($0) })
        guard let left = find(firstKey, in: key), let right = find(lastKey, in: key, startingAt: left),
              find(firstKey, in: key, startingAt: left + 1) == nil,
              find(lastKey, in: key, startingAt: right + 1) == nil else {
            throw KnowledgeSpineError.invalid("Highlight anchors must uniquely match the consecutive original source")
        }
        let begin = positions[left]
        var stop = positions[right + lastKey.count - 1] + 1
        while stop < source.count && KnowledgeHighlightText.isLayout(source[stop]) { stop += 1 }
        return KnowledgeTextContract.trim(string(source[begin..<stop]))
    }

    private static func find(_ needle: [Unicode.Scalar], in source: [Unicode.Scalar], startingAt: Int = 0) -> Int? {
        guard !needle.isEmpty, source.count >= needle.count, startingAt <= source.count - needle.count else { return nil }
        for start in startingAt...(source.count - needle.count) {
            if source[start..<(start + needle.count)].elementsEqual(needle) { return start }
        }
        return nil
    }

    private static func string(_ scalars: ArraySlice<Unicode.Scalar>) -> String {
        String(String.UnicodeScalarView(scalars))
    }
}
