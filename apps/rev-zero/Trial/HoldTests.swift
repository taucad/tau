import XCTest

/// Opens the photos as a person does, and picks one.
final class HoldTests: XCTestCase {
    private func keep(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    private func pick(_ trial: String) {
        continueAfterFailure = true
        let app = XCUIApplication()
        app.launchArguments = ["--demo", "reply-conversation"]
        app.launchEnvironment = ["TRIAL": trial]
        app.launch()
        let field = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Ask for a change")).firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 180))
        sleep(12)
        field.tap()
        sleep(2)
        let add = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "Add pictures")).firstMatch
        XCTAssertTrue(add.waitForExistence(timeout: 10))
        add.tap()
        app.buttons["Photos"].firstMatch.tap()
        sleep(8)
        keep("\(trial)-1-open")
        let close = app.buttons["Close the photos"].firstMatch
        XCTAssertTrue(close.exists)
        let ok = app.buttons["OK"].firstMatch
        print("TRIAL \(trial) ok there \(ok.exists) \(ok.exists ? ok.frame : .zero)")
        if ok.exists {
            // By place, as a finger does it.
            point(app, ok.frame.midX, ok.frame.midY)
            sleep(3)
            print("TRIAL \(trial) ok gone \(!ok.exists)")
        }
        keep("\(trial)-2-after-ok")
        // The first photo of the second row, below the head of the panel.
        let top = close.frame.maxY
        for (n, place) in [(60.0, 60.0), (200.0, 60.0)].enumerated() {
            point(app, place.0, top + place.1)
            sleep(3)
            keep("\(trial)-\(n + 3)-tapped")
        }
        let attach = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Attach ")).firstMatch
        print("TRIAL \(trial) attach \(attach.exists ? attach.label : "none")")
        let tree = XCTAttachment(string: app.debugDescription)
        tree.name = "\(trial)-tree"
        tree.lifetime = .keepAlways
        self.add(tree)
        XCTAssertTrue(attach.exists, "\(trial): a tap picks a photo")
        guard attach.exists else { return }
        attach.tap()
        sleep(4)
        keep("\(trial)-5-attached")
        XCTAssertTrue(app.descendants(matching: .any)["Picture to send"].firstMatch.exists, "\(trial): the photo is in the request")
    }

    private func point(_ app: XCUIApplication, _ x: CGFloat, _ y: CGFloat) {
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x, dy: y)).tap()
    }

    func testAsIs() { pick("AsIs") }
    func testNoFade() { pick("NoFade") }
    func testNoClip() { pick("NoClip") }
    func testBare() { pick("Bare") }
    func testSheet() { pick("Sheet") }
}
