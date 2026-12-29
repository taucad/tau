import XCTest

/// Uses the drawer of photos as a person does.
final class HoldTests: XCTestCase {
    private var app = XCUIApplication()
    private var trial = ""
    private var shot = 0

    private func keep(_ name: String) {
        shot += 1
        let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        picture.name = "\(trial)-\(shot)-\(name)"
        picture.lifetime = .keepAlways
        add(picture)
    }

    private func point(_ x: CGFloat, _ y: CGFloat) {
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x, dy: y)).tap()
    }

    private func any(_ start: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", start)).firstMatch
    }

    private var close: XCUIElement { app.buttons["Close the photos"].firstMatch }
    private var handle: XCUIElement { any("Height of the photos") }
    private var count: Int { app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Remove the picture")).count }

    private func openPhotos(wait: UInt32 = 5) {
        any("Add pictures").tap()
        app.buttons["Photos"].firstMatch.tap()
        sleep(wait)
        let ok = app.buttons["OK"].firstMatch
        if ok.exists {
            keep("notice")
            point(ok.frame.midX, ok.frame.midY)
            sleep(3)
            print("TRIAL \(trial) notice stays \(ok.exists)")
        }
    }

    private func start(_ name: String, demo: String, hint: String) {
        continueAfterFailure = true
        trial = name
        app.launchArguments = ["--demo", demo]
        app.launch()
        let field = any(hint)
        XCTAssertTrue(field.waitForExistence(timeout: 180))
        sleep(15)
        field.tap()
        sleep(2)
    }

    private func drag(up: Bool) {
        let from = handle.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.4))
        from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: up ? -380 : 380)))
        sleep(2)
    }

    /// What the viewer shows: its title and every button.
    private func tell(_ moment: String) {
        keep(moment)
        let lines = app.debugDescription.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }
        for line in lines.filter({ $0.hasPrefix("Button") || $0.hasPrefix("NavigationBar") || $0.hasPrefix("StaticText") }).prefix(25) {
            print("TRIAL \(trial) \(moment) \(line.prefix(140))")
        }
    }

    private var cross: XCUIElement { app.buttons["QLOverlayDoneButtonAccessibilityIdentifier"].firstMatch }

    private func look(_ total: Int, from first: String) {
        any(first).tap()
        sleep(12)
        keep("opened")
        for _ in 0..<5 where !cross.exists { point(201, 300); sleep(4) }
        tell("with-buttons")
        XCTAssertTrue(cross.exists, "the slideshow is there")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.5)).press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.5)))
        sleep(3)
        tell("next")
        // The pencil has no name.
        point(52, 814)
        sleep(6)
        keep("pencil")
        let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.42))
        from.press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.55)))
        sleep(2)
        tell("drawn")
        // Saving can take long on a simulator.
        let begun = Date()
        for _ in 0..<30 where count(of: total) < total {
            for name in ["Done", "done", "close", "Close"] {
                let button = app.navigationBars.buttons[name].firstMatch
                if button.exists, button.isHittable { button.tap(); print("TRIAL \(trial) tapped \(name) at \(Int(-begun.timeIntervalSinceNow))"); break }
            }
            sleep(4)
        }
        print("TRIAL \(trial) back after \(Int(-begun.timeIntervalSinceNow))")
        sleep(5)
        tell("closed")
        XCTAssertGreaterThanOrEqual(count(of: total), total, "all are still in the request")
    }

    private func count(of total: Int) -> Int {
        app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "Remove picture")).count
    }

    func testComposer() {
        continueAfterFailure = true
        trial = "Composer"
        app.launchArguments = ["--demo", "composer-pictures"]
        app.launch()
        XCTAssertTrue(any("Picture 2 of 6").waitForExistence(timeout: 180))
        sleep(15)
        keep("before")
        look(6, from: "Picture 4 of 6")
    }

    func testProjects() {
        start("Projects", demo: "projects", hint: "What do you want to make?")
        openPhotos(wait: 20)
        let low = handle.frame.minY
        point(200, low + 90)
        sleep(2)
        point(330, low + 90)
        sleep(2)
        any("Attach ").tap()
        for _ in 0..<40 where count(of: 2) < 2 { sleep(1) }
        keep("attached")
        look(2, from: "Picture 1 of 2")
    }
}
