import Foundation

/// Source selection belongs here; evidence display never borrows an unselected support unit.
enum KnowledgeSpineSupport {
    struct Source {
        let id: String
        let text: String
        let startSeconds: Any

        var json: [String: Any] { ["id": id, "text": text, "start_seconds": startSeconds] }
    }

    static func attach(to original: [String: Any], authored: [String: Any], field: String,
                       start: Int, end: Int, owner: [Any], sources: [Source]) throws -> [String: Any] {
        guard let rawIndices = authored["source_indices"] as? [Any], !rawIndices.isEmpty else {
            throw KnowledgeSpineError.invalid("\(field) requires complete source_indices")
        }
        var indices: [Int] = []
        for value in rawIndices {
            guard let index = try? KnowledgeSpinePlan.sourceIndex(value, field: field, count: sources.count),
                  index >= start, index <= end else {
                // Keep the field/window diagnostic without echoing arbitrary model JSON into errors.
                throw KnowledgeSpineError.invalid("\(field) source indices lie outside permitted window [\(start), \(end)]")
            }
            indices.append(index)
        }
        guard Set(indices).count == indices.count else {
            throw KnowledgeSpineError.invalid("\(field) repeats source indices")
        }
        guard !["source_quote", "source_evidence", "source_quote_kind", "source_segment_ids"].contains(where: { authored[$0] != nil }) else {
            throw KnowledgeSpineError.invalid("\(field) cannot author server-owned evidence")
        }
        let rows: [KnowledgeEvidenceExcerpt.Unit] = try indices.map { index in
            let source = sources[index]
            guard !KnowledgeTextContract.trim(source.text).isEmpty, !source.id.isEmpty else {
                throw KnowledgeSpineError.invalid("\(field) references an empty source")
            }
            return KnowledgeEvidenceExcerpt.Unit(text: source.text, startSeconds: source.startSeconds,
                sourceSegmentIDs: [source.id], ownerTopic: owner)
        }
        var result = original
        result.removeValue(forKey: "source_indices")
        guard let displayIndex = rows.firstIndex(where: {
            (12...800).contains(KnowledgeTextContract.compact($0.text).unicodeScalars.count)
        }) ?? rows.firstIndex(where: { KnowledgeTextContract.compact($0.text).unicodeScalars.count >= 12 }) else {
            throw KnowledgeSpineError.invalid("\(field) has no selected support usable as a display excerpt")
        }
        result = try KnowledgeEvidenceExcerpt.attach(to: result, rows: rows, field: field,
            displayUnitIndex: displayIndex, allowLongUnit: true)
        result["source_segment_ids"] = indices.map { sources[$0].id }
        result["start_seconds"] = rows[displayIndex].startSeconds
        if field.hasPrefix("highlights "), authored["quote"] != nil {
            let selected = try KnowledgeHighlightRenderer.render(item: authored, sources: rows.map(\.text))
            result["text"] = selected["text"]
            result["source_quote"] = selected["source_quote"]
            var evidence = result["source_evidence"] as! [String: Any]
            evidence["display_unit_index"] = selected["display_unit_index"]
            evidence["display_span"] = selected["display_span"]
            evidence["display_span_coordinate"] = "unit-text-unicode-codepoints-v1"
            if let cleanup = selected["display_cleanup"] { evidence["display_cleanup"] = cleanup }
            if var rendition = selected["display_rendition"] as? [String: Any] {
                let contextValue: Any = authored["display_context_indices"] ?? indices
                guard let context = contextValue as? [Any], !context.isEmpty else {
                    throw KnowledgeSpineError.invalid("Highlight display context needs original source rows")
                }
                rendition["context_units"] = try context.map { value -> [String: Any] in
                    guard let index = try? KnowledgeSpinePlan.sourceIndex(value, field: field, count: sources.count) else {
                        throw KnowledgeSpineError.invalid("Highlight display context needs original source rows")
                    }
                    let source = sources[index]
                    return ["text": source.text, "start_seconds": source.startSeconds, "source_segment_ids": [source.id]]
                }
                evidence["display_rendition"] = rendition
            }
            result["source_evidence"] = evidence
            for key in ["cleanup_edits", "punctuation_edits", "display_quote", "display_mode", "display_context_indices", "quote"] {
                result.removeValue(forKey: key)
            }
            result["start_seconds"] = rows[selected["display_unit_index"] as! Int].startSeconds
        }
        return result
    }
}
