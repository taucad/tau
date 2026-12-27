import XCTest

/// Opens the photos as a person does, and picks one.
final class HoldTests: XCTestCase {
    private func keep(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    private func point(_ app: XCUIApplication, _ x: CGFloat, _ y: CGFloat) {
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x, dy: y)).tap()
    }

    private func pick(_ trial: String, demo: String, hint: String) {
        continueAfterFailure = true
        let app = XCUIApplication()
        app.launchArguments = ["--demo", demo]
        app.launch()
        let field = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", hint)).firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 180))
        sleep(15)
        let ok = app.buttons["OK"].firstMatch
        let photo = app.images.matching(NSPredicate(format: "label BEGINSWITH %@", "Photo,")).firstMatch
        let done = app.buttons.matching(NSPredicate(format: "label IN %@", ["Add", "Done"])).firstMatch
        for round in 1...3 {
            if round == 1 { field.tap() }
            sleep(1)
            app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "Add pictures")).firstMatch.tap()
            app.buttons["Photos"].firstMatch.tap()
            sleep(round == 1 ? 20 : 4)
            keep("\(trial)-\(round)-1-open")
            let hasCard = ok.exists
            if hasCard { point(app, ok.frame.midX, ok.frame.midY); sleep(3) }
            print("TRIAL \(trial) round \(round) card \(hasCard) stays \(hasCard && ok.exists) photo \(photo.exists)")
            if photo.exists { point(app, photo.frame.midX, photo.frame.midY) }
            sleep(2)
            keep("\(trial)-\(round)-2-tapped")
            print("TRIAL \(trial) buttons \(app.buttons.allElementsBoundByIndex.map(\.label))")
            XCTAssertTrue(done.exists, "\(trial) \(round): there is a way to confirm")
            guard done.exists else { return }
            if round == 3 {
                // Left without choosing: the card is there still, with what was picked before.
                app.buttons.matching(NSPredicate(format: "label IN %@", ["Cancel", "Close"])).firstMatch.tap()
            } else { done.tap() }
            sleep(6)
            let count = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Remove the picture")).count
            print("TRIAL \(trial) round \(round) pictures \(count)")
            keep("\(trial)-\(round)-3-attached")
            XCTAssertEqual(count, min(round, 2), "\(trial) \(round): the photo is in the request")
        }
    }

    func testModel() { pick("Model", demo: "reply-conversation", hint: "Ask for a change") }
    func testProjects() { pick("Projects", demo: "projects", hint: "What do you want to make?") }
}
