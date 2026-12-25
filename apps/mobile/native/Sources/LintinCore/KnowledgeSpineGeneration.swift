import Foundation

/// Current production editorial-spine path: plan → reading draft → source copyedit
/// → final overview. Reuses the ported domain rules rather than a summary-only prompt.
/// Inputs remain Native-only. Publication belongs to the episode generation service.
struct KnowledgeSpineGeneration {
    let catalog: ProductionPromptCatalog
    let runner: KnowledgeStepRunner
    let profile: ProviderProfile
    let maximumOutputTokens: Int
    let maximumRequestBytes: Int
    var maximumConcurrentEdits = 2

    struct Input {
        let episodeTitle: String
        let transcript: String
        let languageInstructions: String
        let sourceMeta: [String: Any]
        let sources: [KnowledgeSpineSupport.Source]
    }

    func generate(_ input: Input) async throws -> KnowledgeBundleEnvelope {
        let planDefinition = try catalog.prompt("episode.knowledge.spine.plan")
        let renderDefinition = try catalog.prompt("episode.knowledge.spine.render")
        let editDefinition = try catalog.prompt("episode.knowledge.spine.edit")
        let highlightDefinition = try catalog.prompt("episode.knowledge.highlights.edit")
        let summaryDefinition = try catalog.prompt("episode.knowledge.spine.summary")
        // These are the shipped registry defaults, not the retired review-only path
        // or experimental compact-ID planner. Reject a changed manifest explicitly.
        guard planDefinition.constraints.contains("transcript_editorial_profile"),
              renderDefinition.constraints.contains("local_reading_copyedit"),
              editDefinition.constraints.contains("dedicated_highlight_copyedit"),
              summaryDefinition.constraints.contains("direct_final_overview") else {
            throw ProductionPromptError.invalidResource
        }
        let sources = input.sources
        let sourceCatalog = try KnowledgeSpineSourceCatalog.build(
            sources: sources.map { .init(text: $0.text, startSeconds: $0.startSeconds) },
            constraints: planDefinition.constraints)
        let language = input.languageInstructions
        var meta = input.sourceMeta
        meta["knowledge_scope"] = ["mode": "editorial_spine", "phase": "plan",
            "sent_character_count": input.transcript.unicodeScalars.count,
            "full_transcript_sent": true, "source_segment_count": sources.count,
            "source_catalog_count": sourceCatalog.count, "source_index_min": 0,
            "source_index_max_inclusive": sources.count - 1]
        let planRequest = try request(planDefinition, ["source_meta_json": json(meta),
            "source_catalog_json": json(sourceCatalog), "transcript": input.transcript,
            "language_instructions": language])
        let plan = try await runner.runEditorial(key: "spine.plan", request: planRequest, maximumRequestBytes: maximumRequestBytes) {
            try KnowledgeSpinePlan.validate($0, segmentCount: sources.count, planDefinition: planDefinition)
        }
        // The request fingerprint is the durable Native stage identity. It is stable
        // on resume, unlike a newly generated UUID or process-local counter.
        var scope = meta["knowledge_scope"] as! [String: Any]
        scope["phase"] = "render"; scope["spine_plan_run_id"] = planRequest.fingerprint
        meta["knowledge_scope"] = scope
        var renderPlan = plan.json
        renderPlan["chapters"] = plan.chapters.enumerated().map { ci, chapter -> [String: Any] in
            var row = chapter.json; row["chapter_index"] = ci
            row["topics"] = chapter.topics.enumerated().map { ti, topic -> [String: Any] in
                var row = topic.json; row["topic_index"] = ti; return row
            }
            return row
        }
        let renderSources = sources.enumerated().map { index, source -> [String: Any] in
            ["source_index": index, "text": source.text, "start_seconds": source.startSeconds,
             "nonspace_characters": source.text.unicodeScalars.filter { !KnowledgeTextContract.isWhitespace($0) }.count]
        }
        let draftRequest = try request(renderDefinition, ["source_meta_json": json(meta),
            "locked_spine_json": json(renderPlan), "source_catalog_json": json(renderSources),
            "transcript": input.transcript, "language_instructions": language])
        let draft = try await runner.runEditorial(key: "spine.draft", request: draftRequest, maximumRequestBytes: maximumRequestBytes) { raw in
            let output = try object(raw)
            try KnowledgeSpineDraftValidation.validate(output, plan: plan, sources: sources,
                episodeTitle: input.episodeTitle, transcript: input.transcript,
                completeSupport: renderDefinition.constraints.contains("complete_support_preserved"))
            return output
        }
        let items = try KnowledgeReadingPackets.items(draft: draft, plan: plan, sources: sources.map(\.text),
            quoteCandidates: highlightDefinition.constraints.contains("source_quote_options"),
            extendedHighlightContext: highlightDefinition.constraints.contains("extended_highlight_context"),
            sentenceQuoteOptions: highlightDefinition.constraints.contains("sentence_quote_options"))
        let initialBatches = try KnowledgeReadingPackets.batches(items, separateHighlights: true)
        // Match Web's two-worker source editor. Dependency stages remain serial;
        // durable claims, cancellation and ordered assembly remain Native-owned.
        let admitted = try await KnowledgeBatchAdmission.plan(initialBatches, makeRequest: { batch, _, _ in
            let definition = batch.first?["kind"] as? String == "highlights" ? highlightDefinition : editDefinition
            let faithful = definition.constraints.contains("faithful_highlight_display")
            let promptItems: [[String: Any]] = batch.map { item in
                if faithful {
                    let draft = item["draft"] as? [String: Any] ?? [:]
                    return ["id": item["id"]!, "source": item["source"]!,
                        "focus_source_indices": item["source_indices"]!,
                        "draft": ["quote": draft["quote"] ?? NSNull()]]
                }
                if definition.constraints.contains("source_only_highlight_selection") {
                    return item.filter { ["id", "source", "quote_candidates"].contains($0.key) }
                }
                return item
            }
            return try request(definition, ["items_json": json(promptItems), "language_instructions": language])
        }, admit: { try await runner.admitBatchForPlanning($0) })
        let batches = admitted.map(\.items), editRequests = admitted.map(\.request)
        for (index, request) in editRequests.enumerated() {
            try await runner.prepare(key: "spine.edit.\(index)", request: request)
        }
        func editBatch(_ index: Int) async throws -> [[String: Any]] {
            let batch = batches[index]
            let definition = batch.first?["kind"] as? String == "highlights" ? highlightDefinition : editDefinition
            let faithful = definition.constraints.contains("faithful_highlight_display")
            let editRequest = editRequests[index]
            let checked = try await runner.runEditorial(key: "spine.edit.\(index)", request: editRequest,
                maximumRequestBytes: maximumRequestBytes, parallelBatch: true) {
                try KnowledgeReadingEditValidation.validate(object($0), items: batch, faithfulHighlightDisplay: faithful,
                    requirePublishableSupport: renderDefinition.constraints.contains("complete_support_preserved"))
            }
            guard let batchEdits = checked["edits"] as? [[String: Any]] else { throw KnowledgeStageError.invalidOutput }
            return batchEdits
        }
        let completedEdits = try await KnowledgeBatchExecution.run(count: batches.count, concurrency: maximumConcurrentEdits, perform: editBatch)
        let edits = completedEdits.flatMap { $0 }
        let (edited, editedPlan) = try KnowledgeReadingEditApplication.apply(draft: draft, plan: plan.json, edits: edits)
        let finalPlan = try KnowledgeSpinePlan.validate(editedPlan, segmentCount: sources.count, planDefinition: planDefinition)
        var summaryPlan = finalPlan.json; summaryPlan["takeaways"] = edited["takeaways"]
        let summaryRequest = try request(summaryDefinition, ["source_meta_json": json(meta),
            "locked_spine_json": json(summaryPlan),
            "source_catalog_json": json(sources.enumerated().map { ["source_index": $0.offset, "text": $0.element.text] }),
            "transcript": input.transcript, "language_instructions": language])
        return try await runner.runEditorial(key: "spine.final", request: summaryRequest, maximumRequestBytes: maximumRequestBytes) { raw in
            let overview = try object(raw)
            var output = edited
            output["summary"] = overview["summary"] ?? NSNull()
            output["summary_source_indices"] = overview["summary_source_indices"] ?? NSNull()
            let complete = try KnowledgeSpineFinalValidation.validate(output, plan: finalPlan,
                sources: sources, episodeTitle: input.episodeTitle, transcript: input.transcript,
                renderDefinition: renderDefinition)
            return try KnowledgeBundleEnvelope(data: JSONSerialization.data(withJSONObject: complete,
                options: [.sortedKeys, .withoutEscapingSlashes]))
        }
    }

    private func request(_ definition: ProductionPrompt, _ values: [String: String]) throws -> KnowledgeStageRequest {
        try .init(profile: profile, prompt: definition.render(values), maximumOutputTokens: maximumOutputTokens,
                  maximumRequestBytes: maximumRequestBytes)
    }

    private func json(_ value: Any) throws -> String {
        guard JSONSerialization.isValidJSONObject(value) else { throw KnowledgeStageError.invalidRequest }
        return String(decoding: try JSONSerialization.data(withJSONObject: value,
            options: [.sortedKeys, .withoutEscapingSlashes]), as: UTF8.self)
    }

    private func object(_ value: Any) throws -> [String: Any] {
        guard let object = value as? [String: Any] else { throw KnowledgeStageError.invalidOutput }
        return object
    }
}
