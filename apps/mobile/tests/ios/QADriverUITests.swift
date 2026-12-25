import XCTest

/// Exploratory QA on a simulator: drives the installed app (never reinstalls or resets it) through a JSON step list
/// and saves a screenshot and/or the accessibility tree where asked. Steps (`QA_STEPS`), output folder (`QA_OUT`):
///   {"tap": "label"}                 first hittable element whose label or identifier equals the text
///   {"tapContains": "text"}          first hittable element whose label contains the text
///   {"tapXY": [0.5, 0.2]}            normalized point in the app window
///   {"type": "text"}                 type into the focused element; {"typeInto": "label", "text": "..."}
///   {"swipe": "up"|"down"|"left"|"right"}, {"scroll": [dy]} (points; positive scrolls content up)
///   {"back": true} or {"back": 400, "y": 0.3, "hold": 0}  edge-swipe back (pan speed points/s, height, hold before lift);  {"wait": 1.5};  {"waitFor": "label", "timeout": 10}
///   {"shot": "name"}                 screenshot;       {"tree": "name"}  accessibility tree text
///   {"relaunch": true}               terminate and launch the installed app (sandbox kept)
///   {"app": "com.apple.Preferences"} drive another installed app from here on (e.g. a system control for a gesture)
/// A first {"watch": true} step keeps this runner alive for up to 30 minutes. Atomically append steps to the same
/// JSON file for interactive QA without repeated XCTest startup; append {"stop": true} to finish.
final class QADriverUITests: XCTestCase {
    private var app = XCUIApplication(bundleIdentifier: "app.wind4557.anteater5891")
    private var out = URL(fileURLWithPath: NSTemporaryDirectory())
    private var log: [String] = []

    func testRunSteps() throws {
        let env = ProcessInfo.processInfo.environment
        guard let stepsPath = env["QA_STEPS"], let outPath = env["QA_OUT"] else { throw XCTSkip("QA_STEPS/QA_OUT not set") }
        out = URL(fileURLWithPath: outPath, isDirectory: true)
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        let stepsURL = URL(fileURLWithPath: stepsPath)
        var steps = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: stepsURL)) as? [[String: Any]])
        continueAfterFailure = true
        if app.state == .notRunning { app.launch() } else { app.activate() }
        defer { try? log.joined(separator: "\n").write(to: out.appendingPathComponent("log.txt"), atomically: true, encoding: .utf8) }
        let watch = steps.first?["watch"] as? Bool == true
        let deadline = Date().addingTimeInterval(30 * 60)
        var index = watch ? 1 : 0
        while index < steps.count || (watch && Date() < deadline) {
            if index >= steps.count {
                Thread.sleep(forTimeInterval: 0.3)
                if let data = try? Data(contentsOf: stepsURL),
                   let next = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] { steps = next }
                continue
            }
            let step = steps[index]
            if step["stop"] as? Bool == true { break }
            let ok = perform(step)
            log.append("\(index)\t\(ok ? "ok" : "MISS")\t\(step)")
            try log.joined(separator: "\n").write(to: out.appendingPathComponent("log.txt"), atomically: true, encoding: .utf8)
            if !ok { XCTFail("QA step \(index) missed its target; remaining steps were not run."); break }
            index += 1
        }
    }

    private func element(_ text: String, contains: Bool = false) -> XCUIElement? {
        let predicate = contains ? NSPredicate(format: "label CONTAINS %@", text)
            : NSPredicate(format: "label == %@ OR identifier == %@", text, text)
        let matches = app.descendants(matching: .any).matching(predicate)
        let window = app.windows.firstMatch.frame
        for index in 0..<min(matches.count, 40) {
            let candidate = matches.element(boundBy: index)
            // Off-screen or zero-size matches (hidden duplicates) make XCTest's hittability check fail the run.
            // XCTest's own hittability check fails the run on some WebKit nodes; an on-screen frame is enough here.
            guard candidate.exists, !candidate.frame.isEmpty, window.isEmpty || window.intersects(candidate.frame) else { continue }
            return candidate
        }
        return nil
    }

    /// An absolute point from the app origin: element-relative coordinates still run XCTest's hittability check.
    private func center(_ element: XCUIElement) -> XCUICoordinate {
        let frame = element.frame
        return app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: frame.midX, dy: frame.midY))
    }

    private func perform(_ step: [String: Any]) -> Bool {
        if let text = step["tap"] as? String { guard let target = element(text) else { return false }; center(target).tap(); return true }
        if let text = step["tapContains"] as? String { guard let target = element(text, contains: true) else { return false }; center(target).tap(); return true }
        if let point = step["tapXY"] as? [Double], point.count == 2 {
            // WKWebView can extend the application's AX frame to its document
            // height. Screen fractions must use the actual window, not that frame.
            app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: point[0], dy: point[1])).tap(); return true
        }
        if let points = step["drag"] as? [Double], points.count == 4 {
            let start = app.coordinate(withNormalizedOffset: CGVector(dx: points[0], dy: points[1]))
            let end = app.coordinate(withNormalizedOffset: CGVector(dx: points[2], dy: points[3]))
            start.press(forDuration: 0.05, thenDragTo: end); return true
        }
        if let label = step["typeInto"] as? String, let text = step["text"] as? String {
            guard let target = element(label) else { return false }
            center(target).tap(); app.typeText(text); return true
        }
        if let text = step["type"] as? String { app.typeText(text); return true }
        if let direction = step["swipe"] as? String {
            switch direction { case "up": app.swipeUp(); case "down": app.swipeDown(); case "left": app.swipeLeft(); default: app.swipeRight() }
            return true
        }
        if let delta = step["scroll"] as? [Double], let dy = delta.first {
            let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.6))
            start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: -dy))); return true
        }
        if let back = step["back"] {
            // A finger-speed pan from the screen edge (points/second; `{"back": 600}`), then a short hold before lifting.
            let speed = (back as? Double).map { $0 > 1 ? $0 : 600 } ?? 600
            let y = step["y"] as? Double ?? 0.5
            let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: y)).withOffset(CGVector(dx: 1, dy: 0))
            edge.press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: y)),
                       withVelocity: XCUIGestureVelocity(rawValue: speed), thenHoldForDuration: step["hold"] as? Double ?? 0.1); return true
        }
        if let seconds = step["wait"] as? Double { Thread.sleep(forTimeInterval: seconds); return true }
        if let label = step["waitFor"] as? String {
            let deadline = Date().addingTimeInterval(step["timeout"] as? Double ?? 10)
            while Date() < deadline { if element(label, contains: true) != nil { return true }; Thread.sleep(forTimeInterval: 0.25) }
            return false
        }
        if let name = step["shot"] as? String {
            return (try? XCUIScreen.main.screenshot().pngRepresentation.write(to: out.appendingPathComponent("\(name).png"))) != nil
        }
        if let name = step["tree"] as? String {
            return (try? app.debugDescription.write(to: out.appendingPathComponent("\(name).txt"), atomically: true, encoding: .utf8)) != nil
        }
        if step["relaunch"] != nil { app.terminate(); app.launch(); return true }
        if let bundle = step["app"] as? String { app = XCUIApplication(bundleIdentifier: bundle); app.activate(); return true }
        return false
    }
}
