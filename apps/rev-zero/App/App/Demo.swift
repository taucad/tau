#if DEBUG
import Foundation
import QuickLook
import RealityKit
import UIKit

/// Opens a known project on a known view, so CI can photograph every screen. Debug builds only.
///
/// `simctl launch booted com.taucad.revzero --demo parts`
enum Demo {
    static func run(in app: AppModel) async {
        let arguments = ProcessInfo.processInfo.arguments
        guard let flag = arguments.firstIndex(of: "--demo"), arguments.indices.contains(flag + 1) else { return }
        let view = arguments[flag + 1]
        for project in app.projects where project.name == name || Example.all.contains(where: { $0.name == project.name }) { await app.delete(project) }
        // Written straight away, so CI sees it even if the app then stops.
        setvbuf(stdout, nil, _IONBF, 0)
        if view == "welcome" { return print("demo ready: welcome") } // lint: allow read by CI
        do {
            if view.hasPrefix("assembly"), let example = Example.all.first {
                try await app.open(example)
                await app.document?.settled()
                _ = await app.go(to: view == "assembly-parts" ? .parts : view == "assembly-sliders" ? .sliders : .model)
                if view == "assembly-shared" { try await showShared(in: app) }
                return print("demo ready: \(view) \(app.document?.summary(withSource: false) ?? "")") // lint: allow read by CI
            }
            if view == "check" { return try await check(in: app) }
            try await app.create(named: name)
            app.document?.write(source)
            app.document?.say(ChatEntry(role: .person, text: "Make a desk tidy with a pen cup and a tray"))
            app.document?.say(ChatEntry(role: .assistant, text: "Here is a desk tidy with a cup for pens and a shallow tray. The cup is 80 mm tall, so short pencils still stand out."))
            await app.document?.settled()
            switch view {
            case "projects": await app.close()
            case "settings":
                await app.close()
                app.showsSettings = true
            case "selection":
                app.document?.selection = app.document?.scene?.build.instances.first.flatMap { part in
                    part.sourceStart.flatMap { start in part.sourceEnd.map { start..<$0 } }
                }
            default: _ = await app.go(to: Destination(rawValue: view) ?? .model)
            }
            print("demo ready: \(view) \(app.document?.summary(withSource: false) ?? "")") // lint: allow read by CI
        } catch {
            print("demo failed: \(error)") // lint: allow read by CI
        }
    }

    /// Share the open model as USDZ, read it back with RealityKit, and open it in the system's own viewer.
    private static func showShared(in app: AppModel) async throws {
        guard let document = app.document else { return }
        let data = try await document.engine.export(source: document.source, overrides: document.overrideList, format: .usdz)
        let file = try ExportedFile(data: data, name: document.project.name, format: .usdz)
        let size = try await Entity(contentsOf: file.url).visualBounds(relativeTo: nil).extents
        print("shared: \(data.count) bytes, \(size.x) × \(size.y) × \(size.z) m") // lint: allow read by CI
        try data.write(to: .documentsDirectory.appending(path: "shared.usdz"))
        let viewer = QLPreviewController()
        shared = Shared(url: file.url)
        viewer.dataSource = shared
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        scene?.keyWindow?.rootViewController?.present(viewer, animated: false)
        // It reads the file in a process of its own and does not say when it is done. Covering the first screen
        // cancels the work that screen started, which is this, so the wait is a task apart.
        await Task { try? await Task.sleep(for: .seconds(12)) }.value
    }

    private static var shared: Shared?

