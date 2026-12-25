import XCTest
@testable import LintinCore

final class ClipPaginationTests: XCTestCase {
    func testPagesAndScopedReadsIncludeOldMembersBeyondFiveHundred() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let service = try ClipService(writer: f.writer)
        let ids = (0..<501).map { String(format: "%032x", $0) }
        try f.db.transaction {
            for id in ids {
                // Metadata fixture only; this test never plays or publishes a real media file.
                try f.db.execute("INSERT INTO clips(id,episode_id,start_seconds,end_seconds,title,file_name,byte_count,duration_seconds,created_at) VALUES(?,1,0,1,'Fixture',?,1,1,'2026-10-05T00:00:00Z')", [id, id + ".m4a"])
            }
        }
        let list = try f.db.createSavedList(name: "Old clip", kind: .clips)
        _ = try f.db.moveClipToList(clipID: ids[0], listID: list.id)
        var result: [String] = [], beforeID: String?
        repeat {
            let page = try await service.list(limit: 200, beforeID: beforeID)
            result += page.map(\.id)
            beforeID = page.count == 200 ? page.last?.id : nil
        } while beforeID != nil
        XCTAssertEqual(result, Array(ids.reversed()), "equal timestamps use ID as a stable tie breaker")
        let members = try await service.list(limit: 200, listID: list.id)
        XCTAssertEqual(members.map(\.id), [ids[0]])
        let recovered = try await service.byIDs([ids[0], ids[500]])
        XCTAssertEqual(recovered.map(\.id), [ids[0], ids[500]], "queue identity order is independent of global recency")
        do { _ = try await service.byIDs([ids[0], ids[0]]); XCTFail("duplicate") } catch {}
        do { _ = try await service.byIDs([String(repeating: "f", count: 32)]); XCTFail("missing") } catch { XCTAssertEqual(error as? ClipError, .notFound) }
        do { _ = try await service.list(beforeID: "../invalid"); XCTFail("invalid cursor") } catch {}
        do { _ = try await service.list(beforeID: String(repeating: "f", count: 32)); XCTFail("deleted cursor") } catch { XCTAssertEqual(error as? ClipError, .notFound) }
    }
}
