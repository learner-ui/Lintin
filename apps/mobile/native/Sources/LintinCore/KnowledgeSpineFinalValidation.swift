import CoreFoundation
import Foundation

/// Production EditorialSpineKnowledgeGeneration final validate closure.
/// Consumes an already locked plan and selected render definition; no provider,
/// publication, cache, database or UI ownership. Transformations are value copies.
enum KnowledgeSpineFinalValidation {
    static func validate(
        _ raw: [String: Any], plan: KnowledgeSpinePlan,
        sources: [KnowledgeSpineSupport.Source], episodeTitle: String,
        transcript: String, renderDefinition: ProductionPrompt
    ) throws -> [String: Any] {
        guard sources.count == plan.segmentCount else {
            throw KnowledgeSpineError.invalid("Spine source count changed after validation")
        }
        let constraints = renderDefinition.constraints
        let output = constraints.contains("reading_source_units")
            ? try KnowledgeReadingOutput.materialize(raw, sources: sources.map { $0.text }) : raw
        var finalPlan = plan.json
        if constraints.contains("source_editor_review") {
            var previews = output["chapter_previews"] as? [Any]
            if let objects = previews as? [[String: Any]] {
                guard objects.count == plan.chapters.count,
                      objects.enumerated().allSatisfy({ index, item in
                          // Python equality intentionally accepts 0.0/False as 0 here.
                          guard let value = item["chapter_index"] as? NSNumber else { return false }
                          return value.compare(NSNumber(value: index)) == .orderedSame
                      }) else {
                    throw KnowledgeSpineError.invalid("Source editor changed chapter preview identity")
                }
                previews = objects.map { $0["preview"] ?? NSNull() }
            }
            guard let texts = previews as? [String], texts.count == plan.chapters.count,
                  texts.allSatisfy({ !KnowledgeTextContract.trim($0).isEmpty }) else {
                throw KnowledgeSpineError.invalid("Source editor requires one preview per locked chapter")
            }
            finalPlan["chapters"] = zip(plan.chapters, texts).map { chapter, preview in
                var value = chapter.json
                value["preview"] = preview
                return value
            }
        }
        let assembled = try KnowledgeSpineAssembly.assemble(output, plan: finalPlan,
            episodeTitle: episodeTitle, segments: sources.map { $0.json }, transcript: transcript)
        let resolved = constraints.contains("complete_support_preserved")
            ? try KnowledgeSpineEvidence.resolve(assembled, raw: output, plan: plan, sources: sources)
            : assembled
        let times = sources.compactMap { source -> NSNumber? in
            guard let value = source.startSeconds as? NSNumber,
                  CFGetTypeID(value) != CFBooleanGetTypeID() else { return nil }
            return value
        }
        return try KnowledgeChapterIdentity.validate(KnowledgeOutputShape.validate(resolved),
            sourceTimes: times, requireThreeLevel: true)
    }
}
