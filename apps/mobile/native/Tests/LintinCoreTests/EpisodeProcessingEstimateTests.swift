import XCTest
@testable import LintinCore

final class EpisodeProcessingEstimateTests: XCTestCase {
    func testEstimatorMatchesWebAcrossDurationsAndTerminalStates() throws {
        struct Expected: Decodable { let progress: Int; let estimated_duration_seconds: Int; let elapsed_seconds: Double }
        struct Row: Decodable { let status: String; let aiOnly: Bool; let duration: Double?; let startedAt: Double; let updatedAt: Double; let now: Double; let expected: Expected }
        let url = try XCTUnwrap(Bundle.module.url(forResource: "EpisodeProgressParity", withExtension: "json", subdirectory: "Resources")
            ?? Bundle.module.url(forResource: "EpisodeProgressParity", withExtension: "json"))
        let rows = try JSONDecoder().decode([Row].self, from: Data(contentsOf: url))
        XCTAssertEqual(rows.count, 60)
        for row in rows {
            let result = EpisodeProcessingEstimate.calculate(status: row.status, aiOnly: row.aiOnly, duration: row.duration,
                startedAt: row.startedAt, updatedAt: row.updatedAt, now: row.now)
            XCTAssertEqual(result.progress, row.expected.progress)
            XCTAssertEqual(result.estimatedDurationSeconds, row.expected.estimated_duration_seconds)
            XCTAssertEqual(result.elapsedSeconds, row.expected.elapsed_seconds, accuracy: 0.0001)
        }
    }
}
