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

    func testAlone() {
        continueAfterFailure = true
        let app = XCUIApplication()
        app.launchArguments = ["--demo", "assembly-parts"]
        app.launch()
        XCTAssertTrue(any(app, "Bolt, 8 of them").waitForExistence(timeout: 240))
        sleep(25)
        let back = app.buttons["Show whole model"].firstMatch
        keep("1-list")
        any(app, "Bolt, 8 of them").tap()
        sleep(2)
        keep("2-bolts")
        XCTAssertTrue(back.exists, "the way back is there")
        any(app, "Housing").tap()
        sleep(2)
        keep("3-housing")
        any(app, "Housing").tap()
        sleep(2)
        keep("4-tapped-again")
        XCTAssertFalse(back.exists, "a second tap leads back")
        any(app, "Core").tap()
        sleep(2)
        keep("5-core-with-list")
        app.buttons["Done"].firstMatch.tap()
        sleep(3)
        keep("5-core-without-list")
        XCTAssertTrue(back.isHittable, "the way back stays when the list goes")
        back.tap()
        sleep(3)
        keep("6-whole")
        XCTAssertFalse(back.exists, "and goes once it is used")
        app.buttons["Parts"].firstMatch.tap()
        sleep(3)
        let title = app.staticTexts["Parts"].firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        title.press(forDuration: 0.1, thenDragTo: title.withOffset(CGVector(dx: 0, dy: -400)))
        sleep(2)
        keep("7-pulled-up")
        any(app, "Cap, 2 of them").tap()
        sleep(3)
        keep("8-half-again")
        back.tap()
        sleep(3)
        keep("9-whole-with-list")
    }
}