    private final class Shared: NSObject, QLPreviewControllerDataSource {
        let url: URL
        init(url: URL) { self.url = url }
        func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }
        func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> any QLPreviewItem { url as NSURL }
    }

    // MARK: - The feedback loop

    /// Replies to play instead of asking the gateway, so the whole loop runs where nobody is signed in.
    private static var script: [Reply] = []
    private static var pictures = 0

    /// A mug whose handle floats beside it. The script says it is done without noticing; the app has to notice.
    private static func check(in app: AppModel) async throws {
        try await app.create(named: name)
        script = [
            call("write_model", ["source": .string(mug), "expect": expect]),
            Reply(content: [["type": "text", "text": "Here is your mug."]], text: "Here is your mug.", stopReason: "end_turn"),
            call("edit_model", ["edits": [["find": "translate([width / 2 + 30, 0,", "replace": "translate([width / 2, 0,"]], "expect": expect]),
            call("look_at_model", ["from": "inside_from_front", "expecting": "A hollow body with an even wall and a solid floor."]),
            call("look_at_model", ["from": "front", "part": "grip", "expecting": "A ring that runs into the wall."]),
            Reply(
                content: [["type": "text", "text": "The mug is ready, with its handle joined on."]],
                text: "The mug is ready, with its handle joined on.", stopReason: "end_turn"
            ),
        ]
        app.agent.send("Make a mug")
        while app.agent.isWorking { try await Task.sleep(for: .milliseconds(50)) }
        print("check: \(script.count) replies left, problem: \(app.agent.problem ?? "none")") // lint: allow read by CI
        print("demo ready: check") // lint: allow read by CI
    }

    /// The next scripted reply. Prints what the assistant was sent and keeps the pictures for CI.
    static func nextReply(to messages: [JSONValue]) -> Reply? {
        guard !script.isEmpty else { return nil }
        for block in messages.last?["content"]?.array ?? [] {
            for item in block["content"]?.array ?? [block] {
                if let text = item["text"]?.string { print("check: \(text)") } // lint: allow read by CI
                guard let encoded = item["source"]?["data"]?.string, let data = Data(base64Encoded: encoded) else { continue }
                pictures += 1
                try? data.write(to: .documentsDirectory.appending(path: "check-\(pictures).jpg"))
            }
        }
        return script.removeFirst()
    }

    private static func call(_ name: String, _ input: JSONValue) -> Reply {
        let id = "demo_\(name)"
        return Reply(
            content: [["type": "tool_use", "id": .string(id), "name": .string(name), "input": input]],
            calls: [ToolCall(id: id, name: name, input: input)], stopReason: "tool_use"
        )
    }

    private static let expect: JSONValue = [
        "size": [106, 80, 90], "bodies": 1, "look": "A white mug with a red ring handle joined to its right side.",
    ]
    private static let mug = """
    // How tall it is
    height = 90; // [60:1:140]
    // Across the outside
    width = 80; // [60:1:110]
    wall = 3; // [2:0.2:6]
    /* [Hidden] */
    $fn = 64;
    module body() {
        difference() {
            cylinder(h = height, d = width);
            translate([0, 0, wall]) cylinder(h = height, d = width - 2 * wall);
        }
    }
    module grip() {
        difference() {
            translate([width / 2 + 30, 0, height / 2]) rotate([90, 0, 0]) rotate_extrude() translate([22, 0]) circle(d = 8);
            cylinder(h = height, d = width - wall);
        }
    }
    color("White") body();
    color("Tomato") grip();
    """

    private static let name = "Desk tidy"
    private static let source = """
    /* [Cup] */
    // How tall the pen cup is
    cup_height = 80; // [40:1:140]
    // Across the outside of the cup
    cup_width = 64; // [40:1:100]
    /* [Tray] */
    // Length of the tray
    tray_length = 120; // [80:1:200]
    // Show the divider
    divider = true;
    // Wall thickness everywhere
    wall = 2.4; // [1.2:0.2:5]
    /* [Hidden] */
    $fn = 72;

    module pen_cup() {
        difference() {
            cylinder(h = cup_height, d = cup_width);
            translate([0, 0, wall]) cylinder(h = cup_height, d = cup_width - wall * 2);
            for (angle = [0:60:300]) rotate([0, 0, angle]) translate([cup_width / 2, 0, cup_height / 2])
                rotate([0, 90, 0]) cylinder(h = 20, d = 14, center = true);
        }
    }
    module rounded(size, height) {
        linear_extrude(height) offset(r = 8) offset(delta = -8) square(size, center = true);
    }
    module tray() {
        difference() {
            rounded([tray_length, 70], 22);
            translate([0, 0, wall]) rounded([tray_length - wall * 2, 70 - wall * 2], 30);
        }
    }
    color("SteelBlue") translate([-cup_width / 2 - 8, 0, 0]) pen_cup();
    color("Gainsboro") translate([tray_length / 2 + 8, 0, 0]) tray();
    if (divider) color("Tomato") translate([tray_length / 2 + 8, 0, 0]) translate([-wall / 2, -33, 1]) cube([wall, 66, 18]);
    """
}
#endif
