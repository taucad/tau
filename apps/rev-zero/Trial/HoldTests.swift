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

    private func all(_ hint: String) {
        openPhotos(wait: 20)
        keep("open")
        XCTAssertTrue(close.exists && handle.exists, "the drawer is there")
        guard handle.exists else { return }
        print("TRIAL \(trial) field \(any(hint).frame) plus \(any("Add pictures").frame) close \(close.frame) handle \(handle.frame)")
        let low = handle.frame.minY
        point(200, low + 90)
        sleep(2)
        point(330, low + 90)
        sleep(2)
        keep("two-picked")
        XCTAssertTrue(any("Attach 2").exists, "two are picked")
        drag(up: true)
        keep("pulled-up")
        let tall = handle.frame.minY
        print("TRIAL \(trial) low \(low) tall \(tall)")
        XCTAssertLessThan(tall, low - 200, "it goes up")
        point(60, tall + 210)
        sleep(2)
        keep("three-picked")
        XCTAssertTrue(any("Attach 3").exists, "a third is picked up there")
        guard any("Attach ").exists else { return }
        any("Attach ").tap()
        sleep(7)
        keep("attached")
        XCTAssertEqual(count, 3, "all are in the request")

        openPhotos()
        keep("open-again")
        handle.tap()
        sleep(2)
        keep("tapped-up")
        XCTAssertLessThan(handle.frame.minY, low - 200, "a tap takes it up")
        drag(up: false)
        keep("dragged-down")
        XCTAssertEqual(handle.frame.minY, low, accuracy: 80, "it comes down again")
        close.tap()
        sleep(2)
        XCTAssertFalse(close.exists, "the cross closes it")
        keep("closed")

        openPhotos()
        any(hint).tap()
        sleep(3)
        XCTAssertFalse(close.exists, "the words close it")
        XCTAssertTrue(app.keyboards.firstMatch.exists, "the keyboard takes its place")
        keep("typing")

        openPhotos()
        app.buttons["Search all photos"].firstMatch.tap()
        sleep(6)
        keep("album")
        let photo = app.images.matching(NSPredicate(format: "label BEGINSWITH %@", "Photo,")).firstMatch
        if photo.exists { point(photo.frame.midX, photo.frame.midY) }
        sleep(2)
        point(365, 134)
        for _ in 0..<30 where count < 4 { sleep(1) }
        keep("from-album")
        XCTAssertEqual(count, 4, "one more from the album")

        openPhotos()
        app.buttons["Send"].firstMatch.tap()
        sleep(4)
        keep("sent")
        XCTAssertFalse(close.exists, "sending closes it")
        print("TRIAL \(trial) alert \(app.alerts.firstMatch.exists)")
    }

    /// How wide a photo is, on the first opening and on two later ones.
    private func columns(_ look: String) {
        app.launchEnvironment["TRIAL"] = look
        start(look, demo: "projects", hint: "What do you want to make?")
        for round in 1...3 {
            // Closed with nothing written, the bar closes too.
            if !any("Add pictures").exists { any("What do you want to make?").tap(); sleep(3) }
            openPhotos(wait: round == 1 ? 15 : 6)
            let photo = app.images.matching(NSPredicate(format: "label BEGINSWITH %@", "Photo,")).firstMatch
            print("TRIAL \(look) round \(round) photo \(photo.exists ? photo.frame : .zero)")
            keep("round-\(round)")
            XCTAssertTrue(close.exists)
            guard close.exists else { return }
            close.tap()
            sleep(2)
        }
    }

    /// Whether the handle takes a tap, a tap on its line alone, and a drag.
    private func grip(_ look: String) {
        app.launchEnvironment["TRIAL"] = look
        start(look, demo: "projects", hint: "What do you want to make?")
        openPhotos(wait: 15)
        XCTAssertTrue(handle.exists)
        guard handle.exists else { return }
        let low = handle.frame.minY
        point(201, low + 10)
        sleep(2)
        print("TRIAL \(look) low \(low) line \(handle.frame.minY)")
        if handle.frame.minY < low - 100 { point(201, handle.frame.minY + 10); sleep(2) }
        point(201, handle.frame.minY + 30)
        sleep(2)
        keep("tapped")
        print("TRIAL \(look) beneath \(handle.frame.minY)")
        if handle.frame.minY < low - 100 { point(201, handle.frame.minY + 30); sleep(2) }
        drag(up: true)
        keep("dragged-up")
        print("TRIAL \(look) up \(handle.frame.minY)")
        drag(up: false)
        keep("dragged-down")
        print("TRIAL \(look) down \(handle.exists ? handle.frame.minY : -1)")
    }

    func testGripBase() { grip("Base") }
    func testGripFaint() { grip("Faint") }
    func testGripShade() { grip("Shade") }
    func testGripHalf() { grip("Half") }
    func testGripSolid() { grip("Solid") }
    func testGripStrip() { grip("Strip") }

    private func heights(_ look: String) {
        app.launchEnvironment["TRIAL"] = look
        start(look, demo: "projects", hint: "What do you want to make?")
        openPhotos(wait: 15)
        close.tap()
        sleep(2)
        any("What do you want to make?").tap()
        sleep(3)
        openPhotos(wait: 8)
        for step in 0...20 {
            let photo = app.images.matching(NSPredicate(format: "label BEGINSWITH %@", "Photo,")).firstMatch
            print("TRIAL \(look) height \(340 + step * 20) photo \(photo.exists ? photo.frame.width : 0)")
            if step % 5 == 0 { keep("height-\(340 + step * 20)") }
            app.buttons["Search all photos"].firstMatch.tap()
            sleep(2)
        }
    }

    func testPlain() { heights("Plain") }
    func testBleed() { heights("Bleed") }

    func testBase() { columns("Base") }
    func testLate() { columns("Late") }
    func testFixed() { columns("Fixed") }
    func testNoMove() { columns("NoMove") }
    func testNoClip() { columns("NoClip") }
    func testBig() { columns("Big") }
    func testGrow() { columns("Grow") }

    func testModel() {
        start("Model", demo: "reply-conversation", hint: "Ask for a change")
        all("Ask for a change")
    }

    func testProjects() {
        start("Projects", demo: "projects", hint: "What do you want to make?")
        all("What do you want to make?")
    }

    /// The bar is in a sheet of its own there.
    func testPanel() {
        start("Panel", demo: "parameters", hint: "Ask for a change")
        keep("before")
        openPhotos(wait: 20)
        keep("open")
        XCTAssertTrue(handle.exists)
        guard handle.exists else { return }
        point(200, handle.frame.minY + 90)
        sleep(2)
        keep("picked")
        let attach = any("Attach ")
        XCTAssertTrue(attach.exists)
        guard attach.exists else { return }
        attach.tap()
        for _ in 0..<40 where count < 1 { sleep(1) }
        keep("attached")
        XCTAssertEqual(count, 1)
    }
}
