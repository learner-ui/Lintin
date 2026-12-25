import Foundation

/// Split only independent whole source rows/items, before any generation. Every
/// final request is admitted again with its final batch index/count. No truncation.
enum KnowledgeBatchAdmission {
    struct Batch {
        let items: [[String: Any]]
        let request: KnowledgeStageRequest
    }

    static func plan(_ initial: [[[String: Any]]], maximumBatches: Int = 512,
                     makeRequest: ([[String: Any]], Int, Int) throws -> KnowledgeStageRequest,
                     admit: (KnowledgeStageRequest) async throws -> Void) async throws -> [Batch] {
        guard !initial.isEmpty, initial.allSatisfy({ !$0.isEmpty }), maximumBatches > 0,
              initial.count <= maximumBatches else { throw KnowledgeTokenPlanError.resourceLimit }
        var groups = initial, measurements = 0
        while true {
            var next: [[[String: Any]]] = [], accepted: [Batch] = [], split = false
            for (index, group) in groups.enumerated() {
                try Task.checkCancellation()
                guard measurements < 4096 else { throw KnowledgeTokenPlanError.resourceLimit }
                measurements += 1
                do {
                    let request = try makeRequest(group, index, groups.count)
                    try await admit(request)
                    accepted.append(.init(items: group, request: request)); next.append(group)
                } catch let error as KnowledgeStageError where [.inputLimit, .contextLimit, .requestTooLarge].contains(error) {
                    guard group.count > 1 else { throw error }
                    let middle = group.count / 2
                    next.append(Array(group[..<middle])); next.append(Array(group[middle...]))
                    split = true
                }
            }
            guard next.count <= maximumBatches else { throw KnowledgeTokenPlanError.resourceLimit }
            if !split { return accepted }
            groups = next
        }
    }
}
