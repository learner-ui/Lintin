import XCTest

/// Operates the separately built, installed app. No fake bridge or test-only product entry.
final class PilotUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "app.wind4557.anteater5891")

    override func tearDown() {
        let screenshot = XCTAttachment(screenshot: app.screenshot())
        screenshot.name = "pilot-final-state"
        screenshot.lifetime = .keepAlways
        add(screenshot)
        super.tearDown()
    }

    func testInstalledAppLibraryIsAccessible() {
        continueAfterFailure = false
        app.launch()
        XCTAssertTrue(app.webViews.firstMatch.waitForExistence(timeout: 20))
        XCTAssertTrue(app.links["添加内容"].waitForExistence(timeout: 10))
        let screenshot = XCTAttachment(screenshot: app.screenshot())
        screenshot.name = "installed-app-library"
        screenshot.lifetime = .keepAlways
        add(screenshot)
    }

    func testSharedAddContentNavigation() {
        continueAfterFailure = false
        app.launch()
        let addLink = app.links["添加内容"]
        XCTAssertTrue(addLink.waitForExistence(timeout: 30))
        let libraryAddY = addLink.frame.minY
        addLink.tap()
        XCTAssertTrue(app.staticTexts["搜索播客与节目"].waitForExistence(timeout: 15), "official Add link must navigate before querying its input")
        let search = app.searchFields["搜索播客"]
        XCTAssertTrue(search.waitForExistence(timeout: 15))
        XCTAssertFalse(app.buttons["搜索"].isEnabled)
        search.tap(); search.typeText("test")
        let done = app.toolbars.buttons.matching(NSPredicate(format: "label IN %@", ["Done", "完成"])).firstMatch
        if done.waitForExistence(timeout: 3) { done.tap() }
        XCTAssertTrue(app.buttons["搜索"].isEnabled); app.buttons["搜索"].tap()
        XCTAssertTrue(app.staticTexts["本机目录搜索尚未接入。可通过下方导入 RSS 或上传音频。"].waitForExistence(timeout: 10))
        XCTAssertLessThanOrEqual(abs(addLink.frame.minY - libraryAddY), 12, "Add page must not double the top safe-area after keyboard dismissal")
        print("PILOT_ADD_SAFE_TOP library=\(libraryAddY) add=\(addLink.frame.minY)")
        let screenshot = XCTAttachment(screenshot: app.screenshot())
        screenshot.name = "shared-add-content-search-boundary"; screenshot.lifetime = .keepAlways; add(screenshot)
        let importLink = app.links["导入"]
        XCTAssertTrue(importLink.waitForExistence(timeout: 10)); tapObservedFrame(importLink.frame)
        XCTAssertTrue(app.textFields["导入 URL"].waitForExistence(timeout: 15))
        let back = app.buttons["返回"]
        XCTAssertTrue(back.waitForExistence(timeout: 10)); tapObservedFrame(back.frame)
        XCTAssertTrue(search.waitForExistence(timeout: 15))
        let upload = app.links["上传"]
        XCTAssertTrue(upload.waitForExistence(timeout: 10)); tapObservedFrame(upload.frame)
        let choose = app.staticTexts["拖入音频，或点击选择文件"]
        XCTAssertTrue(choose.waitForExistence(timeout: 15)); tapObservedFrame(choose.frame)
        let cancel = app.descendants(matching: .any).matching(NSPredicate(format: "label IN %@", ["Cancel", "取消"])).firstMatch
        XCTAssertTrue(cancel.waitForExistence(timeout: 15)); cancel.tap()
        XCTAssertTrue(app.buttons["保存"].waitForExistence(timeout: 15))
        XCTAssertFalse(app.buttons["保存"].isEnabled)
        print("PILOT_SHARED_ADD_IMPORT_UPLOAD_PASSED")
    }

    func testSharedEpisodeOpeningAndBack() {
        continueAfterFailure = false
        app.launch()
        let title = "P2 RSS fixture 24"
        XCTAssertTrue(app.webViews.firstMatch.waitForExistence(timeout: 30))
        print("PILOT_EPISODE_LIBRARY_TREE\n\(app.debugDescription)")
        let sections = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "打开节目分区")).firstMatch
        XCTAssertTrue(sections.waitForExistence(timeout: 15)); tapObservedFrame(sections.frame)
        print("PILOT_EPISODE_SECTIONS_TREE\n\(app.debugDescription)")
        let imports = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "导入")).firstMatch
        XCTAssertTrue(imports.waitForExistence(timeout: 10)); tapObservedFrame(imports.frame)
        let entry = app.links[title].firstMatch
        XCTAssertTrue(entry.waitForExistence(timeout: 30), "use the already imported dedicated Pilot fixture")
        let libraryY = entry.frame.minY
        entry.tap()
        XCTAssertTrue(app.staticTexts[title].waitForExistence(timeout: 15))
        XCTAssertTrue(app.buttons["生成逐字稿"].waitForExistence(timeout: 15))
        let more = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "更多操作")).firstMatch
        XCTAssertTrue(more.waitForExistence(timeout: 10)); tapObservedFrame(more.frame)
        let addToList = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "加入列表")).firstMatch
        XCTAssertTrue(addToList.waitForExistence(timeout: 10)); tapObservedFrame(addToList.frame)
        let notice = app.staticTexts["本机列表分配尚未接入。"]
        XCTAssertTrue(notice.waitForExistence(timeout: 10))
        XCTAssertGreaterThan(notice.frame.minY, app.buttons["返回"].frame.minY, "notice text must remain below the safe-area header origin")
        let screenshot = XCTAttachment(screenshot: app.screenshot())
        screenshot.name = "shared-episode-opening"; screenshot.lifetime = .keepAlways; add(screenshot)
        XCTAssertTrue(app.staticTexts["本集没有提供节目说明。"].waitForExistence(timeout: 10))
        app.swipeUp()
        let shownotes = XCTAttachment(screenshot: app.screenshot())
        shownotes.name = "shared-shownotes-empty"; shownotes.lifetime = .keepAlways; add(shownotes)
        let back = app.buttons["返回"]
        XCTAssertTrue(back.waitForExistence(timeout: 10)); tapObservedFrame(back.frame)
        XCTAssertTrue(entry.waitForExistence(timeout: 15))
        XCTAssertLessThan(abs(entry.frame.minY - libraryY), 3, "shared Shell Back restores the Library anchor")
        print("PILOT_SHARED_EPISODE_OPENING_BACK_PASSED")
    }

    func testNativeUploadPickerCancel() {
        continueAfterFailure = false
        app.launch()
        let upload = app.links["上传"]
        XCTAssertTrue(upload.waitForExistence(timeout: 30))
        tapObservedFrame(upload.frame)
        let choose = app.staticTexts["拖入音频，或点击选择文件"]
        XCTAssertTrue(choose.waitForExistence(timeout: 15))
        XCTAssertFalse(app.buttons["保存"].isEnabled)
        tapObservedFrame(choose.frame)
        let cancel = app.descendants(matching: .any).matching(NSPredicate(format: "label IN %@", ["Cancel", "取消"])).firstMatch
        XCTAssertTrue(cancel.waitForExistence(timeout: 15), "real native document picker must open")
        print("PILOT_UPLOAD_PICKER_TREE\n\(app.debugDescription)")
        let screenshot = XCTAttachment(screenshot: app.screenshot())
        screenshot.name = "native-upload-picker"; screenshot.lifetime = .keepAlways; add(screenshot)
        cancel.tap()
        XCTAssertTrue(app.buttons["保存"].waitForExistence(timeout: 15))
        XCTAssertFalse(app.buttons["保存"].isEnabled)
        XCTAssertTrue(choose.exists, "cancel must not select or save a file")
    }

    /// Real WKWebView -> Bridge -> URLSession -> SQLite against an opt-in loopback RSS fixture.
    func testNativeRSSImportConfirmationAndRetry() throws {
        let url = ProcessInfo.processInfo.environment["LINTIN_PILOT_FEED_URL"] ?? ""
        try XCTSkipUnless(url.hasPrefix("http://127.0.0.1:"), "requires isolated loopback RSS server")
        continueAfterFailure = false
        app.launch()
        let entry = app.links["添加内容"]
        XCTAssertTrue(entry.waitForExistence(timeout: 30)); tapObservedFrame(entry.frame)
        let importLink = app.links["导入"]
        XCTAssertTrue(importLink.waitForExistence(timeout: 15)); tapObservedFrame(importLink.frame)
        let input = app.textFields["导入 URL"]
        XCTAssertTrue(input.waitForExistence(timeout: 15)); input.tap(); input.typeText(url)
        let done = app.toolbars.buttons.matching(NSPredicate(format: "label IN %@", ["Done", "完成"])).firstMatch
        if done.waitForExistence(timeout: 3) { done.tap() }
        app.buttons["检查导入"].tap()
        let importButton = app.buttons["导入"]
        XCTAssertTrue(importButton.waitForExistence(timeout: 10)); importButton.tap()
        XCTAssertTrue(app.buttons["公开导入"].waitForExistence(timeout: 10))
        let confirmation = XCTAttachment(screenshot: app.screenshot())
        confirmation.name = "rss-public-confirmation"; confirmation.lifetime = .keepAlways; add(confirmation)
        // Cancel only the confirmation; the underlying visibility dialog must survive.
        app.buttons["取消"].firstMatch.tap()
        XCTAssertTrue(importButton.waitForExistence(timeout: 10))
        let privateChoice = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "私有：只有你可以访问")).firstMatch
        XCTAssertTrue(privateChoice.waitForExistence(timeout: 10)); tapObservedFrame(privateChoice.frame)
        importButton.tap()
        app.buttons["私有导入"].tap()
        // Server intentionally returns 503 once. Explicit retry must reuse the durable intent.
        XCTAssertTrue(app.buttons["重试"].waitForExistence(timeout: 30)); app.buttons["重试"].tap()
        let viewImports = app.links["查看导入"]
        XCTAssertTrue(viewImports.waitForExistence(timeout: 30)); tapObservedFrame(viewImports.frame)
        let title = "P2 RSS fixture 24"
        XCTAssertTrue(app.links[title].waitForExistence(timeout: 20))
        XCTAssertFalse(app.buttons["刷新 P2 RSS fixture"].exists, "imported catalog is not a followed podcast")
        print("PILOT_FEED_PRIVATE_SAVED")
        let screenshot = XCTAttachment(screenshot: app.screenshot())
        screenshot.name = "rss-private-imports"; screenshot.lifetime = .keepAlways; add(screenshot)
        // Same RSS, fresh confirmed public intent; no extra episodes or automatic subscription.
        let secondEntry = app.links["添加内容"]
        XCTAssertTrue(secondEntry.waitForExistence(timeout: 10)); tapObservedFrame(secondEntry.frame)
        XCTAssertTrue(importLink.waitForExistence(timeout: 15)); tapObservedFrame(importLink.frame)
        let secondInput = app.textFields["导入 URL"]
        XCTAssertTrue(secondInput.waitForExistence(timeout: 15)); secondInput.tap(); secondInput.typeText(url)
        if done.waitForExistence(timeout: 3) { done.tap() }
        app.buttons["检查导入"].tap(); app.buttons["导入"].tap(); app.buttons["公开导入"].tap()
        XCTAssertTrue(app.links["查看导入"].waitForExistence(timeout: 30)); app.links["查看导入"].tap()
        XCTAssertTrue(app.links[title].waitForExistence(timeout: 15))
        app.terminate(); app.launch()
        // WKWebView exposes aria-haspopup as AX Other, like episode action menus.
        let sections = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "打开节目分区")).firstMatch
        XCTAssertTrue(sections.waitForExistence(timeout: 30)); tapObservedFrame(sections.frame)
        XCTAssertTrue(app.buttons["关闭节目分区"].waitForExistence(timeout: 10))
        let imports = app.buttons.matching(identifier: "导入").allElementsBoundByIndex.first {
            $0.isHittable && app.frame.contains($0.frame)
        }
        XCTAssertNotNil(imports); imports?.tap()
        XCTAssertTrue(app.links[title].waitForExistence(timeout: 30), "real persisted metadata must survive restart")
        print("PILOT_FEED_PUBLIC_RESTART_PASSED")
    }

    func testUploadKeyboardDoesNotZoomOrCoverFocusedFields() {
        continueAfterFailure = false
        app.launch()
        let upload = app.links["上传"]
        XCTAssertTrue(upload.waitForExistence(timeout: 30)); tapObservedFrame(upload.frame)
        let title = app.textFields["标题"]
        XCTAssertTrue(title.waitForExistence(timeout: 15))
        let width = title.frame.width
        let navigationY = app.links["我的"].frame.minY
        title.tap()
        XCTAssertTrue(app.toolbars.buttons["Next"].waitForExistence(timeout: 10))
        let fields = [title, app.textViews.firstMatch,
            app.textFields.matching(NSPredicate(format: "label BEGINSWITH %@", "关键词")).firstMatch,
            app.textFields.matching(NSPredicate(format: "label BEGINSWITH %@", "说话人")).firstMatch]
        for (index, field) in fields.enumerated() {
            if index > 0 { tapObservedFrame(app.toolbars.buttons["Next"].frame) }
            if !waitFor(5, condition: { field.hasFocus }) {
                print("PILOT_KEYBOARD_FOCUS \(fields.map { "\($0.label): focus=\($0.hasFocus), value=\($0.value ?? "")" })")
            }
            XCTAssertTrue(field.hasFocus, "system Next must focus the next form field")
            XCTAssertTrue(waitFor(5) { abs(field.frame.width - width) < 1 }, "focus must preserve the shared Web field width")
            let bounds = field.frame
            let player = app.buttons["展开正在播放的单集"]
            let keyboardTop = app.keyboards.firstMatch.frame.minY
            print("PILOT_KEYBOARD field=\(index) rect=\(bounds) player=\(player.frame) keyboardTop=\(keyboardTop)")
            XCTAssertGreaterThanOrEqual(bounds.minX, 0)
            XCTAssertGreaterThanOrEqual(bounds.minY, 0)
            XCTAssertGreaterThanOrEqual(bounds.minY, app.buttons["返回"].frame.maxY, "focused field must not sit behind the floating topbar")
            XCTAssertLessThanOrEqual(bounds.maxX, app.frame.maxX)
            XCTAssertLessThan(bounds.maxY, keyboardTop)
            if player.exists { XCTAssertLessThanOrEqual(bounds.maxY, player.frame.minY, "focused input must remain above the compact player") }
            field.typeText("Keyboard \(index)")
            XCTAssertEqual(field.value as? String, "Keyboard \(index)")
            XCTAssertTrue(field.hasFocus, "typing must preserve input focus before pressing Next")
            let screenshot = XCTAttachment(screenshot: app.screenshot())
            screenshot.name = "keyboard-field-\(index)"; screenshot.lifetime = .keepAlways; add(screenshot)
        }
        for field in fields.dropLast().reversed() {
            tapObservedFrame(app.toolbars.buttons["Previous"].frame)
            XCTAssertTrue(waitFor(5) { field.hasFocus }, "system Previous must preserve reverse field order")
            XCTAssertEqual(field.frame.width, width, accuracy: 1)
            XCTAssertGreaterThanOrEqual(field.frame.minY, 0)
            XCTAssertGreaterThanOrEqual(field.frame.minY, app.buttons["返回"].frame.maxY)
            let player = app.buttons["展开正在播放的单集"]
            if player.exists { XCTAssertLessThanOrEqual(field.frame.maxY, player.frame.minY) }
        }
        app.toolbars.buttons["Done"].tap()
        XCTAssertTrue(waitFor(5) { !self.app.keyboards.firstMatch.exists })
        XCTAssertTrue(waitFor(5) { abs(self.app.links["我的"].frame.minY - navigationY) < 1 }, "closing keyboard must restore the original bottom navigation")
        XCTAssertFalse(app.buttons["保存"].isEnabled, "keyboard navigation cannot publish without a selected file")
        print("PILOT_KEYBOARD_PASSED")
    }

    func testUploadUserPinchRemainsAvailable() {
        continueAfterFailure = false
        app.launch()
        let upload = app.links["上传"]
        XCTAssertTrue(upload.waitForExistence(timeout: 30)); tapObservedFrame(upload.frame)
        let title = app.textFields["标题"]
        XCTAssertTrue(title.waitForExistence(timeout: 15))
        let width = title.frame.width
        app.webViews.firstMatch.pinch(withScale: 1.5, velocity: 1)
        XCTAssertTrue(waitFor(5) { title.frame.width > width * 1.15 }, "user pinch must remain available despite autofocus zoom suppression")
        print("PILOT_PINCH before=\(width) enlarged=\(title.frame.width)")
        app.webViews.firstMatch.pinch(withScale: 0.5, velocity: -1)
        XCTAssertTrue(waitFor(5) { abs(title.frame.width - width) < 1 }, "pinch back must restore default scale")
        print("PILOT_PINCH_PASSED")
    }

    func testUploadKeyboardAllowsManualScroll() {
        continueAfterFailure = false
        app.launch()
        let upload = app.links["上传"]
        XCTAssertTrue(upload.waitForExistence(timeout: 30)); tapObservedFrame(upload.frame)
        let description = app.textViews.firstMatch
        XCTAssertTrue(description.waitForExistence(timeout: 15))
        scrollUploadFieldIntoView(description)
        tapObservedFrame(description.frame)
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10))
        XCTAssertTrue(waitFor(5) { description.hasFocus })
        Thread.sleep(forTimeInterval: 1)
        let before = description.frame.minY
        // Drag the page gutter, not the textarea's own scroll area or the keyboard.
        let origin = app.coordinate(withNormalizedOffset: .zero)
        origin.withOffset(CGVector(dx: 8, dy: 180))
            .press(forDuration: 0.1, thenDragTo: origin.withOffset(CGVector(dx: 8, dy: 270)))
        Thread.sleep(forTimeInterval: 1)
        let moved = description.frame.minY
        XCTAssertGreaterThan(moved - before, 30, "user must be able to scroll away from the automatic focus position")
        Thread.sleep(forTimeInterval: 2)
        XCTAssertEqual(description.frame.minY, moved, accuracy: 2, "focus adaptation must not capture manual scrolling")
        XCTAssertTrue(description.hasFocus)
        app.toolbars.buttons["Done"].tap()
        XCTAssertFalse(app.buttons["保存"].isEnabled)
        print("PILOT_MANUAL_SCROLL before=\(before) after=\(moved)")
    }

    func testUploadTouchFocusPreservesGeometry() {
        continueAfterFailure = false
        app.launch()
        let upload = app.links["上传"]
        XCTAssertTrue(upload.waitForExistence(timeout: 30)); tapObservedFrame(upload.frame)
        let title = app.textFields["标题"]
        XCTAssertTrue(title.waitForExistence(timeout: 15))
        let width = title.frame.width
        let fields = [title, app.textViews.firstMatch,
            app.textFields.matching(NSPredicate(format: "label BEGINSWITH %@", "关键词")).firstMatch,
            app.textFields.matching(NSPredicate(format: "label BEGINSWITH %@", "说话人")).firstMatch]
        for (index, field) in fields.enumerated() {
            scrollUploadFieldIntoView(field)
            field.tap()
            XCTAssertTrue(waitFor(5) { field.hasFocus && abs(field.frame.width - width) < 1 })
            XCTAssertGreaterThanOrEqual(field.frame.minX, 0)
            XCTAssertLessThanOrEqual(field.frame.maxX, app.frame.maxX)
            field.typeText("Touch \(index)")
            XCTAssertEqual(field.value as? String, "Touch \(index)")
            print("PILOT_TOUCH_FIELD \(index) width=\(field.frame.width)")
            app.toolbars.buttons["Done"].tap()
            XCTAssertTrue(waitFor(5) { !self.app.keyboards.firstMatch.exists })
        }
        XCTAssertFalse(app.buttons["保存"].isEnabled)
        print("PILOT_TOUCH_FOCUS_PASSED")
    }

    /// Uses a host-prepared, real audio copy in this dedicated simulator's Files provider.
    func testNativeUploadSavesFourFieldsAndReopens() {
        continueAfterFailure = false
        let savedTitle = "Pilot Upload \(UUID().uuidString.prefix(8))"
        app.launch()
        let upload = app.links["上传"]
        XCTAssertTrue(upload.waitForExistence(timeout: 30)); tapObservedFrame(upload.frame)
        let choose = app.staticTexts["拖入音频，或点击选择文件"]
        XCTAssertTrue(choose.waitForExistence(timeout: 15)); tapObservedFrame(choose.frame)
        let browse = app.tabBars["DOC.browsingModeTabBar"].buttons["浏览"]
        XCTAssertTrue(browse.waitForExistence(timeout: 15)); browse.tap()
        let audio = app.cells.matching(NSPredicate(format: "label BEGINSWITH %@", "Lintin-Upload-Sample")).firstMatch
        if !audio.waitForExistence(timeout: 5) {
            let local = app.staticTexts.matching(NSPredicate(format: "label IN %@", ["我的iPhone", "我的 iPhone", "On My iPhone"])).firstMatch
            XCTAssertTrue(local.waitForExistence(timeout: 15))
            // Browse can restore the local root directly; its navigation title is not a location row.
            if !app.navigationBars.staticTexts.matching(NSPredicate(format: "label == %@", local.label)).firstMatch.exists {
                local.tap()
            }
            let folder = app.staticTexts["Lintin Upload Fixture"]
            XCTAssertTrue(folder.waitForExistence(timeout: 15)); folder.tap()
        }
        XCTAssertTrue(audio.waitForExistence(timeout: 15))
        print("PILOT_UPLOAD_AUDIO_CELL\n\(audio.debugDescription)")
        XCTAssertTrue(audio.isEnabled)
        audio.tap()
        let selected = app.webViews.staticTexts["Lintin-Upload-Sample.m4a"]
        XCTAssertTrue(selected.waitForExistence(timeout: 20), "system picker must return the staged Native receipt")
        let title = app.textFields["标题"]
        XCTAssertTrue(title.waitForExistence(timeout: 10)); title.tap()
        title.press(forDuration: 1.2)
        let selectAll = app.descendants(matching: .any).matching(NSPredicate(format: "label IN %@", ["全选", "Select All"])).firstMatch
        if !selectAll.waitForExistence(timeout: 5) { print("PILOT_UPLOAD_EDIT_MENU\n\(app.debugDescription)") }
        XCTAssertTrue(selectAll.exists); selectAll.tap()
        title.typeText(savedTitle)
        XCTAssertEqual(title.value as? String, savedTitle)
        app.toolbars.buttons["Done"].tap()
        let description = app.textViews.firstMatch
        description.tap(); description.typeText("Native upload description")
        app.toolbars.buttons["Done"].tap()
        let keywords = app.textFields.matching(NSPredicate(format: "label BEGINSWITH %@", "关键词")).firstMatch
        scrollUploadFieldIntoView(keywords)
        keywords.tap(); keywords.typeText("alpha,beta")
        app.toolbars.buttons["Done"].tap()
        let speakers = app.textFields.matching(NSPredicate(format: "label BEGINSWITH %@", "说话人")).firstMatch
        scrollUploadFieldIntoView(speakers)
        speakers.tap(); speakers.typeText("Alice,Bob")
        app.toolbars.buttons["Done"].tap()
        scrollUploadFieldIntoView(app.buttons["保存"])
        app.buttons["保存"].tap()
        XCTAssertTrue(app.staticTexts["音频已加入资料库"].waitForExistence(timeout: 30))
        XCTAssertFalse(app.buttons["保存"].isEnabled, "same receipt cannot be submitted twice after success")
        app.links["打开资料库"].tap()
        XCTAssertTrue(app.links[savedTitle].waitForExistence(timeout: 20))
        app.terminate(); app.launch()
        // An already-resolved Web AX element belongs to the old WebContent process.
        let reopenedUpload = app.links["上传"]
        XCTAssertTrue(reopenedUpload.waitForExistence(timeout: 30)); tapObservedFrame(reopenedUpload.frame)
        let all = app.links["查看全部上传"]
        XCTAssertTrue(all.waitForExistence(timeout: 15)); all.tap()
        XCTAssertTrue(app.links[savedTitle].waitForExistence(timeout: 20), "saved audio must survive app restart")
        print("PILOT_UPLOAD_SAVED_AND_REOPENED title=\(savedTitle)")
    }

    private func scrollUploadFieldIntoView(_ element: XCUIElement) {
        // Use actual user scrolling; do not inject DOM focus or bypass the keyboard.
        for _ in 0..<4 {
            if element.isHittable && element.frame.midY < app.frame.height * 0.7 { return }
            app.webViews.firstMatch.swipeUp(velocity: .slow)
        }
        XCTAssertTrue(element.isHittable)
    }

    /// Explicit opt-in: public publisher RSS and enclosure only, never ASR/LLM or full download.
    func testPublicRSSStreamsAndRestores() throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["LINTIN_PILOT_PUBLIC_RSS"] == "1")
        continueAfterFailure = false
        app.launch()
        let entry = app.links["添加内容"]
        XCTAssertTrue(entry.waitForExistence(timeout: 20))
        XCTAssertTrue(waitFor(20) { self.app.buttons["刷新资料库"].isEnabled }, "wait for the existing Native library read before deciding to add RSS")
        if !app.staticTexts.matching(identifier: "Planet Money").firstMatch.exists {
            entry.tap()
            let importLink = app.links["导入"]
            XCTAssertTrue(importLink.waitForExistence(timeout: 15)); tapObservedFrame(importLink.frame)
            let input = app.textFields["导入 URL"]
            XCTAssertTrue(input.waitForExistence(timeout: 15)); input.tap()
            input.typeText("https://feeds.npr.org/510289/podcast.xml")
            app.buttons["检查导入"].tap(); app.buttons["导入"].tap(); app.buttons["公开导入"].tap()
            XCTAssertTrue(app.links["前往资料库"].waitForExistence(timeout: 60)); app.links["前往资料库"].tap()
        }
        // WKWebView exposes aria-haspopup controls with a platform-specific element type.
        let more = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "更多操作：")).firstMatch
        XCTAssertTrue(more.waitForExistence(timeout: 60), "Native RSS must publish real episodes")
        let episode = String(more.label.dropFirst("更多操作：".count))
        print("PILOT_MORE type=\(more.elementType.rawValue) label=\(more.label)")
        let moreBounds = more.frame
        print("PILOT_MORE frame=\(moreBounds)")
        XCTAssertTrue(moreBounds.width > 0 && moreBounds.height > 0 && app.frame.contains(moreBounds))
        tapObservedFrame(moreBounds)
        let play = app.buttons["立即播放"]
        XCTAssertTrue(play.waitForExistence(timeout: 10))
        play.tap()
        XCTAssertTrue(app.buttons["暂停"].waitForExistence(timeout: 60), "Native must enter playing state")
        tapPlayerTitle()
        let progress = app.sliders["播放进度"]
        XCTAssertTrue(progress.waitForExistence(timeout: 10))
        let started = seconds(progress)
        XCTAssertTrue(started.isFinite && started >= 0)
        XCTAssertTrue(seconds(progress, index: 1) > 120, "published long audio must have a real duration")
        XCTAssertTrue(waitFor(30) { self.seconds(progress) >= started + 2 }, "Native clock must actually advance, including on resumed playback")
        app.buttons["暂停"].tap()
        XCTAssertTrue(app.buttons["播放"].waitForExistence(timeout: 10))
        let paused = seconds(progress)
        RunLoop.current.run(until: Date().addingTimeInterval(3))
        XCTAssertEqual(seconds(progress), paused, accuracy: 1, "pause must stop the Native clock")
        app.buttons["前进 30 秒"].tap()
        XCTAssertTrue(waitFor(15) { self.seconds(progress) >= paused + 28 }, "seek must change Native time")
        let saved = seconds(progress)
        XCTAssertTrue(saved.isFinite && saved > 20)
        // Let the async repository checkpoint commit; no automatic restart/play command follows.
        RunLoop.current.run(until: Date().addingTimeInterval(2))
        app.terminate()
        app.launch()
        XCTAssertTrue(app.buttons["展开正在播放的单集"].waitForExistence(timeout: 20))
        XCTAssertFalse(app.buttons["暂停"].exists, "cold launch must not autoplay")
        tapPlayerTitle()
        XCTAssertTrue(progress.waitForExistence(timeout: 10))
        XCTAssertTrue(waitFor(10) { abs(self.seconds(progress) - saved) < 3 }, "persisted checkpoint must restore")
        print("PILOT_RSS episode=\(episode) started=\(started) paused=\(paused) saved=\(saved) restored=\(seconds(progress))")
    }

    private func seconds(_ slider: XCUIElement, index: Int = 0) -> Double {
        guard let value = slider.value as? String else { return -.infinity }
        let clocks = value.components(separatedBy: "/")
        guard clocks.indices.contains(index) else { return -.infinity }
        let clock = clocks[index].trimmingCharacters(in: .whitespaces)
        let parts = clock.split(separator: ":").compactMap { Double($0) }
        guard parts.count >= 2 else { return -.infinity }
        return parts.reduce(0) { $0 * 60 + $1 }
    }

    func testRestoredPlayerExpansion() throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["LINTIN_PILOT_PUBLIC_RSS"] == "1")
        continueAfterFailure = false
        app.launch()
        tapPlayerTitle()
        XCTAssertTrue(app.sliders["播放进度"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["暂停"].exists)
    }

    func testWebContentTerminationKeepsNativePlayback() throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["LINTIN_PILOT_WEB_RELOAD"] == "1")
        continueAfterFailure = false
        app.launch()
        tapPlayerTitle()
        let progress = app.sliders["播放进度"]
        XCTAssertTrue(progress.waitForExistence(timeout: 10))
        app.buttons["播放"].tap()
        XCTAssertTrue(app.buttons["暂停"].waitForExistence(timeout: 60))
        let started = seconds(progress)
        XCTAssertTrue(started.isFinite && started >= 0)
        XCTAssertTrue(waitFor(30) { self.seconds(progress) >= started + 2 })
        let before = seconds(progress)
        // The host harness now kills only this app's verified WebContent process.
        // No JS/native playback command is injected, and the app itself is not relaunched.
        print("PILOT_WEB_RELOAD_READY position=\(before)")
        XCTAssertTrue(app.buttons["展开正在播放的单集"].waitForExistence(timeout: 60), "Web content must actually rebuild into its compact initial UI")
        XCTAssertTrue(app.buttons["暂停"].waitForExistence(timeout: 20), "Native playback must survive without a new play command")
        tapPlayerTitle()
        XCTAssertTrue(progress.waitForExistence(timeout: 10))
        let recovered = seconds(progress)
        XCTAssertTrue(recovered >= before, "UI reload must not rewind/reset Native time")
        XCTAssertTrue(waitFor(20) { self.seconds(progress) >= recovered + 2 })
        app.buttons["暂停"].tap()
        XCTAssertTrue(app.buttons["播放"].waitForExistence(timeout: 10))
        let paused = seconds(progress)
        RunLoop.current.run(until: Date().addingTimeInterval(3))
        XCTAssertEqual(seconds(progress), paused, accuracy: 1, "rebuilt UI must control the existing Native player")
        print("PILOT_WEB_RELOAD_PASSED before=\(before) recovered=\(recovered) paused=\(paused)")
    }

    func testRepeatedWebContentTerminationStopsAndRetries() throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["LINTIN_PILOT_WEB_RELOAD"] == "1")
        continueAfterFailure = false
        app.launch()
        for attempt in 1...3 {
            XCTAssertTrue(app.links["添加内容"].waitForExistence(timeout: 30))
            XCTAssertTrue(app.buttons["展开正在播放的单集"].waitForExistence(timeout: 20))
            print("PILOT_WEB_BUDGET_READY attempt=\(attempt)")
            // Allow the host to inject the fault. Its PID audit rejects an unchanged process.
            RunLoop.current.run(until: Date().addingTimeInterval(5))
            if attempt < 3 {
                XCTAssertTrue(app.links["添加内容"].waitForExistence(timeout: 40))
                XCTAssertTrue(app.staticTexts.matching(identifier: "Planet Money").firstMatch.waitForExistence(timeout: 30), "wait for the asynchronous Native subscription read after the form mounts")
            }
        }
        let alert = app.alerts["界面暂时无法恢复"]
        XCTAssertTrue(alert.waitForExistence(timeout: 40))
        RunLoop.current.run(until: Date().addingTimeInterval(3))
        XCTAssertTrue(alert.exists, "automatic reload must remain stopped")
        alert.buttons["重试"].tap()
        XCTAssertTrue(app.buttons["展开正在播放的单集"].waitForExistence(timeout: 40))
        XCTAssertFalse(app.buttons["暂停"].exists, "manual UI recovery must not start playback")
        print("PILOT_WEB_BUDGET_PASSED")
    }

    private func tapPlayerTitle() {
        let title = app.buttons["展开正在播放的单集"]
        XCTAssertTrue(title.waitForExistence(timeout: 20), "requires the persisted public RSS pilot selection")
        let bounds = title.frame
        print("PILOT_EXPAND frame=\(bounds)")
        XCTAssertTrue(bounds.width > 0 && bounds.height > 0 && app.frame.contains(bounds))
        tapObservedFrame(bounds)
    }

    private func tapObservedFrame(_ bounds: CGRect) {
        // Anchor to the application, so synthesis does not re-resolve/scroll the Web AX node.
        let origin = app.frame.origin
        app.coordinate(withNormalizedOffset: .zero)
            .withOffset(CGVector(dx: bounds.midX - origin.x, dy: bounds.midY - origin.y)).tap()
    }

    private func waitFor(_ timeout: TimeInterval, condition: @escaping () -> Bool) -> Bool {
        XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in condition() }, object: nil)],
                       timeout: timeout) == .completed
    }
}
