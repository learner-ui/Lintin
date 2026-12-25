import Foundation

/// Only received malformed structure/text can split once; unknown submissions and source
/// coverage failures retain the existing fail-closed behavior.
enum TranscriptCleanupRecovery {
    static func invalidText(_ value: Any) -> Bool {
        guard let object = value as? [String: Any], let rows = object["segments"] as? [[String: Any]] else { return false }
        return rows.contains { row in
            guard let text = row["corrected_text"] as? String else { return true }
            return !(1...12000).contains(text.unicodeScalars.count) || KnowledgeTextContract.trim(text).isEmpty
        }
    }

    static func run(key: String, batch: [[String: Any]], request: KnowledgeStageRequest,
                    runner: KnowledgeStepRunner, maximumRequestBytes: Int, correctionVersion: String,
                    correctionInstructions: String,
                    makeRequest: ([[String: Any]]) throws -> KnowledgeStageRequest,
                    validate: (Any, [[String: Any]]) throws -> [String: Any]) async throws -> [String: Any] {
        let resuming = try await runner.hasStep(key + ".part.1")
        if !resuming {
            var invalidText = false
            do {
                return try await runner.runEditorial(key: key, request: request,
                    maximumRequestBytes: maximumRequestBytes, parallelBatch: true,
                    correctionInstructions: correctionInstructions, correctionVersion: correctionVersion) { value in
                    invalidText = Self.invalidText(value) || TranscriptCleanupValidation.shapeFailure(value) != nil
                    return try validate(value, batch)
                }
            } catch let error as KnowledgeStageError where error == .invalidOutput && invalidText && batch.count > 1 {
                // Both the initial result and its single correction were received.
            }
        }
        guard batch.count > 1 else { throw KnowledgeStageError.invalidOutput }
        let middle = batch.count / 2
        let parts = [Array(batch[..<middle]), Array(batch[middle...])]
        let requests = try parts.map(makeRequest)
        for (index, request) in requests.enumerated() {
            try await runner.prepare(key: key + ".part.\(index + 1)", request: request)
        }
        var results: [[String: Any]] = []
        for (index, part) in parts.enumerated() {
            try Task.checkCancellation()
            let result = try await runner.runEditorial(key: key + ".part.\(index + 1)", request: requests[index],
                maximumRequestBytes: maximumRequestBytes, parallelBatch: true,
                correctionInstructions: correctionInstructions, correctionVersion: correctionVersion) { try validate($0, part) }
            results.append(result)
        }
        return ["segments": results.flatMap { $0["segments"] as! [[String: Any]] }, "recovery_batches": results]
    }
}
