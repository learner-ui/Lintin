#if os(iOS)
import UIKit
import XCTest
@testable import LintinCore

final class NativeProcessingActivityTests: XCTestCase {
    @MainActor func testLeasePreservesOriginalSettingAndDoesNotReleaseNewerWork() {
        let original = false
        var idleSetting = original
        let lease = NativeProcessingActivity(read: { idleSetting }, write: { idleSetting = $0 })
        lease.set("first", active: true); lease.set("second", active: true)
        XCTAssertTrue(idleSetting)
        lease.set("first", active: false); lease.set("first", active: false)
        XCTAssertTrue(idleSetting)
        lease.set("second", active: false)
        XCTAssertEqual(idleSetting, original)
    }
}
#endif
