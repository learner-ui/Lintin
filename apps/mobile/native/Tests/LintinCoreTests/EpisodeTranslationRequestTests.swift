import Foundation
import XCTest
@testable import LintinCore

final class EpisodeTranslationRequestTests: XCTestCase {
    private let browserID = "aeb7de48-954a-4f66-b170-c95e9c54c41d"

    func testBrowserAndFoundationUUIDsIdentifyTheSameRequest() throws {
        for id in [browserID, browserID.uppercased(), "Aeb7De48-954a-4f66-b170-c95e9c54c41d"] {
            let request = try EpisodeTranslationRequest(languageCode: "en", capabilityID: "current-capability",
                requestID: id, confirmed: true)
            XCTAssertEqual(request.requestID, browserID.uppercased())
            XCTAssertEqual(request.languageCode, "en")
            XCTAssertEqual(request.capabilityID, "current-capability")
        }
    }

    func testInvalidArgumentsHaveDistinctErrorsBeforeSubmission() throws {
        for confirmed: Bool? in [false, nil] {
            XCTAssertThrowsError(try EpisodeTranslationRequest(languageCode: "en", capabilityID: "current",
                requestID: browserID, confirmed: confirmed)) {
                XCTAssertEqual($0 as? EpisodeTranslationError, .confirmationRequired)
            }
        }
        for id: String? in [nil, "", "not-a-uuid", browserID + " ", String(browserID.dropLast())] {
            XCTAssertThrowsError(try EpisodeTranslationRequest(languageCode: "en", capabilityID: "current",
                requestID: id, confirmed: true)) {
                XCTAssertEqual($0 as? EpisodeTranslationError, .invalidRequest)
            }
        }
        for language: String? in [nil, "fr", ""] {
            XCTAssertThrowsError(try EpisodeTranslationRequest(languageCode: language, capabilityID: "current",
                requestID: browserID, confirmed: true)) {
                XCTAssertEqual($0 as? EpisodeTranslationError, .invalidRequest)
            }
        }
        for capability: String? in [nil, "", " "] {
            XCTAssertThrowsError(try EpisodeTranslationRequest(languageCode: "en", capabilityID: capability,
                requestID: browserID, confirmed: true)) {
                XCTAssertEqual($0 as? EpisodeTranslationError, .modelUnavailable)
            }
        }
    }
}
