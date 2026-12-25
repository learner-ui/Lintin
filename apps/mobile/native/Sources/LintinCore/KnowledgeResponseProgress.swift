import Foundation

/// In-memory receipt facts for the OS activity, never a saved/validated result.
/// Empty SSE heartbeats and elapsed time cannot advance this progress.
public actor KnowledgeResponseProgress {
    public static let shared = KnowledgeResponseProgress()
    private struct Transfer { let taskID: String; let expected: Int; var bytes = 0 }
    private var transfers: [UUID: Transfer] = [:]
    public struct Snapshot: Sendable {
        public let receivedBytes: Int
        public let fractionalBatches: Double
    }
    func begin(taskID: String, expectedBytes: Int) -> UUID {
        let id = UUID()
        transfers[id] = .init(taskID: taskID, expected: max(4096, expectedBytes))
        return id
    }
    func received(_ id: UUID, bytes: Int) {
        guard bytes > 0, var value = transfers[id] else { return }
        value.bytes += bytes; transfers[id] = value
    }
    func finish(_ id: UUID) { transfers[id] = nil }
    public func snapshot(taskID: String) -> Snapshot {
        let active = transfers.values.filter { $0.taskID == taskID }
        return .init(receivedBytes: active.reduce(0) { $0 + $1.bytes },
            fractionalBatches: active.reduce(0) { $0 + min(0.9, Double($1.bytes) / Double($1.expected)) })
    }
}
