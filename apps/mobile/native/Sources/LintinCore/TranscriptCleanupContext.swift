import Foundation

extension TranscriptCleanupValidation {
    /// The production metadata-only alias pass. It never invokes external search
    /// or treats a model's claimed web_verified URL as verified evidence.
    static func applyContext(_ validated: [String: Any], terms: [String]) -> [String: Any] {
        var output = validated, applied: [[String: Any]] = []
        var segments = validated["segments"] as! [[String: Any]]
        for index in segments.indices {
            var current = normalize(segments[index]["corrected_text"] as! String)
            let scalars = Array(current.unicodeScalars)
            var candidates: [(String, String, Double)] = [], seen = Set<[String]>()
            for raw in terms {
                let term = normalize(raw), target = Array(term.unicodeScalars)
                guard target.count >= 3, target.count <= scalars.count, N.full("[" + N.han + "]+", term), current.range(of: term, options: .literal) == nil else { continue }
                for start in 0...(scalars.count - target.count) {
                    let window = Array(scalars[start..<start+target.count])
                    let source = String(String.UnicodeScalarView(window))
                    guard N.full("[" + N.han + "]+", source) else { continue }
                    let mismatches = zip(window, target).filter { $0 != $1 }.count
                    guard mismatches == 1, !seen.contains([source, term]) else { continue }
                    seen.insert([source, term])
                    candidates.append((source, term, ((1 - Double(mismatches) / Double(target.count)) * 1000).rounded(.toNearestOrEven) / 1000))
                }
            }
            // Stable ties preserve metadata/window traversal, like Python.sort.
            candidates = candidates.enumerated().sorted {
                if $0.element.0.unicodeScalars.count != $1.element.0.unicodeScalars.count { return $0.element.0.unicodeScalars.count > $1.element.0.unicodeScalars.count }
                if $0.element.2 != $1.element.2 { return $0.element.2 > $1.element.2 }
                return $0.offset < $1.offset
            }.map(\.element)
            for (source, target, confidence) in candidates where current.range(of: source, options: .literal) != nil {
                current = current.replacingOccurrences(of: source, with: target, options: .literal)
                var changes = segments[index]["changes"] as! [[String: Any]]
                changes.append(["source": source, "target": target, "type": "entity", "confidence": confidence, "evidence": "episode_context"])
                segments[index]["corrected_text"] = current; segments[index]["decision"] = "changed"; segments[index]["changes"] = changes
                applied.append(["segment_id": segments[index]["segment_id"]!, "source_text": source, "target_text": target,
                    "status": "accepted_context", "reason": "same-length CJK alias matched exact episode metadata", "confidence": confidence])
            }
        }
        output["segments"] = segments; output["context_entity_resolutions"] = applied
        return output
    }
}
