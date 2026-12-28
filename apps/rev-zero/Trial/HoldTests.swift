import XCTest

final class HoldTests: XCTestCase {
    private func keep(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    private func hold(_ words: String, _ name: String, in view: String = "reply-conversation", size: String? = nil) {
        continueAfterFailure = true
        let app = XCUIApplication()
        app.launchArguments = ["--demo", view] + (size.map { ["-UIPreferredContentSizeCategoryName", $0] } ?? [])
        app.launch()
        let message = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", words)).firstMatch
        XCTAssertTrue(message.waitForExistence(timeout: 180))
        sleep(10)
        // A long answer may begin above the screen.
        let window = app.windows.firstMatch.frame
        if message.frame.minY < 130, message.frame.maxY < 200 { app.swipeDown() ; sleep(2) }
        let seen = message.frame.intersection(window.insetBy(dx: 0, dy: 130))
        keep("\(name)-before")
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: seen.midX, dy: seen.midY)).press(forDuration: 1)
        sleep(2)
        keep("\(name)-held")
        let copy = app.buttons["Copy"].firstMatch
        XCTAssertTrue(copy.exists, "the menu offers Copy")
        copy.tap()
        sleep(2)
        XCTAssertFalse(copy.exists, "Copy closes the menu")
    }

    func testOwn() { hold("Make a desk tidy", "own") }
    func testShort() { hold("Here is a desk tidy", "short") }
    func testLong() { hold("Print it standing up", "long") }
    func testWaiting() { hold("And make the cup", "waiting", in: "working-waiting") }
    func testOwnLarge() { hold("Round every edge", "ownlarge", in: "working-waiting", size: "UICTContentSizeCategoryAccessibilityL") }
    func testHuge() { hold("Print it standing up", "huge", size: "UICTContentSizeCategoryAccessibilityL") }
}
