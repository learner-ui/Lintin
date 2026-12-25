import Foundation

/// The existing transcript.cleanup contract: proposed prose is advisory. Only
/// individually supported patches, plus lossless punctuation/numbers, can publish.
enum TranscriptCleanupValidation {
    typealias N = TranscriptCleanupNumbers
    private static func reject(_ reason: ProcessingDiagnosticJournal.Detail.Validation) throws -> Never {
        if ProcessingTrace.context != nil { ProcessingTrace.record(.validationFailed, .init(failure: .invalidOutput, validation: reason)) }
        throw KnowledgeStageError.invalidOutput
    }
    static func normalize(_ value: String) -> String { KnowledgeHighlightText.normalize(value) }
    static func fold(_ value: String) -> String { value.folding(options: .caseInsensitive, locale: Locale(identifier: "en_US_POSIX")) }
    static func markdown(_ value: String) -> Bool {
        N.has("(?:^|\\n)\\s*(?:" + String(repeating: String(UnicodeScalar(96)), count: 3) + "|#{1,6}\\s|\\[\\d+\\])", value)
    }
    static func text(_ value: Any?, min: Int = 1, max: Int) throws -> String {
        guard let value = value as? String, (min...max).contains(value.unicodeScalars.count) else { throw KnowledgeStageError.invalidOutput }
        return value
    }
    static func confidence(_ value: Any?) throws -> Double {
        let number = (value as? NSNumber)?.doubleValue ?? (value as? String).flatMap(Double.init)
        guard let number, number.isFinite, (0...1).contains(number) else { throw KnowledgeStageError.invalidOutput }
        return number
    }
    private static func requiredText(_ value: Any?, max: Int, reason: ProcessingDiagnosticJournal.Detail.Validation) throws -> String {
        do { return try text(value, max: max) }
        catch { try reject(reason) }
    }
    private static func change(_ value: Any) -> (patch: [String: Any]?, fields: [String]) {
        guard let value = value as? [String: Any] else { return (nil, [""]) }
        var patch: [String: Any] = [:], fields: [String] = []
        for key in ["source", "target"] {
            do { patch[key] = try text(value[key], max: 2000) } catch { fields.append(key) }
        }
        for (key, choices) in [("type", ["entity", "homophone", "numeric_format", "punctuation", "token_merge"]),
                              ("evidence", ["episode_context", "verified_context", "glossary", "deterministic_rule", "web_verified", "uncertain"])] {
            let string = (value[key] as? String).map(KnowledgeTextContract.trim)
            if let string, choices.contains(string) { patch[key] = string } else { fields.append(key) }
        }
        do { patch["confidence"] = try confidence(value["confidence"]) } catch { fields.append("confidence") }
        // Pydantic reports in declaration order, not in the order of checks above.
        fields.sort { ["source", "target", "type", "confidence", "evidence"].firstIndex(of: $0)! < ["source", "target", "type", "confidence", "evidence"].firstIndex(of: $1)! }
        for key in ["evidence_urls", "evidence_titles"] {
            let array = value[key] ?? [String]()
            if let list = array as? [Any], list.count <= 4 {
                for (index, item) in list.enumerated() where !(item is String) { fields.append("\(key).\(index)") }
                patch[key] = list
            } else { fields.append(key) }
        }
        return (fields.isEmpty ? patch : nil, fields)
    }
    private static func entity(_ value: Any) throws -> [String: Any] {
        guard let value = value as? [String: Any] else { throw KnowledgeStageError.invalidOutput }
        return try ["segment_id": text(value["segment_id"], max: 80),
                    "source_text": text(value["source_text"], max: 160), "candidate_text": text(value["candidate_text"], max: 160),
                    "context_hint": text(value["context_hint"] ?? "", min: 0, max: 240), "confidence": confidence(value["confidence"])]
    }

