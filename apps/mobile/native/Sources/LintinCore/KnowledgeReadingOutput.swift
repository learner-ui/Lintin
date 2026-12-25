import Foundation

/// Production materialize_reading_output. This is a projection, not bundle publication.
enum KnowledgeReadingOutput {
    static func materialize(_ raw: [String: Any], sources: [String]) throws -> [String: Any] {
        var output = raw
        _ = try indices(raw["summary_source_indices"], field: "summary", count: sources.count)
        guard let takeaways = raw["takeaways"] as? [Any], !takeaways.isEmpty else {
            throw KnowledgeSpineError.invalid("Reading takeaways must contain source-backed objects")
        }
        output["takeaways"] = try takeaways.map { value -> String in
            guard let item = value as? [String: Any], let text = item["text"] as? String,
                  !KnowledgeTextContract.trim(text).isEmpty else {
                throw KnowledgeSpineError.invalid("Reading takeaway requires text and original source indices")
            }
            _ = try indices(item["source_indices"], field: "takeaway", count: sources.count)
            return KnowledgeTextContract.trim(text)
        }
        if let value = raw["highlights"], !(value is NSNull) {
            guard let highlights = value as? [Any] else {
                throw KnowledgeSpineError.invalid("Reading highlights must contain source-backed objects")
            }
            output["highlights"] = try highlights.map { value -> [String: Any] in
                guard var item = value as? [String: Any] else {
                    throw KnowledgeSpineError.invalid("Reading highlights must contain source-backed objects")
                }
                let selected = try indices(item["source_indices"], field: "highlight", count: sources.count)
                guard selected[0] <= selected[selected.count - 1],
                      selected == Array(selected[0]...selected[selected.count - 1]) else {
                    throw KnowledgeSpineError.invalid("Highlight source indices must be consecutive and ascending")
                }
                let rows = selected.map { sources[$0] }
                if item["quote"] != nil {
                    item["text"] = try KnowledgeHighlightRenderer.render(item: item, sources: rows)["text"]
                } else {
                    item["text"] = joinOriginal(rows)
                }
                return item
            }
        }
        return output
    }

    private static func indices(_ value: Any?, field: String, count: Int) throws -> [Int] {
        let error = KnowledgeSpineError.invalid("\(field) requires nonempty unique original source indices")
        guard let values = value as? [Any], !values.isEmpty else { throw error }
        var result: [Int] = []
        for value in values {
            guard let index = try? KnowledgeSpinePlan.sourceIndex(value, field: field, count: count) else { throw error }
            result.append(index)
        }
        guard Set(result).count == result.count else { throw error }
        return result
    }

    /// Only remove Python whitespace between U+3400–U+9FFF characters in this fallback.
    /// Do not apply highlighter display normalization to full original source text.
    private static func joinOriginal(_ rows: [String]) -> String {
        let source = Array(rows.map(KnowledgeTextContract.trim).joined(separator: " ").unicodeScalars)
        var result = String.UnicodeScalarView(), index = 0
        while index < source.count {
            guard KnowledgeTextContract.isWhitespace(source[index]) else {
                result.append(source[index]); index += 1; continue
            }
            let start = index
            while index < source.count && KnowledgeTextContract.isWhitespace(source[index]) { index += 1 }
            if start == 0 || index == source.count
                || !(0x3400...0x9FFF).contains(source[start - 1].value)
                || !(0x3400...0x9FFF).contains(source[index].value) {
                result.append(contentsOf: source[start..<index])
            }
        }
        return String(result)
    }
}
