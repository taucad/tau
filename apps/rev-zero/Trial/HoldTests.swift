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

    private func start(_ view: String, ready: String) -> XCUIApplication {
        continueAfterFailure = true
        let app = XCUIApplication()
        app.launchArguments = ["--demo", view]
        app.launch()
        XCTAssertTrue(any(app, ready).waitForExistence(timeout: 240))
        sleep(25)
        return app
    }

    func testPage() {
        let app = start("projects", ready: "Robot arm")
        keep("1-page")
        app.buttons["Search projects"].firstMatch.tap()
        sleep(2)
        XCTAssertTrue(app.keyboards.firstMatch.exists, "the search takes the keyboard")
        app.textFields["Search projects"].firstMatch.typeText("ball")
        sleep(2)
        keep("2-search")
        XCTAssertTrue(any(app, "Gyroid ball").exists, "what is named so stays")
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Robot arm'")).firstMatch.exists, "the rest is gone")
        app.buttons["Close search"].firstMatch.tap()
        sleep(2)
        XCTAssertTrue(any(app, "Robot arm").exists, "all are back")
        XCTAssertTrue(app.buttons["Talk"].firstMatch.exists, "the bar to ask in is back")

        app.buttons["Sort and filter"].firstMatch.tap()
        sleep(2)
        keep("3-menu")
        app.buttons["Pinned"].firstMatch.tap()
        sleep(2)
        keep("4-pinned")
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Fluted vase'")).firstMatch.exists, "only pinned ones")
        app.buttons["Sort and filter"].firstMatch.tap()
        sleep(1)
        app.buttons["All projects"].firstMatch.tap()
        sleep(2)

        app.buttons["Sort and filter"].firstMatch.tap()
        sleep(1)
        app.buttons["Select projects"].firstMatch.tap()
        sleep(2)
        let tiles = app.scrollViews.firstMatch.buttons
        XCTAssertFalse(app.buttons["Delete"].firstMatch.isEnabled, "nothing to delete yet")
        tiles.element(boundBy: 0).tap()
        tiles.element(boundBy: 1).tap()
        sleep(1)
        keep("5-picked")
        XCTAssertTrue(any(app, "2 selected").exists)
        let gone = tiles.element(boundBy: 0).label
        app.buttons["Delete"].firstMatch.tap()
        sleep(2)
        keep("6-question")
        app.buttons["Delete projects"].firstMatch.tap()
        sleep(4)
        keep("7-deleted")
        XCTAssertFalse(app.buttons[gone].firstMatch.exists, "it is deleted")
        XCTAssertTrue(app.buttons["Talk"].firstMatch.exists, "the bar to ask in is back after it")
    }

    func testViewer() {
        let app = start("model", ready: "Parameters")
        keep("8-viewer")
        for name in ["Parameters", "Parts", "Conversation"] {
            app.buttons[name].firstMatch.tap()
            sleep(2)
            keep("9-\(name)")
        }
        app.buttons["Conversation"].firstMatch.tap()
        sleep(2)
        keep("10-closed")
    }
}