    /// difflib.SequenceMatcher(autojunk=False): longest contiguous matches, earliest
    /// source/target tie breaking, recursively partitioned. Uses Unicode codepoints.
    static func suspicious(_ source: String, _ corrected: String) -> Bool {
        let a = Array(N.compact(source).unicodeScalars), b = Array(N.compact(corrected).unicodeScalars)
        guard !a.isEmpty, !b.isEmpty else { return true }
        var positions: [Unicode.Scalar: [Int]] = [:]
        for (index, scalar) in b.enumerated() { positions[scalar, default: []].append(index) }
        var queue = [(0, a.count, 0, b.count)], matched = 0
        while let (alo, ahi, blo, bhi) = queue.popLast() {
            var bestI = alo, bestJ = blo, size = 0, previous: [Int: Int] = [:]
            for i in alo..<ahi {
                var next: [Int: Int] = [:]
                for j in positions[a[i], default: []] where j >= blo && j < bhi {
                    let k = previous[j - 1, default: 0] + 1; next[j] = k
                    if k > size { bestI = i-k+1; bestJ = j-k+1; size = k }
                }
                previous = next
            }
            if size > 0 {
                matched += size
                if alo < bestI && blo < bestJ { queue.append((alo, bestI, blo, bestJ)) }
                if bestI+size < ahi && bestJ+size < bhi { queue.append((bestI+size, ahi, bestJ+size, bhi)) }
            }
        }
        return 2 * Double(matched) / Double(a.count + b.count) < (a.count <= 12 ? 0.40 : 0.56)
            || Double(b.count) > max(Double(a.count) * 1.9, Double(a.count + 120))
    }

    static func shapeFailure(_ value: Any) -> ProcessingDiagnosticJournal.Detail.Validation? {
        guard let value = value as? [String: Any] else { return .transcriptObject }
        guard let rows = value["segments"] else { return .transcriptSegmentsMissing }
        guard let segments = rows as? [[String: Any]] else { return .transcriptSegmentsType }
        guard (1...5000).contains(segments.count) else { return .transcriptSegmentsCount }
        guard let entities = (value["entity_candidates"] ?? [Any]()) as? [Any] else { return .transcriptEntityContainer }
        return entities.count > 48 ? .transcriptEntityCount : nil
    }

