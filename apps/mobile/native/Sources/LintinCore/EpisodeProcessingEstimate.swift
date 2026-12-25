import Foundation

/// Port of jobs/episode_progress.py. This is elapsed-work estimation, never
/// provider telemetry. Only a published success can reach 100; terminal work freezes.
struct EpisodeProcessingEstimate {
    let progress: Int
    let estimatedDurationSeconds: Int
    let elapsedSeconds: Double

    static func calculate(status: String, aiOnly: Bool, duration: Double?, startedAt: Double,
                          updatedAt: Double, now: Double) -> Self {
        let budget: Int
        if let duration, duration.isFinite, duration > 0 {
            budget = Int(min(3600, max(aiOnly ? 90 : 180, duration / (aiOnly ? 12 : 4))).rounded(.toNearestOrEven))
        } else { budget = aiOnly ? 180 : 300 }
        let end = status == "RUNNING" ? now : updatedAt
        let elapsed = status == "PENDING" ? 0 : max(0, end - startedAt)
        let estimate = elapsed <= Double(budget) ? 90 * elapsed / Double(budget)
            : 90 + 9 * (1 - exp(-(elapsed - Double(budget)) / Double(budget)))
        return .init(progress: status == "SUCCEEDED" ? 100 : status == "PENDING" ? 0 : min(98, Int(estimate)),
                     estimatedDurationSeconds: budget, elapsedSeconds: (elapsed * 10).rounded(.toNearestOrEven) / 10)
    }
}
