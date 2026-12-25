import Foundation

/// A lifecycle pause stops new work without cancelling submitted peers.
enum KnowledgeExecutionPause: Error { case foregroundRequired }

/// Shared two-slot execution for independent cleanup/editor batches. Results
/// stay in source order; independent failures drain already-submitted peers.
enum KnowledgeBatchExecution {
    static func run<Output>(count: Int, concurrency: Int,
                            perform: @escaping (Int) async throws -> Output) async throws -> [Output] {
        guard count > 0 else { return [] }
        return try await withThrowingTaskGroup(of: (Int, Output).self) { group in
            var ordered = Array<Output?>(repeating: nil, count: count), next = 0
            for index in 0..<min(max(1, min(2, concurrency)), count) {
                group.addTask { (index, try await perform(index)) }; next += 1
            }
            var rejected: Error?
            do {
                while let completion = await group.nextResult() {
                    try Task.checkCancellation()
                    switch completion {
                    case .success(let (index, result)): ordered[index] = result
                    case .failure(let error):
                        guard canDrain(error) else { throw error }
                        if rejected == nil { rejected = error }
                    }
                    if rejected == nil, next < count {
                        let index = next; next += 1
                        group.addTask { (index, try await perform(index)) }
                    }
                }
            } catch { group.cancelAll(); throw error }
            try Task.checkCancellation()
            if let rejected { throw rejected }
            return try ordered.map {
                guard let value = $0 else { throw KnowledgeStepError.conflict }
                return value
            }
        }
    }

    private static func canDrain(_ error: Error) -> Bool {
        if error is KnowledgeExecutionPause { return true }
        if error as? KnowledgeStepError == .terminal { return true }
        guard let stage = error as? KnowledgeStageError else { return false }
        switch stage {
        case .invalidOutput, .incompleteResponse, .emptyResponse, .httpStatus, .providerRejected,
             .requestTimedOut, .localEndpointTimedOut, .connectionLost, .generationFailed, .measurementFailed:
            // Draining does not retry the failed/unknown request. A submitted
            // peer can still persist its response; no new batches are scheduled.
            return true
        default: return false // Cancellation, stale authority and storage fail closed.
        }
    }
}
