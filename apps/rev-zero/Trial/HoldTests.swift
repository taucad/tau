import XCTest

final class HoldTests: XCTestCase {
    private func keep(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    private func model(_ view: String, _ more: [String] = []) -> XCUIElement {
        let app = XCUIApplication()
        app.launchArguments = ["--demo", view] + more
        app.launch()
        let model = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Model of'")).firstMatch
        XCTAssertTrue(model.waitForExistence(timeout: 240))
        sleep(25)
        return model
    }

    private func value(_ model: XCUIElement) -> String { model.value as? String ?? "" }

    private func at(_ model: XCUIElement, _ x: Double, _ y: Double) -> XCUICoordinate { model.coordinate(withNormalizedOffset: CGVector(dx: x, dy: y)) }

    func testNew() {
        continueAfterFailure = true
        let model = model("assembly")
        let start = value(model)
        keep("1-start")
        at(model, 0.5, 0.5).tap()
        sleep(1)
        let first = value(model)
        XCTAssertTrue(first.contains("selected"), "one tap selects: \(first)")
        keep("2-tapped")
        at(model, 0.03, 0.2).tap()
        sleep(1)
        XCTAssertFalse(value(model).contains("selected"), "a tap beside it lets go: \(value(model)) / \(start)")
        model.pinch(withScale: 2, velocity: 2)
        sleep(2)
        keep("3-near")
        at(model, 0.5, 0.5).doubleTap()
        sleep(2)
        XCTAssertFalse(value(model).contains("selected"), "two taps select nothing: \(value(model))")
        keep("4-whole-again")
        at(model, 0.5, 0.5).tap()
        sleep(1)
        let kept = value(model)
        XCTAssertTrue(kept.contains("selected"))
        at(model, 0.03, 0.2).doubleTap()
        sleep(2)
        XCTAssertEqual(value(model), kept, "two taps beside it keep what was selected")
        keep("5-kept")
        at(model, 0.5, 0.5).press(forDuration: 0.05, thenDragTo: at(model, 0.7, 0.55))
        sleep(2)
        XCTAssertEqual(value(model), kept, "a turn selects nothing")
        keep("6-turned")
    }

    func testOld() {
        let model = model("assembly", ["--old-taps"])
        for _ in 0..<3 {
            at(model, 0.5, 0.5).tap()
            sleep(1)
            at(model, 0.03, 0.2).tap()
            sleep(1)
        }
    }

    func testLarge() {
        let model = model("engine-parts")
        for x in [0.4, 0.5, 0.6] {
            at(model, x, 0.3).tap()
            sleep(1)
        }
        keep("7-engine")
    }
}
