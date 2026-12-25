import Foundation

/// Deterministic production validate_reading_edits; faithful display is selected by prompt contract.
enum KnowledgeReadingEditValidation {
    static func validate(_ output: [String: Any], items: [[String: Any]],
                         faithfulHighlightDisplay: Bool = false, requirePublishableSupport: Bool = false) throws -> [String: Any] {
        guard let edits = output["edits"] as? [Any], edits.count == items.count else {
            throw KnowledgeSpineError.invalid("Reading editor must retain every item")
        }
        var result = output
        result["edits"] = try zip(items, edits).map { item, value -> [String: Any] in
            guard let id = item["id"] as? String, let kind = item["kind"] as? String,
                  let draft = item["draft"] as? [String: Any], let rows = item["source"] as? [[String: Any]] else {
                recordSourceRejection(.packetShape)
                throw KnowledgeSpineError.invalid("Reading editor requires valid source packets")
            }
            guard var edit = value as? [String: Any], let editID = edit["id"] as? String,
                  KnowledgeTextContract.equal(id, editID) else {
                throw KnowledgeSpineError.invalid("Reading editor changed item identity or order")
            }
            var source: [Int: String] = [:]
            for row in rows {
                guard let index = try? KnowledgeSpinePlan.sourceIndex(row["source_index"], field: id, count: Int.max),
                      let text = row["text"] as? String else {
                    recordSourceRejection(.packetShape)
                    throw KnowledgeSpineError.invalid("Reading editor requires valid source packets")
                }
                source[index] = text
            }
            let values = edit["source_indices"] as? [Any]
            let indices = values?.compactMap { try? KnowledgeSpinePlan.sourceIndex($0, field: id, count: Int.max) } ?? []
            guard let values, !values.isEmpty, indices.count == values.count,
                  indices.allSatisfy({ source[$0] != nil }), Set(indices).count == indices.count else {
                let reason: ProcessingDiagnosticJournal.Detail.SourceRejection
                if values == nil || values?.isEmpty == true { reason = .missingIndices }
                else if indices.count != values?.count { reason = .invalidIndexValue }
                else if indices.contains(where: { source[$0] == nil }) { reason = .outOfPacketIndices }
                else { reason = .duplicateIndices }
                recordSourceRejection(reason, source: source, selected: indices)
                // Preserve known allowed positions without leaking arbitrary model JSON into errors.
                throw KnowledgeSpineError.invalid("Reading editor \(id) needs nonempty unique source_indices from its supplied source; allowed \(source.keys.sorted())")
            }
            if kind == "highlights" && (indices[0] > indices[indices.count - 1]
                || indices.enumerated().contains(where: { $0.element != indices[0] + $0.offset })) {
                recordSourceRejection(.highlightOrder, source: source, selected: indices)
                throw KnowledgeSpineError.invalid("Highlight source indices must be consecutive and ascending")
            }
            var content = edit["content"] as? [String: Any]
            if kind == "highlights", faithfulHighlightDisplay, let content, content["display_quote"] == nil {
                throw KnowledgeSpineError.invalid("Highlight reading editor must return a separate display_quote")
            }
            let texts = indices.map { source[$0]! }
            // These are already final-publication requirements. Enforce them while
            // the source editor can correct this item, not in the summary-only step.
            if requirePublishableSupport, ["mindmap_fact", "qa", "keywords", "highlights"].contains(kind),
               !texts.contains(where: { KnowledgeTextContract.compact($0).unicodeScalars.count >= 12 }) {
                recordSourceRejection(.displayExcerpt, source: source, selected: indices)
                throw KnowledgeSpineError.invalid("Reading editor \(id) needs a selected original support unit with at least 12 nonspace characters; do not change source text or select unrelated support")
            }
            if kind == "highlights", let current = content, current["quote_start"] != nil {
                let required: Set<String> = ["quote_start", "quote_end", "punctuation_edits", "reason"]
                let fields = Set(current.keys)
                guard fields == required || fields == required.union(["cleanup_edits"])
                    || fields == ["quote_start", "quote_end", "display_quote", "reason"] else {
                    throw KnowledgeSpineError.invalid("Highlight selection needs start, end, punctuation_edits and reason")
                }
                var quote: String
                do {
                    quote = try KnowledgeHighlightQuote.between(start: current["quote_start"]!, end: current["quote_end"]!, sources: texts)
                    if current["cleanup_edits"] == nil && current["display_quote"] == nil {
                        quote = try KnowledgeHighlightEdits.punctuate(quote, edits: current["punctuation_edits"]!)
                    }
                } catch let KnowledgeSpineError.invalid(message) {
                    throw KnowledgeSpineError.invalid("\(id): \(message)")
                }
                var converted: [String: Any] = ["quote": quote, "reason": current["reason"]!]
                if let cleanup = current["cleanup_edits"] {
                    converted["cleanup_edits"] = cleanup; converted["punctuation_edits"] = current["punctuation_edits"]!
                }
                if let display = current["display_quote"] { converted["display_quote"] = display }
                content = converted
            }
            if kind == "highlights", let current = content, current["quote_id"] != nil {
                let fields = Set(current.keys)
                let candidates = item["quote_candidates"] as? [[String: Any]] ?? []
                guard let quoteID = current["quote_id"] as? String,
                      let chosen = candidates.last(where: { ($0["quote_id"] as? String).map { KnowledgeTextContract.equal($0, quoteID) } == true }),
                      let chosenText = chosen["text"] as? String,
                      [["quote_id", "reason"], ["quote_id", "quote", "reason"],
                       ["quote_id", "punctuation_edits", "reason"], ["quote_id", "display_quote", "reason"]]
                        .contains(where: { Set($0) == fields }) else {
                    throw KnowledgeSpineError.invalid("\(id): choose one supplied quote_id and reason")
                }
                guard var quote = (current["quote"] ?? chosenText) as? String else {
                    throw KnowledgeSpineError.invalid("\(id): selected quote must be text")
                }
                if let punctuation = current["punctuation_edits"] {
                    quote = try KnowledgeHighlightEdits.punctuate(quote, edits: punctuation)
                }
                if !KnowledgeTextContract.equal(quote, chosenText) {
                    do {
                        let selected = try KnowledgeHighlightQuote.select(quote: quote, sources: [chosenText])
                        let original = try KnowledgeHighlightQuote.select(quote: chosenText, sources: [chosenText])
                        guard let span = selected["display_span"] as? [[String: Int]],
                              span == original["display_span"] as? [[String: Int]] else {
                            throw KnowledgeSpineError.invalid("quote must retain the whole chosen candidate")
                        }
                    } catch let KnowledgeSpineError.invalid(message) {
                        // Do not put complete source quotations in provider-facing error logs.
                        throw KnowledgeSpineError.invalid("\(id): \(message); selected \(quoteID); keep every source word, including repetitions")
                    }
                }
                var converted: [String: Any] = ["quote": quote, "reason": current["reason"]!]
                if let display = current["display_quote"] { converted["display_quote"] = display }
                content = converted
            }
            var displayFields: Set<String> = []
            if kind == "highlights", content?["cleanup_edits"] != nil { displayFields = ["cleanup_edits", "punctuation_edits"] }
            if kind == "highlights", content?["display_quote"] != nil {
                displayFields.insert("display_quote")
                if faithfulHighlightDisplay {
                    displayFields.formUnion(["display_mode", "display_context_indices"])
                    content?["display_mode"] = "faithful_edit"
                    content?["display_context_indices"] = source.keys.sorted()
                }
            }
            guard let content, Set(content.keys).subtracting(displayFields) == Set(draft.keys) else {
                throw KnowledgeSpineError.invalid("Reading editor changed content fields")
            }
            guard content.allSatisfy({ key, value in
                displayFields.contains(key) || (value as? String).map { !KnowledgeTextContract.trim($0).isEmpty } == true
            }) else { throw KnowledgeSpineError.invalid("Reading editor returned empty content") }
            if requirePublishableSupport, kind == "mindmap_fact" {
                _ = try KnowledgeSpinePlan.text(content["name"], field: id, maximum: 1200)
            }
            if kind == "highlights", content["quote"] != nil {
                do { _ = try KnowledgeHighlightRenderer.render(item: content, sources: texts) }
                catch let KnowledgeSpineError.invalid(message) {
                    throw KnowledgeSpineError.invalid("\(id): \(message); copy the exact continuous source wording")
                }
            }
            edit["content"] = content
            return edit
        }
        return result
    }

    /// Typed rejection facts distinguish bad model indices from a packet with no
    /// usable display anchor. Never record item names, indices or source text.
    private static func recordSourceRejection(_ reason: ProcessingDiagnosticJournal.Detail.SourceRejection,
                                              source: [Int: String] = [:], selected: [Int] = []) {
        let lengths = source.mapValues { KnowledgeTextContract.compact($0).unicodeScalars.count }
        let excerpts = Set(lengths.keys.filter { lengths[$0]! >= 12 })
        ProcessingTrace.record(.sourceSupportRejected, .init(validation: .sourceSupport, sourceRejection: reason,
            availableSupportCount: source.count, selectedSupportCount: selected.count,
            availableExcerptCount: excerpts.count, selectedExcerptCount: Set(selected).intersection(excerpts).count,
            minimumSourceCharacters: lengths.values.min(), maximumSourceCharacters: lengths.values.max()))
    }
}