    static func validate(_ payload: Any, sources: [[String: Any]], context: [String] = []) throws -> [String: Any] {
        if let reason = shapeFailure(payload) { try reject(reason) }
        let payload = payload as! [String: Any], segments = payload["segments"] as! [[String: Any]]
        let entityValues = (payload["entity_candidates"] ?? [Any]()) as! [Any]
        var candidates: [[String: Any]] = [], rejectedEntities: [[String: Any]] = []
        for (index, value) in entityValues.enumerated() {
            do { candidates.append(try entity(value)) }
            catch { rejectedEntities.append(["candidate_index": index, "reason": "invalid entity annotation"]) }
        }
        var rows: [String: (String, [[String: Any]])] = [:]
        var ids: [String] = [], rejected: [[String: Any]] = [], rejectedSegments: [[String: String]] = []
        for item in segments {
            let id = try requiredText(item["segment_id"], max: 80, reason: .transcriptID)
            guard let rawText = item["corrected_text"] else { try reject(.transcriptTextMissing) }
            guard let text = rawText as? String else { try reject(.transcriptTextType) }
            guard text.unicodeScalars.count <= 12000 else { try reject(.transcriptTextLength) }
            let proposed = KnowledgeTextContract.trim(text)
            guard !proposed.isEmpty else { try reject(.transcriptTextEmpty) }
            guard !proposed.isEmpty, let decision = item["decision"] as? String,
                  ["changed", "unchanged"].contains(KnowledgeTextContract.trim(decision)),
                  let changes = (item["changes"] ?? [Any]()) as? [Any], changes.count <= 64, rows[id] == nil else { try reject(.transcriptFields) }
            var valid: [[String: Any]] = []
            for (index, value) in changes.enumerated() {
                let parsed = change(value)
                if let patch = parsed.patch { valid.append(patch) }
                else {
                    var entry: [String: Any] = ["segment_id": id, "change_index": index, "reason": "invalid change annotation: " + parsed.fields.joined(separator: ", ")]
                    if let raw = value as? [String: Any] { for key in ["source", "target", "type"] { entry[key] = raw[key] } }
                    rejected.append(entry)
                }
            }
            rows[id] = (proposed, valid); ids.append(id)
        }
        let expected = try sources.map { try text($0["segment_id"], max: 80) }
        guard ids.count == expected.count, Set(ids) == Set(expected) else { try reject(.transcriptCoverage) }
        let allowed = context.filter { !KnowledgeTextContract.trim($0).isEmpty }.map(normalize)
        var output: [[String: Any]] = [], sourceByID: [String: String] = [:]
        for (source, id) in zip(sources, expected) {
            let candidate = normalize((source["candidate_text"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? source["raw_text"] as? String ?? "")
            let (proposedValue, changes) = rows[id]!, proposed = normalize(proposedValue)
            guard !candidate.isEmpty, !markdown(proposed) else { try reject(.transcriptContent) }
            sourceByID[id] = candidate
            var corrected = candidate, accepted: [[String: Any]] = []
            var errors = rejected.filter { $0["segment_id"] as? String == id }.compactMap { $0["reason"] as? String }
            for patch in changes {
                let from = normalize(patch["source"] as! String), to = normalize(patch["target"] as! String)
                let kind = patch["type"] as! String, score = patch["confidence"] as! Double
                var error: String?
                let phonetic = try kind == "homophone" && score >= 0.95 && TranscriptCleanupPhonetics.supported(from, to)
                if patch["evidence"] as? String == "uncertain" { error = "uncertain correction" }
                else if ["entity", "homophone"].contains(kind) && !phonetic {
                    if N.has(#"[A-Za-z]\s*(?:等|的|和|与|将|此前)$"#, from) && N.full(#"[A-Za-z][A-Za-z .'-]*"#, to) { error = "entity correction removes adjacent spoken words" }
                    else if score < 0.9 || !allowed.contains(where: { $0.range(of: to, options: .literal) != nil }) {
                        if !from.isEmpty && !to.isEmpty {
                            do { candidates.append(try entity(["segment_id": id, "source_text": from, "candidate_text": to, "confidence": score])) }
                            catch { rejectedEntities.append(["segment_id": id, "reason": "unsupported entity candidate outside bounds"]) }
                        }
                        error = "entity target is not supported by local evidence"
                    }
                } else if kind == "token_merge" && !TranscriptCleanupText.tokenMerge(from, to) { error = "token merge changes token content" }
                else if kind == "numeric_format" && !N.lossless(from, to) { error = "numeric value changed" }
                else if kind == "punctuation" && !TranscriptCleanupText.punctuation(from, to) { error = "punctuation change alters text" }
                let replayed = error == nil ? TranscriptCleanupText.replay(corrected, [patch]) : nil
                if error == nil {
                    if let replayed {
                        if kind == "numeric_format" && !N.lossless(corrected, replayed) { error = "numeric patch changes surrounding expression" }
                        else if suspicious(candidate, replayed) { error = "rewrote too much content" }
                    } else { error = "declared changes do not reproduce corrected text" }
                }
                if let error {
                    errors.append(error); var entry = patch; entry["segment_id"] = id; entry["reason"] = error; rejected.append(entry)
                } else if let replayed, replayed != corrected { corrected = replayed; accepted.append(patch) }
            }
            if corrected != proposed && TranscriptCleanupText.punctuation(corrected, proposed) {
                accepted.append(["source": corrected, "target": proposed, "type": "punctuation", "confidence": 1.0, "evidence": "deterministic_rule"]); corrected = proposed
            } else if corrected != proposed && errors.isEmpty { errors.append("missing change evidence") }
            if let first = errors.first { rejectedSegments.append(["segment_id": id, "reason": first]) }
            let (formatted, numeric) = N.format(corrected); accepted += numeric
            output.append(["segment_id": id, "corrected_text": formatted,
                           "decision": candidate != corrected || formatted != corrected ? "changed" : "unchanged", "changes": accepted])
        }
        var entities: [[String: Any]] = [], seen = Set<[String]>()
        for item in candidates {
            let id = item["segment_id"] as! String, from = normalize(item["source_text"] as! String), to = normalize(item["candidate_text"] as! String)
            let key = [id, fold(from), fold(to)]
            guard let source = sourceByID[id], source.range(of: from, options: .literal) != nil,
                  fold(from) != fold(to), !markdown(to), !seen.contains(key) else { continue }
            seen.insert(key)
            entities.append(["segment_id": id, "source_text": from, "candidate_text": to,
                             "context_hint": String(normalize(item["context_hint"] as! String).unicodeScalars.prefix(240)), "confidence": item["confidence"]!])
        }
        var result: [String: Any] = ["segments": output, "rejected_segments": rejectedSegments, "rejected_changes": rejected,
                "entity_candidates": entities, "reordered_segments": ids != expected]
        if !rejectedEntities.isEmpty {
            result["rejected_entity_candidates"] = rejectedEntities
            if ProcessingTrace.context != nil {
                ProcessingTrace.record(.annotationRejected, .init(validation: .transcriptEntity, rejectedAnnotationCount: rejectedEntities.count))
            }
        }
        return result
    }
}
