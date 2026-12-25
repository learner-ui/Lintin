import Foundation

/// Existing non-Gemini direct/map/reduce routes. Uses the real production prompts and domain
/// validators; it is not the Gemini editorial graph with a different model name.
struct KnowledgeDirectGeneration {
    let catalog: ProductionPromptCatalog
    let runner: KnowledgeStepRunner
    let profile: ProviderProfile
    let maximumOutputTokens: Int
    let maximumRequestBytes: Int

    func generate(_ input: KnowledgeSpineGeneration.Input) async throws -> KnowledgeBundleEnvelope {
        let sections = KnowledgeDirectSources.sections(input.transcript)
        let metadata = try KnowledgeDirectSources.metadata(input, sections: sections)
        let directStarted = try await runner.hasStep("knowledge.direct")
        let mapStarted = try await runner.hasStep("knowledge.map.1")
        if directStarted || (!mapStarted && input.transcript.unicodeScalars.count <= 160_000) {
            var admitted: KnowledgeStageRequest?
            do {
                let request = try makeRequest(catalog.prompt("episode.knowledge"), ["source_meta_json": json(metadata),
                    "transcript": input.transcript, "language_instructions": input.languageInstructions])
                if !directStarted { try await runner.admitForPlanning(request) }
                admitted = request
            } catch let error as KnowledgeStageError where !directStarted && [.inputLimit, .contextLimit, .requestTooLarge].contains(error) {
                // Switch only before any generation was claimed. Provider/validation failures
                // and unknown submissions must never silently start another paid route.
            }
            if let request = admitted {
                return try await runner.runEditorial(key: "knowledge.direct", request: request, maximumRequestBytes: maximumRequestBytes) { raw in
                    try envelope(KnowledgeChapterIdentity.validate(KnowledgeOutputShape.validate(raw),
                        sourceTimes: KnowledgeDirectSources.times(metadata), requireThreeLevel: true))
                }
            }
        }
        return try await mapReduce(input, sections: sections, metadata: metadata)
    }

    private func mapReduce(_ input: KnowledgeSpineGeneration.Input, sections: [KnowledgeMapChunks.Section],
                           metadata: [String: Any]) async throws -> KnowledgeBundleEnvelope {
        // Desktop `build_knowledge_map_chunks` (48,000 characters) seeds the plan; token admission may only split further.
        let desktopChunks = try KnowledgeMapChunks.build(sections: sections, outline: [])
        let pieces = desktopChunks.flatMap(\.pieces)
        var groupStart = 0
        let groups = desktopChunks.map { chunk -> Range<Int> in
            defer { groupStart += chunk.pieces.count }
            return groupStart..<(groupStart + chunk.pieces.count)
        }
        var base = metadata
        base.removeValue(forKey: "transcript_anchors"); base.removeValue(forKey: "source_time_anchors")
        var scope = metadata["knowledge_scope"] as! [String: Any]
        scope["mode"] = "map_reduce"; scope["full_transcript_sent"] = false
        scope["coverage_mode"] = "whole_episode_from_map_results"
        // This is the existing source-piece packing bound, never token admission.
        scope["map_chunk_max_chars"] = 48_000
        let mapPrompt = try catalog.prompt("episode.knowledge.map")
        func mapMetadata(_ candidate: KnowledgeTokenMapPlan.Candidate) -> [String: Any] {
            var meta = base, currentScope = scope
            currentScope["map_chunk_count"] = candidate.count; currentScope["chunk_index"] = candidate.chunk.index
            currentScope["phase"] = "map"; meta["knowledge_scope"] = currentScope
            meta["heading_timestamps"] = candidate.chunk.pieces.map { ["title": $0.title, "start_seconds": $0.startSeconds] }
            meta["transcript_anchors"] = KnowledgeDirectSources.anchors(input.sources, transcript: candidate.chunk.text)
            return meta
        }
        let plan = try await runner.planMap(sources: pieces,
            limits: .init(maximumSourceBytes: 32 * 1024 * 1024, maximumChunks: 256, maximumMeasurements: 4096), initialGroups: groups) { candidate in
                try makeRequest(mapPrompt, ["source_meta_json": json(mapMetadata(candidate)),
                    "language_instructions": input.languageInstructions, "chunk_json": json(candidate.payload)])
            }
        var results: [KnowledgeTokenMapPlan.Result] = [], runIDs: [String] = [], mapTimes: [NSNumber] = []
        // The existing durable owner permits one live claim. Preserve ordered checkpoints
        // instead of introducing a second writer or a parallel worker scheduler.
        for chunk in plan.chunks {
            let key = "knowledge.map." + String(chunk.candidate.chunk.index)
            let output = try await runner.runEditorial(key: key, request: chunk.request, maximumRequestBytes: maximumRequestBytes) { raw in
                try KnowledgeChapterIdentity.validate(KnowledgeOutputShape.validate(raw),
                    sourceTimes: KnowledgeDirectSources.times(mapMetadata(chunk.candidate)), requireThreeLevel: true)
            }
            results.append(.init(planFingerprint: plan.fingerprint, chunkIndex: chunk.candidate.chunk.index,
                requestFingerprint: chunk.request.fingerprint, output: output))
            runIDs.append(try await runner.runID(key))
            // Chapter validation already proves outline timestamps equal mindmap chapter timestamps.
            mapTimes += (output["outline"] as! [[String: Any]]).compactMap { $0["start_seconds"] as? NSNumber }
        }
        scope["map_chunk_count"] = plan.chunks.count; scope["phase"] = "reduce"; scope["map_run_ids"] = runIDs
        base["knowledge_scope"] = scope
        let request = try await runner.admitReduction(plan, results: results) { outputs in
            try makeRequest(catalog.prompt("episode.knowledge.reduce"), ["source_meta_json": json(base),
                "language_instructions": input.languageInstructions, "map_outputs_json": json(outputs)])
        }
        return try await runner.runEditorial(key: "knowledge.reduce", request: request, maximumRequestBytes: maximumRequestBytes) { raw in
            try envelope(KnowledgeChapterIdentity.validate(KnowledgeOutputShape.validate(raw),
                sourceTimes: mapTimes, requireThreeLevel: true))
        }
    }

    private func makeRequest(_ definition: ProductionPrompt, _ values: [String: String]) throws -> KnowledgeStageRequest {
        try .init(profile: profile, prompt: definition.render(values), maximumOutputTokens: maximumOutputTokens,
                  maximumRequestBytes: maximumRequestBytes)
    }
    private func json(_ value: Any) throws -> String {
        String(decoding: try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .withoutEscapingSlashes]), as: UTF8.self)
    }
    private func envelope(_ value: [String: Any]) throws -> KnowledgeBundleEnvelope {
        try .init(data: JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .withoutEscapingSlashes]))
    }
}
