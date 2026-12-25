import Foundation

/// A process-lifetime budget: a successful load must not reset a crash loop.
public struct WebContentRecoveryPolicy: Sendable {
    public private(set) var automaticRecoveries = 0
    public private(set) var terminations = 0
    public private(set) var manualRetries = 0
    public init() {}

    public mutating func contentTerminated() -> Bool {
        terminations += 1
        guard automaticRecoveries < 2 else { return false }
        automaticRecoveries += 1
        return true
    }

    /// A deliberate retry permits one load, not another automatic retry budget.
    public mutating func manualRetry() {
        automaticRecoveries = 2
        manualRetries += 1
    }
}
