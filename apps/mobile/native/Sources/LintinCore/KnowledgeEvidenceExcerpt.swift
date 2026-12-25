import Foundation

/// Production attach_evidence_excerpt: complete support is distinct from its display anchor.
/// Units must come from validated source selection, never directly from model-authored evidence.
enum KnowledgeEvidenceExcerpt {
    struct Unit {
        let text: String
        let startSeconds: Any
        let sourceSegmentIDs: [String]
        let ownerTopic: [Any]

        var json: [String: Any] {
            ["text": text, "start_seconds": startSeconds,
             "source_segment_ids": sourceSegmentIDs, "owner_topic": ownerTopic]
        }
    }

    /// Returns a new JSON value; a failed validation cannot partially edit the caller's item.
    /// This helper does not validate topic ownership, semantic support or source generation.
    static func attach(to item: [String: Any], rows: [Unit], field: String,
                       displayUnitIndex: Any = 0, allowLongUnit: Bool = false) throws -> [String: Any] {
        guard !item.keys.contains("source_evidence"), !item.keys.contains("source_quote_kind") else {
            throw KnowledgeSpineError.invalid("\(field) cannot supply server-owned evidence records")
        }
        guard let index = try? KnowledgeSpinePlan.sourceIndex(displayUnitIndex, field: field, count: rows.count) else {
            throw KnowledgeSpineError.invalid("\(field) display index must identify selected support")
        }
        var quote = KnowledgeTextContract.trim(rows[index].text)
        var span: [String: Int]?
        if allowLongUnit, KnowledgeTextContract.compact(quote).unicodeScalars.count > 800 {
            let chars = Array(rows[index].text.unicodeScalars)
            let start = chars.firstIndex(where: { !KnowledgeTextContract.isWhitespace($0) }) ?? 0
            var count = 0, end = start, sentenceEnd: Int?, wordEnd: Int?
            for offset in start..<chars.count {
                let char = chars[offset], whitespace = KnowledgeTextContract.isWhitespace(char)
                if !whitespace { count += 1 }
                if count > 800 { break }
                end = offset + 1
                if count >= 12 {
                    if "。！？.!?\n".unicodeScalars.contains(char) { sentenceEnd = end }
                    else if whitespace { wordEnd = offset }
                }
            }
            end = sentenceEnd ?? wordEnd ?? end
            while end > start, KnowledgeTextContract.isWhitespace(chars[end - 1]) { end -= 1 }
            quote = String(String.UnicodeScalarView(chars[start..<end]))
            span = ["unit_index": index, "start_character": start, "end_character": end]
        }
        guard (12...800).contains(KnowledgeTextContract.compact(quote).unicodeScalars.count) else {
            throw KnowledgeSpineError.invalid("\(field) display excerpt must contain 12 to 800 nonspace characters")
        }
        var result = item
        var evidence: [String: Any] = ["version": "complete-units-v1", "display_unit_index": index,
                                      "units": rows.map(\.json)]
        if let span {
            evidence["display_span"] = [span]
            evidence["display_span_coordinate"] = "unit-text-unicode-codepoints-v1"
        }
        result["source_evidence"] = evidence
        result["source_quote"] = quote
        result["source_quote_kind"] = "display_excerpt"
        result.removeValue(forKey: "display_source_index")
        return result
    }
}
