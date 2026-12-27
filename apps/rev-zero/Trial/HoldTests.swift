import XCTest

final class HoldTests: XCTestCase {
    private func keep(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    private let words = "And make the cup a little taller"

    private func hold(_ size: String? = nil) -> (XCUIApplication, XCUIElement) {
        continueAfterFailure = true
        let app = XCUIApplication()
        app.launchArguments = ["--demo", "working-waiting"] + (size.map { ["-UIPreferredContentSizeCategoryName", $0] } ?? [])
        app.launch()
        let message = app.staticTexts[words].firstMatch
        XCTAssertTrue(message.waitForExistence(timeout: 180))
        sleep(10)
        XCTAssertEqual(message.value as? String, "Waiting to be read")
        message.press(forDuration: 1)
        sleep(2)
        return (app, message)
    }

    func testSendNow() {
        let (app, message) = hold()
        keep("1-held")
        for action in ["Send now", "Edit", "Copy"] { XCTAssertTrue(app.buttons[action].firstMatch.exists, action) }
        app.buttons["Send now"].firstMatch.tap()
        sleep(3)
        keep("2-sent-now")
        XCTAssertTrue(message.exists, "it is in the conversation")
        XCTAssertNotEqual(message.value as? String, "Waiting to be read")
    }

    func testEdit() {
        let (app, _) = hold()
        app.buttons["Edit"].firstMatch.tap()
        sleep(3)
        keep("3-edit")
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "value == %@", words)).firstMatch.exists, "it is in the composer")
    }

    func testLargeText() {
        _ = hold("UICTContentSizeCategoryAccessibilityL")
        keep("4-large-text")
    }
}
