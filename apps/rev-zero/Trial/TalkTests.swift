import XCTest

final class TalkTests: XCTestCase {
    private func start(_ demo: String) -> XCUIApplication {
        continueAfterFailure = true
        let app = XCUIApplication()
        app.launchArguments = ["--demo", demo]
        app.launch()
        XCTAssertTrue(app.buttons.firstMatch.waitForExistence(timeout: 180))
        sleep(30)
        return app
    }

    private func keep(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    private func field(_ app: XCUIApplication, _ name: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "placeholderValue == %@ OR label == %@", "Reply in \(name)", "Reply in \(name)")).firstMatch
    }

    private func words(_ app: XCUIApplication, _ part: String) -> XCUIElement {
        app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", part)).firstMatch
    }

    /// A touch near the first letters of some words.
    private func touch(_ element: XCUIElement, _ x: CGFloat) {
        element.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x, dy: 11)).tap()
    }

    private func back(_ app: XCUIApplication) {
        app.navigationBars.buttons.firstMatch.exists ? app.navigationBars.buttons.firstMatch.tap() : app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 38, dy: 84)).tap()
        sleep(2)
    }

    func testNames() {
        let app = start("threads-status")
        keep("status")
        print("TREE \(app.debugDescription)")
        let clasp = words(app, "is shaped, and")
        XCTAssertTrue(clasp.exists, "the line about the clasp")
        touch(clasp, 60)
        XCTAssertTrue(field(app, "Clasp").waitForExistence(timeout: 8), "a tap on a name opens the session")
        sleep(1); keep("clasp")
        back(app)
        touch(words(app, "should it lift off"), 15)
        let reply = field(app, "Lid")
        XCTAssertTrue(reply.waitForExistence(timeout: 8), "a tap on a short name opens the session")
        reply.tap()
        reply.typeText("On a hinge")
        keep("written")
        back(app)
        touch(words(app, "is shaped, and"), 60)
        XCTAssertTrue(field(app, "Clasp").waitForExistence(timeout: 8))
        XCTAssertFalse(app.descendants(matching: .any).matching(NSPredicate(format: "value == 'On a hinge'")).firstMatch.exists, "not in another session")
        back(app)
        touch(words(app, "should it lift off"), 15)
        sleep(2)
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "value == 'On a hinge'")).firstMatch.exists, "what was written is still there")
        keep("still-written")
    }

    func testHold() {
        let app = start("threads-status")
        words(app, "is shaped, and").press(forDuration: 1.2)
        XCTAssertTrue(app.buttons["Copy"].waitForExistence(timeout: 5), "a long hold offers Copy")
        sleep(1); keep("hold")
    }

    func testDown() {
        let app = start("threads-behind")
        let down = app.buttons["To the end"]
        XCTAssertTrue(down.exists, "further up there is a way down")
        let more = words(app, "Show more").exists ? words(app, "Show more") : app.buttons["Show more"]
        XCTAssertTrue(more.exists)
        more.tap()
        sleep(1); keep("more")
        XCTAssertTrue(words(app, "Show less").exists || app.buttons["Show less"].exists, "folded words open")
        down.tap()
        XCTAssertTrue(down.waitForNonExistence(timeout: 5), "and it is gone at the end")
        sleep(1); keep("end")
        app.swipeDown(); app.swipeDown(); sleep(1)
        XCTAssertTrue(down.exists, "it comes back"); keep("up")
        let feet = app.buttons["Sent to Feet"]
        XCTAssertTrue(feet.exists, "the session under the person's words")
        feet.tap()
        XCTAssertTrue(words(app, "This session is resolved").waitForExistence(timeout: 8), "opens it")
        sleep(1); keep("feet")
        XCTAssertFalse(app.buttons["To the end"].exists, "a short conversation has no way down")
    }

    func testMessages() {
        let app = start("threads-working")
        keep("working")
        XCTAssertFalse(app.buttons["To the end"].exists, "no way down at the end")
        let line = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'From Box'")).firstMatch
        XCTAssertTrue(line.exists)
        line.tap()
        XCTAssertTrue(words(app, "1 message").waitForExistence(timeout: 8), "the messages open")
        sleep(1); keep("messages")
    }
}
