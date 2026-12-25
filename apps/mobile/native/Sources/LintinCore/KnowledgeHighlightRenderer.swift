import Foundation

enum KnowledgeHighlightRenderer {
    static func render(item: [String: Any], sources: [String]) throws -> [String: Any] {
        var selected = try KnowledgeHighlightQuote.select(quote: item["quote"] ?? NSNull(), sources: sources)
        let input = KnowledgeHighlightText.normalize(item["quote"] as! String)
        if item["display_mode"] as? String == "faithful_edit" {
            guard let display = item["display_quote"] as? String,
                  (12...800).contains(KnowledgeTextContract.compact(display).unicodeScalars.count) else {
                throw KnowledgeSpineError.invalid("Highlight reading text needs a complete, nonempty thought")
            }
            let text = KnowledgeHighlightText.normalize(display)
            selected["text"] = text
            // An editorial record, not machine-proven semantic equivalence. Source selection stays intact.
            selected["display_rendition"] = ["version": "highlight-faithful-display-v1", "kind": "faithful_edit",
                                             "input_quote": input, "text": text]
        } else if let display = item["display_quote"] {
            let (text, audit) = try KnowledgeHighlightDisplay.validate(source: selected["text"] as! String, display: display)
            selected["text"] = text
            selected["display_cleanup"] = ["version": "highlight-speech-display-v2", "input_quote": input, "edits": audit]
        } else if let edits = item["cleanup_edits"] {
            let (cleaned, audit) = try KnowledgeHighlightEdits.clean(selected["text"] as! String, edits: edits)
            let punctuation = item["punctuation_edits"] ?? [Any]()
            let text = try KnowledgeHighlightEdits.punctuate(cleaned, edits: punctuation)
            guard KnowledgeTextContract.compact(text).unicodeScalars.count >= 12 else {
                throw KnowledgeSpineError.invalid("Highlight cleanup removed the complete thought")
            }
            selected["text"] = text
            selected["display_cleanup"] = ["version": "highlight-speech-cleanup-v1", "input_quote": input,
                                            "edits": audit, "punctuation_edits": punctuation]
        }
        return selected
    }
}
