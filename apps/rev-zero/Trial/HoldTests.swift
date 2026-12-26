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

    func testList() { walk("sidebar", settle: 18) }
    func testPage() { walk("projects", settle: 25) }

    func testScrollAndTap() {
        let app = start("projects")
        let place = thing(app, "Robot arm")
        XCTAssertTrue(place.waitForExistence(timeout: 180))
        sleep(25)
        let before = place.frame.minY
        app.swipeUp()
        sleep(1)
        keep("scroll-1")
        XCTAssertFalse(app.buttons["Open Robot arm"].exists, "a swipe is not a hold")
        XCTAssertTrue(!place.exists || place.frame.minY < before - 20, "the page scrolls")
        app.swipeDown()
        sleep(1)
        place.tap()
        XCTAssertTrue(app.buttons["Undo"].firstMatch.waitForExistence(timeout: 20), "a tap opens the project")
        sleep(2)
        keep("scroll-2-tapped")
    }
}
