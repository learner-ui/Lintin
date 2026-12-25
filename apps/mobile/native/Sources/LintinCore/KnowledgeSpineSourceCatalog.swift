import Foundation

/// Production positional catalog. Persistent source IDs are deliberately not part of this DTO.
enum KnowledgeSpineSourceCatalog {
    /// Text is supplied by the native transcript adapter, not coerced from model JSON values.
    struct Source {
        let text: String
        let startSeconds: Any
    }

    static func build(sources: [Source], excerptCharacters: Int = 120,
                      constraints: [String] = []) throws -> [[String: Any]] {
        guard excerptCharacters >= 16 else {
            throw KnowledgeSpineError.invalid("Spine source catalog excerpt bound is invalid")
        }
        let fullText = constraints.contains("full_planning_source_catalog")
        var catalog: [[String: Any]] = []
        for (index, source) in sources.enumerated() {
            let text = KnowledgeTextContract.trim(source.text)
            if text.isEmpty { continue }
            catalog.append([
                "source_index": index,
                "start_seconds": KnowledgeSpinePlan.timestamp(source.startSeconds),
                // The production service restores the untouched text after catalog filtering.
                "text": fullText ? source.text : excerpt(text, maximum: excerptCharacters)
            ])
        }
        guard !catalog.isEmpty else {
            throw KnowledgeSpineError.invalid("Spine source catalog requires transcript segments")
        }
        return catalog
    }

    private static func excerpt(_ value: String, maximum: Int) -> String {
        var count = 0
        var result = String.UnicodeScalarView()
        for scalar in value.unicodeScalars {
            result.append(scalar)
            if !KnowledgeTextContract.isWhitespace(scalar) { count += 1 }
            if count >= maximum { break }
        }
        return String(result)
    }
}
