import XCTest

final class HoldTests: XCTestCase {
    private func keep(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    private func any(_ app: XCUIApplication, _ start: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", start)).firstMatch
    }

    private func hold(_ words: String, _ name: String, size: String? = nil) {
        continueAfterFailure = true
        let app = XCUIApplication()
        app.launchArguments = ["--demo", "reply-conversation"] + (size.map { ["-UIPreferredContentSizeCategoryName", $0] } ?? [])
        app.launch()
        let answer = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", words)).firstMatch
        XCTAssertTrue(answer.waitForExistence(timeout: 180))
        sleep(10)
        // A long answer may begin above the screen.
        let window = app.windows.firstMatch.frame, seen = answer.frame.intersection(window.insetBy(dx: 0, dy: 130))
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: seen.midX, dy: seen.midY)).press(forDuration: 1)
        sleep(2)
        keep("\(name)-held")
        XCTAssertTrue(any(app, "Answered by ").exists, "the menu names the model")
        let copy = app.buttons["Copy"].firstMatch
        XCTAssertTrue(copy.exists, "the menu offers Copy")
        copy.tap()
        sleep(2)
        XCTAssertFalse(copy.exists, "Copy closes the menu")
        XCTAssertFalse(any(app, "Report this answer").exists, "the line under the answer is gone")
        guard size == nil else { return }
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: seen.midX, dy: seen.midY)).press(forDuration: 1)
        app.buttons["Report"].firstMatch.tap()
        sleep(3)
        keep("\(name)-reported")
        // The simulator has no mail app, and the app says so.
        XCTAssertTrue(any(app, "No mail app is set up here").exists, "Report asks for a mail")
    }

    func testAbout() {
        let app = XCUIApplication()
        app.launchArguments = ["--demo", "settings-about"]
        app.launch()
        XCTAssertTrue(any(app, "Report an answer").waitForExistence(timeout: 180))
        sleep(3)
        keep("about-held")
    }

    func testShort() { hold("Here is a desk tidy", "short") }
    func testLong() { hold("Print it standing up", "long") }
    func testHuge() { hold("Print it standing up", "huge", size: "UICTContentSizeCategoryAccessibilityL") }
}
