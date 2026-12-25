import Foundation
import XCTest
@testable import LintinCore

final class KnowledgeDirectSourcesTests: XCTestCase {
    func testSectionsRespectCRLFMetadataAndHeadinglessContent() throws {
        let sections = KnowledgeDirectSources.sections("# Episode\r\n> Metadata\r\nIntro\r\ncontinued\r\n\r\n### Topic\r\nFirst\u{001C}second\r\n\r\nLast")
        XCTAssertEqual(sections.map(\.title), ["开场", "Topic"])
        XCTAssertEqual(sections.map(\.paragraphs), [["Intro continued"], ["First second", "Last"]])
        XCTAssertEqual(KnowledgeDirectSources.contentSections(sections).map(\.title), ["Topic"])
        XCTAssertEqual(KnowledgeDirectSources.contentSections(KnowledgeDirectSources.sections("Plain text")).map(\.title), ["逐字稿正文"])
    }

    func testAnchorsRequireUniqueExactTextAndValidSourceTimes() {
        let texts = ["Unique original passage here", "Repeated passage", "Repeated passage", "short", "Invalid source time"]
        let sources = texts.enumerated().map { KnowledgeSpineSupport.Source(id: String($0.offset), text: $0.element,
            startSeconds: $0.offset == 4 ? NSNumber(value: true) : NSNumber(value: $0.offset)) }
        let anchors = KnowledgeDirectSources.anchors(sources, transcript: "Unique\n original passage here\nRepeated passage\nRepeated passage\nshort\nInvalid source time")
        XCTAssertEqual(anchors.count, 1)
        XCTAssertEqual(anchors[0]["text"] as? String, "Unique\n original passage here")
        XCTAssertEqual(anchors[0]["segment_id"] as? String, "0")
        XCTAssertEqual(KnowledgeDirectSources.timeAnchors(sources).count, 3, "Boundary list does not require globally unique text")
        // Annotated: mixed literals need a stable element type on older toolchains.
        let cases: [Any] = [NSNumber(value: -1), NSNumber(value: Double.nan), NSNumber(value: Double.infinity), "1"]
        for time in cases {
            let invalid = KnowledgeSpineSupport.Source(id: "x", text: "Invalid source time", startSeconds: time)
            XCTAssertTrue(KnowledgeDirectSources.anchors([invalid], transcript: invalid.text).isEmpty)
            XCTAssertTrue(KnowledgeDirectSources.timeAnchors([invalid]).isEmpty)
        }
    }

    func testAnchorSamplingRetainsWholeEpisodeAndUnicodeScalarBoundaries() {
        let sources = (0..<401).map { KnowledgeSpineSupport.Source(id: String($0),
            text: String(format: "%04d", $0) + "😀 Uniquely numbered segment", startSeconds: $0) }
        let anchors = KnowledgeDirectSources.anchors(sources, transcript: sources.map(\.text).joined(separator: "\n"))
        XCTAssertEqual(anchors.count, 134)
        XCTAssertEqual(anchors.first?["segment_id"] as? String, "0")
        XCTAssertEqual(anchors.last?["segment_id"] as? String, "399")
        let long = KnowledgeSpineSupport.Source(id: "x", text: String(repeating: "😀 ", count: 80), startSeconds: 1)
        XCTAssertEqual((KnowledgeDirectSources.timeAnchors([long])[0]["text"] as! String).unicodeScalars.filter { $0 != " " }.count, 64)
    }
}
