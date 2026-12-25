import XCTest

/// Installed production shell only: no bridge injection or user data mutation.
final class ViewportUITests: XCTestCase {
    func testPagePinchKeepsNavigationGeometry() {
        continueAfterFailure = false
        let app = XCUIApplication(bundleIdentifier: "app.wind4557.anteater5891")
        app.launch()
        let webView = app.webViews.firstMatch
        XCTAssertTrue(webView.waitForExistence(timeout: 30))
        let link = app.links["添加内容"].firstMatch
        XCTAssertTrue(link.waitForExistence(timeout: 20))
        let before = link.frame
        let home = app.links["首页"].firstMatch
        XCTAssertTrue(home.waitForExistence(timeout: 10))
        let navigationBefore = home.frame
        webView.pinch(withScale: 2, velocity: 1)
        webView.pinch(withScale: 0.5, velocity: -1)
        let after = link.frame
        XCTAssertEqual(before.minX, after.minX, accuracy: 1)
        XCTAssertEqual(before.minY, after.minY, accuracy: 1)
        XCTAssertEqual(before.width, after.width, accuracy: 1)
        XCTAssertEqual(before.height, after.height, accuracy: 1)
        XCTAssertTrue(app.windows.firstMatch.frame.contains(after))
        XCTAssertEqual(home.frame.minX, navigationBefore.minX, accuracy: 1)
        XCTAssertEqual(home.frame.minY, navigationBefore.minY, accuracy: 1)
        XCTAssertEqual(home.frame.width, navigationBefore.width, accuracy: 1)
        XCTAssertEqual(home.frame.height, navigationBefore.height, accuracy: 1)
        XCTAssertTrue(app.windows.firstMatch.frame.contains(home.frame))
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "page-pinch-preserves-navigation"
        shot.lifetime = .keepAlways
        add(shot)
        print("VIEWPORT_PINCH_PASSED before=\(before) after=\(after) navigationBefore=\(navigationBefore) navigationAfter=\(home.frame)")
    }
}
