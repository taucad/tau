import XCTest

final class HoldTests: XCTestCase {
    private func start(_ demo: String) -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["--demo", demo]
        app.launch()
        return app
    }

    private func keep(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    private func thing(_ app: XCUIApplication, _ name: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", name)).firstMatch
    }

    private func walk(_ demo: String, settle: UInt32) {
        let app = start(demo)
        let place = thing(app, "Fluted vase")
        XCTAssertTrue(place.waitForExistence(timeout: 180), "\(demo): the project is listed")
        sleep(settle)
        let card = app.buttons["Open Fluted vase"]

        if demo == "projects" { app.swipeUp(); sleep(2) }
        place.press(forDuration: 1)
        XCTAssertTrue(card.waitForExistence(timeout: 5), "\(demo): a hold shows the card")
        sleep(1)
        keep("\(demo)-1-card")

        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.88)).tap()
        XCTAssertTrue(card.waitForNonExistence(timeout: 5), "\(demo): a touch beside it closes it")
        sleep(1)
        keep("\(demo)-2-back")

        place.press(forDuration: 1)
        XCTAssertTrue(card.waitForExistence(timeout: 5), "\(demo): it can be held again")
        app.buttons["Pin"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Unpin"].firstMatch.waitForExistence(timeout: 5), "\(demo): it is pinned from the card")
        sleep(1)
        keep("\(demo)-3-pinned")
        card.tap()
        XCTAssertTrue(app.buttons["Undo"].firstMatch.waitForExistence(timeout: 20), "\(demo): a tap on the card opens the project")
        sleep(4)
        XCTAssertFalse(card.exists, "\(demo): the card is gone")
        XCTAssertTrue(app.buttons["Undo"].firstMatch.exists)
        keep("\(demo)-4-open")
    }

    private func back(_ app: XCUIApplication) {
        app.buttons["Show projects"].firstMatch.tap()
        sleep(1)
        app.buttons["Projects"].firstMatch.tap()
        sleep(3)
    }

    /// A tap in the middle of what can be seen of a tile.
    private func open(_ app: XCUIApplication, _ name: String, at point: CGVector) {
        let place = thing(app, name)
        XCTAssertTrue(place.waitForExistence(timeout: 20), "\(name) is on the page")
        place.coordinate(withNormalizedOffset: point).tap()
        XCTAssertTrue(app.buttons["Undo"].firstMatch.waitForExistence(timeout: 20), "a tap opens \(name)")
        sleep(3)
        keep("tap-\(name)")
    }

    func testTaps() {
        let app = start("projects")
        XCTAssertTrue(thing(app, "Robot arm").waitForExistence(timeout: 180))
        sleep(25)
        open(app, "Robot arm", at: CGVector(dx: 0.5, dy: 0.4))
        back(app)
        // Half of it is under the bar.
        open(app, "LED board", at: CGVector(dx: 0.5, dy: 0.2))
        back(app)
        // Two quick taps open it once.
        let place = thing(app, "Keepsake box")
        XCTAssertTrue(place.waitForExistence(timeout: 20))
        place.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.4)).doubleTap()
        XCTAssertTrue(app.buttons["Undo"].firstMatch.waitForExistence(timeout: 20))
        sleep(3)
        keep("tap-twice")
        back(app)
        keep("page-again")
    }

    func testHoldStillWorks() { walk("projects", settle: 25) }
}
