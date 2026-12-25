import Foundation

/// Same activity vocabulary as the Web processing surface.
/// Percentages are estimates; completed/total batches are durable facts.
public struct KnowledgeProgress: Codable, Sendable {
    public let activity: String
    public var progress: Int
    public var batchIndex: Int? = nil
    public var batchCount: Int? = nil
    public var batchCompleted: Int? = nil
    public var estimatedDurationSeconds: Int? = nil
    public var elapsedSeconds: Double? = nil
    public var startedAt: Double? = nil
}

extension LibraryDatabase {
    func knowledgeProgress(attemptID: String, status: String = "PENDING", now: Double = Date().timeIntervalSince1970) throws -> KnowledgeProgress {
        var detail = try knowledgeStageProgress(attemptID: attemptID)
        guard let attempt = try aiBundleAttempt(id: attemptID),
              let row = try query("SELECT a.created_at,e.duration,COALESCE((SELECT MAX(updated_at) FROM knowledge_steps WHERE attempt_id=a.id),a.created_at) FROM ai_bundle_attempts a JOIN episodes e ON e.id=a.episode_id WHERE a.id=?", [attemptID]).first,
              let created = row[0].flatMap(Double.init), let updated = row[2].flatMap(Double.init) else {
            throw LibraryDatabaseError.invalidInput
        }
        let started = attempt.input.processingStartedAt ?? created
        let estimate = EpisodeProcessingEstimate.calculate(status: ["PENDING", "WAITING_FOREGROUND"].contains(status) ? "RUNNING" : status,
            aiOnly: attempt.input.processingStartedAt == nil, duration: row[1].flatMap(Double.init),
            startedAt: started, updatedAt: updated, now: now)
        detail.progress = estimate.progress; detail.estimatedDurationSeconds = estimate.estimatedDurationSeconds
        detail.elapsedSeconds = estimate.elapsedSeconds; detail.startedAt = started
        return detail
    }

    private func knowledgeStageProgress(attemptID: String) throws -> KnowledgeProgress {
        let rows = try query("SELECT step_key,status,updated_at FROM knowledge_steps WHERE attempt_id=? ORDER BY created_at,step_key", [attemptID])
        func observedBatch(prefix: String, zeroBased: Bool) -> Int? {
            func index(_ row: [String?]) -> Int? {
                guard let key = row[0], key.hasPrefix(prefix),
                      let value = key.dropFirst(prefix.count).split(separator: ".").first.flatMap({ Int($0) }) else { return nil }
                return value + (zeroBased ? 1 : 0)
            }
            let active = rows.filter { $0[1] == "IN_FLIGHT" }.compactMap(index)
            if let current = active.min() { return current }
            return rows.filter { $0[1] != "READY" && $0[1] != "RETIRED" && index($0) != nil }
                .max { ($0[2].flatMap(Double.init) ?? 0) < ($1[2].flatMap(Double.init) ?? 0) }.flatMap(index)
        }
        let keys = rows.compactMap { $0[0] }
        if keys.contains(where: { $0.hasPrefix("spine.final") || $0 == "knowledge.reduce" }) {
            return .init(activity: "summarizing_content", progress: 94)
        }
        let editors = Set(keys.filter { $0.hasPrefix("spine.edit.") }.map { $0.replacingOccurrences(of: ".correction", with: "") })
        if !editors.isEmpty {
            let finished = Set(rows.filter { $0[1] == "SUCCEEDED" }.compactMap { $0[0] }
                .map { $0.replacingOccurrences(of: ".correction", with: "") }).intersection(editors).count
            return .init(activity: "editing_content", progress: 76 + 16 * finished / editors.count,
                batchIndex: observedBatch(prefix: "spine.edit.", zeroBased: true), batchCount: editors.count, batchCompleted: finished)
        }
        if keys.contains(where: { $0.hasPrefix("spine.draft") || $0.hasPrefix("knowledge.map") || $0 == "knowledge.direct" }) {
            return .init(activity: "drafting_content", progress: 70)
        }
        if keys.contains(where: { $0.hasPrefix("spine.plan") }) {
            return .init(activity: "planning_content", progress: 62)
        }
        let logical = Set(keys.filter { $0.hasPrefix("transcript.cleanup.") }.map {
            $0.components(separatedBy: ".part.")[0].replacingOccurrences(of: ".correction", with: "")
        })
        let cleanup = logical.filter { key in
            key.contains(".packet.") || !logical.contains(where: { $0.hasPrefix(key + ".packet.") })
        }.sorted { $0.localizedStandardCompare($1) == .orderedAscending }
        let succeeded = Set(rows.filter { $0[1] == "SUCCEEDED" }.compactMap { $0[0] }
            .map { $0.replacingOccurrences(of: ".correction", with: "") })
        let completed = cleanup.filter { succeeded.contains($0) ||
            (succeeded.contains($0 + ".part.1") && succeeded.contains($0 + ".part.2")) }.count
        func packetIndex(_ row: [String?]) -> Int? {
            guard let key = row[0] else { return nil }
            let base = key.components(separatedBy: ".part.")[0].replacingOccurrences(of: ".correction", with: "")
            return cleanup.firstIndex(of: base).map { $0 + 1 }
        }
        let active = rows.filter { $0[1] == "IN_FLIGHT" }.compactMap(packetIndex).min()
        let latest = rows.filter { $0[1] != "READY" && $0[1] != "RETIRED" && packetIndex($0) != nil }
            .max { ($0[2].flatMap(Double.init) ?? 0) < ($1[2].flatMap(Double.init) ?? 0) }.flatMap(packetIndex)
        return .init(activity: "cleaning_transcript", progress: 55 + (cleanup.isEmpty ? 0 : 6 * completed / cleanup.count),
            batchIndex: active ?? latest,
            batchCount: cleanup.isEmpty ? nil : cleanup.count,
            batchCompleted: cleanup.isEmpty ? nil : completed)
    }
}
