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

    private func open(_ app: XCUIApplication) {
        app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Ask for a change")).firstMatch.tap()
        sleep(1)
        app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "Add pictures")).firstMatch.tap()
        app.buttons["Photos"].firstMatch.tap()
    }

    private func pick(_ trial: String) {
        continueAfterFailure = true
        let app = XCUIApplication()
        app.launchArguments = ["--demo", "reply-conversation"]
        app.launchEnvironment = ["TRIAL": trial]
        app.launch()
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Ask for a change")).firstMatch.waitForExistence(timeout: 180))
        sleep(12)
        let close = app.buttons["Close the photos"].firstMatch, ok = app.buttons["OK"].firstMatch
        let attach = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Attach ")).firstMatch
        for round in 1...4 {
            open(app)
            XCTAssertTrue(close.waitForExistence(timeout: 10))
            // The first time the system's side takes long to start. DimFirst is full again after 12 seconds.
            sleep(round == 1 || trial == "DimFirst" ? 16 : 2)
            let top = close.frame.maxY
            let hasCard = ok.exists
            keep("\(trial)-\(round)-1-open")
            if hasCard { point(app, ok.frame.midX, ok.frame.midY); sleep(3) }
            print("TRIAL \(trial) round \(round) card \(hasCard) stays \(hasCard && ok.exists)")
            point(app, 60, top + 60)
            sleep(2)
            keep("\(trial)-\(round)-2-tapped")
            print("TRIAL \(trial) round \(round) picked \(attach.exists)")
            XCTAssertTrue(attach.exists, "\(trial) \(round): a tap picks a photo")
            if attach.exists {
                let start = Date()
                attach.tap()
                let there = app.descendants(matching: .any)["Picture to send"].firstMatch.waitForExistence(timeout: 30)
                print("TRIAL \(trial) round \(round) attached \(there) after \(Date().timeIntervalSince(start))")
                keep("\(trial)-\(round)-3-attached")
                XCTAssertTrue(there, "\(trial) \(round): the photo is in the request")
                if there { app.buttons["Remove the picture"].firstMatch.tap() }
            } else {
                close.tap()
            }
            sleep(2)
        }
    }

    func testAsIs() { pick("AsIs") }
    func testNoFade() { pick("NoFade") }
    func testDim() { pick("Dim") }
    func testDimFirst() { pick("DimFirst") }
}
