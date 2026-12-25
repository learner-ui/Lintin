import Foundation

/// Reject immutable draft mistakes while the renderer can still correct them.
/// The final overview request cannot change chapter identities or evidence fields.
enum KnowledgeSpineDraftValidation {
    static func validate(_ output: [String: Any], plan: KnowledgeSpinePlan,
                         sources: [KnowledgeSpineSupport.Source], episodeTitle: String,
                         transcript: String, completeSupport: Bool) throws {
        _ = try KnowledgeSpineAssembly.assemble(output, plan: plan.json, episodeTitle: episodeTitle,
            segments: sources.map(\.json), transcript: transcript)
        _ = try KnowledgeReadingPackets.items(draft: output, plan: plan, sources: sources.map(\.text))
        guard let highlights = output["highlights"] as? [[String: Any]], highlights.allSatisfy({
            guard let quote = $0["quote"] as? String else { return false }
            return !KnowledgeTextContract.trim(quote).isEmpty
        }) else { throw KnowledgeSpineError.invalid("Highlights require a nonempty draft quote") }
        if completeSupport { try rejectAuthoredEvidence(output) }
    }

    private static func rejectAuthoredEvidence(_ value: Any) throws {
        if let object = value as? [String: Any] {
            guard !["source_quote", "source_evidence", "source_quote_kind", "source_segment_ids"]
                .contains(where: { object[$0] != nil }) else {
                throw KnowledgeSpineError.invalid("Draft cannot author server-owned evidence; use source_indices")
            }
            for child in object.values { try rejectAuthoredEvidence(child) }
        } else if let array = value as? [Any] {
            for child in array { try rejectAuthoredEvidence(child) }
        }
    }
}
