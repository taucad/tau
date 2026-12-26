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

    private func hold(_ look: XCUIDevice.Appearance, _ name: String) {
        continueAfterFailure = true
        XCUIDevice.shared.appearance = look
        let app = XCUIApplication()
        app.launchArguments = ["--demo", "reply-conversation"]
        app.launch()
        let answer = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Here is a desk tidy")).firstMatch
        XCTAssertTrue(answer.waitForExistence(timeout: 180))
        sleep(10)
        keep("\(name)-1-before")
        answer.press(forDuration: 1)
        sleep(2)
        keep("\(name)-2-held")
        XCTAssertTrue(any(app, "Answered by ").exists, "the menu names the model")
        let copy = app.buttons["Copy"].firstMatch
        XCTAssertTrue(copy.exists, "the menu offers Copy")
        if !copy.exists { print(app.debugDescription) }
        copy.tap()
        sleep(2)
        XCTAssertFalse(copy.exists, "Copy closes the menu")
        keep("\(name)-3-after")
    }

    func testHoldLight() { hold(.light, "light") }
    func testHoldDark() { hold(.dark, "dark") }
}
