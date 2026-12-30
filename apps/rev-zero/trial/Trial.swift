import XCTest

final class Trial: XCTestCase {
    let app = XCUIApplication(bundleIdentifier: "com.taucad.revzero")
    func start(_ view: String, _ more: [String] = []) { app.launchArguments = ["--demo", view] + more; app.launch(); sleep(18) }
    func at(_ x: Double, _ y: Double) -> XCUICoordinate { app.coordinate(withNormalizedOffset: CGVector(dx: x, dy: y)) }
    func drag(_ a: (Double, Double), _ b: (Double, Double), slow: Bool = false) {
        at(a.0, a.1).press(forDuration: 0.05, thenDragTo: at(b.0, b.1), withVelocity: slow ? 150 : 900, thenHoldForDuration: slow ? 0.5 : 0); sleep(3)
    }
    var tile: XCUIElement { app.buttons["What it saw, picture 1 of 3"] }
    func say(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot()); shot.name = name; shot.lifetime = .keepAlways; add(shot)
        print("TRIAL \(name): row in reach \(tile.exists && tile.isHittable)")
    }
    let down = ((0.5, 0.4), (0.5, 0.9))

    func test2New() {
        start("pictures-shown"); say("new open"); drag(down.0, down.1); say("new swiped")
        guard tile.exists && tile.isHittable else { return }
        tile.tap(); sleep(3); say("tapped open"); drag(down.0, down.1); say("tapped swiped")
    }
    func test3Short() { start("pictures-shown"); drag((0.5, 0.45), (0.5, 0.5), slow: true); say("short drag") }
    func test4Another() { start("pictures-shown"); drag((0.9, 0.5), (0.1, 0.5)); drag((0.9, 0.5), (0.1, 0.5)); say("another open"); drag(down.0, down.1); say("another swiped") }
    func test5Zoomed() { start("pictures-shown"); at(0.5, 0.5).doubleTap(); sleep(2); say("zoomed"); drag(down.0, down.1); say("zoomed swiped") }
    func test6Marked() { start("pictures-marked", ["--by-hand"]); say("marked open"); drag(down.0, down.1); say("marked swiped") }
    func test7Finger() {
        start("pictures-shown"); app.buttons["Draw on it"].tap(); sleep(2); say("pens")
        at(0.3, 0.45).press(forDuration: 0.05, thenDragTo: at(0.7, 0.55)); sleep(1); say("line drawn")
        drag((0.5, 0.45), (0.5, 0.6)); say("second line, still open")
        app.buttons["Undo"].tap(); sleep(1); say("one line undone")
        app.buttons["Share"].tap(); sleep(4); say("share")
    }
    func test8Pinch() {
        start("pictures-shown"); app.pinch(withScale: 2.5, velocity: 2); sleep(1); say("pinched")
        app.pinch(withScale: 0.3, velocity: -2); sleep(1); say("pinched back"); at(0.5, 0.75).tap(); sleep(2); say("bar away"); drag(down.0, down.1); say("pinched swiped")
    }
    func test9Cross() { start("pictures-shown"); app.buttons["Close"].firstMatch.tap(); sleep(2); say("cross") }
}
