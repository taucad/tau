#if DEBUG
import Decider
import Foundation
import RealityKit
import RevZeroCore
import SwiftUI

/// Opens a known project on a known view, so CI can photograph every screen. Debug builds only.
///
/// `simctl launch booted com.taucad.revzero --demo parts`
enum Demo {
    /// The view asked for, from the start.
    static let view: String? = {
        let arguments = ProcessInfo.processInfo.arguments
        guard let flag = arguments.firstIndex(of: "--demo"), arguments.indices.contains(flag + 1) else { return nil }
        return arguments[flag + 1]
    }()

    /// The shape to stand in, from the start: `sideways`, or the size of a window in points, such as `507x900` or, for an iPad on its side, `1194x834`.
    private static let shape: String? = {
        let arguments = ProcessInfo.processInfo.arguments
        guard let flag = arguments.firstIndex(of: "--shape"), arguments.indices.contains(flag + 1) else { return nil }
        return arguments[flag + 1]
    }()

    /// What a bar should show by itself, once the view is ready for it.
    struct Composer {
        var chooser: Chooser?
        var draft = ""
        var pictures: [Data] = []
        var showsPhotos = false
    }
    static var prepared: Composer?

    /// Whether the bar of a session, or of the project or a page, is the one that this view writes in.
    static func writes(toSession isSession: Bool, hasProject: Bool) -> Bool {
        guard let view else { return false }
        if view.hasPrefix("threads-"), view != "threads-model-new" { return isSession }
        return !isSession && ["composer", "composer-pictures", "photos", "working-typing", "models-project", "threads-model-new"].contains(view) == hasProject
    }

    static func composer() async -> Composer? {
        guard let view, ["composer", "composer-pictures", "photos", "working-typing", "models", "models-project", "more-models", "effort", "designs", "kernels", "teams", "composer-projects", "threads-writing", "threads-model", "threads-model-new"].contains(view) else { return nil }
        while prepared == nil {
            do { try await Task.sleep(for: .milliseconds(200)) } catch { return nil }
        }
        return prepared
    }

    /// Pictures of every shape with the model on them: square, high as a phone's screen and dark, and wide.
    static func photos(of app: AppModel, count: Int) async -> [Data] {
        var photos: [Data] = []
        for place in 0..<count {
            let size = [CGSize(width: 512, height: 512), CGSize(width: 590, height: 1_278), CGSize(width: 1_280, height: 640)][place % 3]
            guard let model = await closeUp(in: app, from: place < 3 ? .front : .corner).flatMap(UIImage.init(data:)) else { continue }
            photos.append(UIGraphicsImageRenderer(size: size).jpegData(withCompressionQuality: 0.9) { context in
                UIColor(white: place % 3 == 1 ? 0.1 : 0.85, alpha: 1).setFill()
                context.fill(CGRect(origin: .zero, size: size))
                model.draw(in: CGRect(x: (size.width - 512) / 2, y: (size.height - 512) / 2, width: 512, height: 512))
            })
        }
        return photos
    }

    /// The open model, as the assistant sees it.
    private static func closeUp(in app: AppModel, from direction: ViewDirection) async -> Data? {
        guard let scene = app.document?.scene else { return nil }
        return await app.renderer?.closeUp(of: scene, from: direction, size: 512)
    }

    /// What was seen in some work: three pictures in one row, and one more after a change.
    static func looks(in app: AppModel, isOver: Bool) async -> WorkLog? {
        guard let project = app.document?.id else { return nil }
        var log = WorkLog(start: .now.addingTimeInterval(-997))
        func add(_ words: String, _ direction: ViewDirection? = nil) async {
            var picture: UUID?
            if let direction, let data = await closeUp(in: app, from: direction) { picture = await app.store.keep(picture: data, of: project) }
            log.begin(words, call: words)
            log.finish(call: words, as: words, picture: picture)
        }
        await add(AgentTool.readModel.done)
        for direction in [ViewDirection.front, .corner, .top] { await add(AgentTool.lookAtModel.done, direction) }
        await add(AgentTool.setParameters.done)
        await add(AgentTool.lookAtModel.done, .right)
        return isOver ? log.closed : log
    }

    /// Claims about a block with a bore and a loose pin, asked as the assistant asks them: some that hold, a shaft that is too thick, and one that
    /// cannot be answered. The person reads them in the drawer of its work.
    private static func claims(in app: AppModel) async throws {
        try await app.create(named: "Bearing block")
        guard let document = app.document else { return }
        document.write(block)
        await document.settled()
        func bar(_ name: String, _ diameter: String) -> JSONValue {
            ["name": .string(name), "material": "none", "shape": "bar", "from": ["0", "-20", "high / 2"], "to": ["0", "20", "high / 2"], "diameter": .string(diameter)]
        }
        let input: JSONValue = ["claims": [
            bar("The 20 mm shaft goes through with a little play", "bore - 0.1"),
            bar("A 20.5 mm shaft goes through", "20.5"),
            ["name": "There is a wall of 3 mm all round the bore", "material": "full", "shape": "ring", "from": ["0", "-6", "high / 2"], "to": ["0", "6", "high / 2"], "diameter": "bore + 6", "hole": "bore + 0.1"],
            ["name": "It fits a printer of 180 mm", "material": "all_within", "shape": "box", "from": ["-90", "-90", "0"], "to": ["90", "90", "180"]],
            ["name": "The pin turns freely in its hole", "material": "apart", "parts": ["block", "pin"], "gap": "play - 0.02"],
            bar("The axle goes through", "axle"),
        ]]
        try await show(claims: input, in: app)
    }

    /// Claims about a pebble that is written as a formula: how far its triangles are off that, and how much they hold.
    private static func claimsOfShape(in app: AppModel) async throws {
        try await app.create(named: "Pebble")
        guard let document = app.document else { return }
        document.write(["main.field": pebble], start: "main.field")
        await document.settled()
        try await show(claims: ["claims": [
            ["name": "What is printed is the shape that was meant", "material": "true_shape", "off": "0.2"],
            ["name": "It is exact to a two-hundredth of a millimetre", "material": "true_shape", "off": "0.005"],
            ["name": "It takes 9 to 10 cm³ of plastic", "material": "volume", "least": "9000", "most": "10000"],
        ]], in: app)
    }

    /// Claims about a door on its pin: how it opens, how it is put together and how it prints.
    private static func claimsOfMotion(in app: AppModel) async throws {
        try await app.create(named: "Small door")
        guard let document = app.document else { return }
        document.write(door)
        await document.settled()
        func opens(_ name: String, _ end: String) -> JSONValue {
            ["name": .string(name), "motion": "turns", "parts": ["frame", "door"], "from": ["-34", "-9", "0"], "to": ["-34", "-9", "1"], "start": "0", "end": .string(end), "gap": "0.3"]
        }
        try await show(claims: ["claims": [
            opens("The door opens by a right angle", "-90"),
            opens("It opens all the way round to the back", "-270"),
            ["name": "The door lifts off its pin", "motion": "comes_out", "part": "door", "toward": ["0", "0", "1"], "gap": "0.1"],
            ["name": "No wall of the door is thinner than 2 mm", "made": "walls", "part": "door", "least": "2"],
            ["name": "The door prints as it stands", "made": "printed", "part": "door"],
        ]], in: app)
    }

    /// Has the claims checked as when the assistant asks, and opens the drawer of its work.
    private static func show(claims input: JSONValue, in app: AppModel) async throws {
        guard let document = app.document else { return }
        var work = TurnWork(base: document.revision)
        let call = ToolCall(id: "demo", name: AgentTool.checkClaims.rawValue, input: input)
        var log = WorkLog(start: .now.addingTimeInterval(-14))
        log.begin(AgentTool.readModel.done, call: "read")
        log.finish(call: "read", as: AgentTool.readModel.done)
        log.begin(AgentTool.checkClaims.progress, AgentTool.checkClaims.detail(of: input), call: call.id)
        let result = await app.run(call, work: &work, in: app.agent)
        let end = result.end(of: .checkClaims)
        log.finish(call: call.id, as: end.words, end.how, detail: result.told?.words)
        for line in result.text.split(separator: "\n") { print("claims: \(line)") } // lint: allow read by CI
        app.panel = .conversation
        try await Task.sleep(for: .seconds(1))
        app.drawer = .work(log.closed ?? log)
        try await Task.sleep(for: .seconds(2))
    }

    private static let pebble = """
    bounds = [[-21, -13, -13], [21, 13, 13]];
    function large(p) = norm(p - [8, 0, 0]) - 11;
    function small(p) = norm(p + [8, 0, 0]) - 9;
    function field(p) = (large(p) + small(p) - sqrt((large(p) - small(p)) * (large(p) - small(p)) + 16)) / 2;
    """

    private static let door = """
    play = 0.4; // [0.2:0.1:1]
    /* [Hidden] */
    $fn = 64;
    module frame() {
      difference() {
        translate([-46, -5, 0]) cube([92, 10, 74]);
        translate([-40, -6, 4]) cube([80, 12, 66]);
      }
      translate([-34, -9, 2]) cylinder(d = 5, h = 70);
      for (z = [0, 70]) translate([-37, -12, z]) cube([6, 8, 4]);
    }
    module door() difference() {
      union() {
        translate([-34, -11, 5]) cube([72, 4, 64]);
        translate([-34, -9, 5]) cylinder(d = 10, h = 64);
      }
      translate([-34, -9, 4]) cylinder(d = 5 + 2 * play, h = 66);
    }
    frame();
    door();
    """

    private static let block = """
    bore = 20; // [16:0.5:24]
    thick = 12; // [8:1:16]
    play = 0.2; // [0.1:0.05:0.5]
    /* [Hidden] */
    high = bore + 16;
    $fn = 96;
    module block() difference() {
      translate([-40, -thick / 2, 0]) cube([80, thick, high]);
      translate([0, 0, high / 2]) rotate([90, 0, 0]) cylinder(d = bore, h = 2 * thick, center = true);
      translate([28, 0, -1]) cylinder(d = 6 + 2 * play, h = high + 2);
    }
    module pin() translate([28, 0, 0]) cylinder(d = 6, h = high + 10);
    block();
    pin();
    """

    /// The assistant writes what does not build, asks its model something, and corrects what it wrote. The model is there all
    /// the time, and the step that failed says why.
    private static func refuse(in app: AppModel) async throws {
        guard let document = app.document else { return }
        await document.settled()
        var work = TurnWork(base: document.revision), log = WorkLog(start: .now.addingTimeInterval(-40))
        func call(_ tool: AgentTool, _ input: JSONValue) async -> ToolResult {
            log.begin(tool.progress, tool.detail(of: input), isCode: tool.showsCode, call: tool.rawValue)
            let result = await app.run(ToolCall(id: tool.rawValue, name: tool.rawValue, input: input), work: &work, in: app.agent)
            let end = result.end(of: tool)
            log.finish(call: tool.rawValue, as: end.words, end.how)
            return result
        }
        func says(_ what: String, _ isSo: Bool) { print("steps: \(what): \(isSo)") } // lint: allow read by CI
        _ = await call(.readModel, [:])
        let (version, source) = (document.version, document.source)
        let expect: JSONValue = ["size": [120, 80, 80], "bodies": 1, "look": "The pen cup on its tray."]
        let broken = await call(.editModel, ["edits": [["find": "module pen_cup() {", "replace": "rim = 3;\nmodule pen_cup() {{"]], "expect": expect])
        await document.settled()
        says("what does not build is refused, and the model stays", broken.failed && document.version == version && document.source == source && document.failure == nil)
        let check = await app.check(&work, of: document)
        says("the turn does not end quietly on it", check.verdict == .doubtful)
        let asked = await call(.askModel, ["about": "How wide the cup is inside", "script": "echo(inside = cup_width - wall * 2);"])
        says("a question has an answer, and the model stays", asked.text == "inside = 59.2" && document.version == version)
        _ = await call(.askModel, ["about": "How thick the rim is", "script": "echo("])
        let hardware = await call(.readModel, ["file": "workshop/hardware.ts"])
        says("a file that every project has can be read", !hardware.failed && hardware.text.contains("screwHole"))
        let mended = await call(.editModel, ["edits": [["find": "module pen_cup() {{", "replace": "module pen_cup() {"]], "expect": expect])
        await document.settled()
        says("a correction goes on from the draft and lands", !mended.failed && document.source.contains("rim = 3;") && document.failure == nil)
        try await comeBack(to: document, in: app, says: says)
        app.panel = .conversation
        try await Task.sleep(for: .seconds(1))
        if let log = log.closed { app.drawer = .work(log) }
        try await Task.sleep(for: .seconds(2))
    }

    /// The project is closed while one of its agents is at work, and opened again. It goes on with what it had read, and what
    /// somebody has changed meanwhile it has to read first.
    private static func comeBack(to former: ModelDocument, in app: AppModel, says: (String, Bool) -> Void) async throws {
        guard let read = await former.page(in: former.view)?.now else { return }
        var work = TurnWork(base: 0, seen: [:])
        work.saw(read)
        guard let known = work.known(in: read) else { return says("what an agent had read is kept", false) }
        let kept = try JSONDecoder().decode(Known.self, from: JSONEncoder().encode(known))
        await app.close()
        try await app.open(former.project)
        guard let document = app.document, document !== former else { return says("the project is open again", false) }
        await document.settled()
        func edit(_ find: String, _ replace: String) async -> ToolResult {
            var work = TurnWork(base: 0, isBrief: true, seen: [:])
            (work.view, work.author) = (document.view, SceneAuthor(name: "Rim", request: UUID(), number: 1))
            work.wakes(knowing: kept)
            let input: JSONValue = ["edits": [["find": .string(find), "replace": .string(replace)]], "expect": ["size": [120, 80, 80], "bodies": 1, "look": "The cup."]]
            return await app.run(ToolCall(id: "edit", name: AgentTool.editModel.rawValue, input: input), work: &work, in: app.agent)
        }
        let first = await edit("rim = 3;", "rim = 4;")
        await document.settled()
        says("after the project was closed an agent goes on where it was", !first.failed && document.source.contains("rim = 4;"))
        let second = await edit("rim = 4;", "rim = 5;")
        await document.settled()
        says("what was changed meanwhile it has to read first", second.failed && document.source.contains("rim = 4;"))
    }

    /// The pictures of the work in their rows, then as large as the screen, and one that was drawn on in the next message.
    private static func lookThrough(in app: AppModel) async throws {
        guard let log = await looks(in: app, isOver: true), let project = app.document?.id else { return }
        app.panel = .conversation
        try await Task.sleep(for: .seconds(1))
        app.drawer = .work(log)
        try await Task.sleep(for: .seconds(2))
        let files = log.looks.map { app.store.seenPicture($0.name, of: project) }
        print("pictures: rows of \(log.steps.indices.map { log.looks(under: $0).count }.filter { $0 > 0 }), kept \(await app.store.there(files).count)") // lint: allow read by CI
        guard view != "pictures" else { return }
        await app.show(files, from: files[1])
        try await Task.sleep(for: .seconds(3))
        var front = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow?.rootViewController }.first
        while let next = front?.presentedViewController { front = next }
        guard let show = front as? Slideshow else { return print("pictures: no slideshow") } // lint: allow read by CI
        print("pictures: shown \(show.slides.place + 1) of \(show.slides.count)") // lint: allow read by CI
        guard view != "pictures-shown" else { return }
        guard view != "pictures-alone" else { return show.tap() }
        guard view != "pictures-pulled" else { return try await pull(show, files: files, in: app) }
        // As with a finger. A Mac with much to do may take long to read the picture, and nobody can draw on it before.
        for _ in 0..<40 where !show.isThere { try await Task.sleep(for: .milliseconds(500)) }
        show.pencil()
        show.drawRing()
        for _ in 0..<40 where !show.isMarked { try await Task.sleep(for: .milliseconds(500)) }
        guard view == "pictures-marked" else { return }
        try await Task.sleep(for: .seconds(1))
        show.dismiss(animated: true)
        for _ in 0..<40 where app.agent.draft.pictures.isEmpty { try await Task.sleep(for: .milliseconds(500)) }
        // Time for a second one, which there must not be.
        try await Task.sleep(for: .seconds(2))
        print("pictures: in the message \(app.agent.draft.pictures.count), over it: \(app.drawer == nil ? "nothing" : "the drawer")") // lint: allow read by CI
    }

    /// A finger pulls a picture away and brings it back, which leaves it open, then lets go of it on the way out. The way
    /// back into its place and out again is photographed, slowly enough to be seen. At the end a finger has hold of it.
    private static func pull(_ show: Slideshow, files: [URL], in app: AppModel) async throws {
        guard let window = show.view.window else { return }
        let spot = CGPoint(x: window.bounds.midX + 40, y: window.bounds.midY)
        func drag(_ show: Slideshow, through places: [CGFloat], speed: CGFloat) {
            show.grab(at: spot)
            for place in places { show.pull(by: CGVector(dx: place / 4, dy: place)) }
            show.letGo(at: CGVector(dx: 0, dy: speed))
        }
        func photograph(_ name: String) async throws {
            for number in 0..<6 {
                let picture = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: false) }
                try picture.jpegData(compressionQuality: 0.8)?.write(to: .documentsDirectory.appending(path: "picture-\(name)-\(number).jpg"))
                try await Task.sleep(for: .milliseconds(500))
            }
            window.layer.speed = 1
            try await Task.sleep(for: .seconds(2))
        }
        drag(show, through: [100, 300, 250], speed: 0)
        try await Task.sleep(for: .seconds(1))
        print("pictures: brought back it stays: \(AppModel.slideshow === show), as large as before: \(show.isAtRest)") // lint: allow read by CI
        window.layer.speed = 0.1
        drag(show, through: [100, 200], speed: 300)
        try await photograph("closing")
        print("pictures: pulled away it closes: \(AppModel.slideshow == nil), its place is filled: \(PicturesOut.shared.name == nil)") // lint: allow read by CI
        window.layer.speed = 0.1
        await app.show(files, from: files[1])
        try await photograph("opening")
        guard let again = AppModel.slideshow else { return }
        print("pictures: open again: \(again.isAtRest)") // lint: allow read by CI
        again.grab(at: spot)
        again.pull(by: CGVector(dx: -60, dy: 180))
    }

    /// Turn the screen, or make the window as small as beside another app. The system tells an app nothing else then.
    private static func takeShape() async {
        guard let shape, let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first, let window = scene.keyWindow else { return }
        let sides = shape.split(separator: "x").compactMap { Double($0) }
        if sides.count == 2 {
            // An iPad does not turn for an app. A window wider than its screen is drawn smaller, so all of it can be seen.
            let room = scene.effectiveGeometry.coordinateSpace.bounds.size
            let scale = min(1, room.width / sides[0], room.height / sides[1])
            window.bounds = CGRect(x: 0, y: 0, width: sides[0], height: sides[1])
            window.transform = CGAffineTransform(scaleX: scale, y: scale)
            window.center = CGPoint(x: sides[0] * scale / 2, y: sides[1] * scale / 2)
            window.traitOverrides.horizontalSizeClass = sides[0] < 600 ? .compact : .regular
        } else {
            // A busy Mac can let the request run out. It is then answered on another queue, so the answer is no part of the main actor.
            for _ in 0 ..< 5 where !scene.effectiveGeometry.interfaceOrientation.isLandscape {
                scene.requestGeometryUpdate(.iOS(interfaceOrientations: .landscapeRight)) { @Sendable error in print("shape: \(error)") } // lint: allow read by CI
                try? await Task.sleep(for: .seconds(1))
            }
        }
        try? await Task.sleep(for: .seconds(1))
        print("shape: \(window.bounds.size), \(window.traitCollection.horizontalSizeClass.rawValue), \(scene.effectiveGeometry.interfaceOrientation.rawValue), \(scene.screen.bounds.size)") // lint: allow read by CI
    }

    /// CI's Macs share their addresses, and GitHub answers only 60 requests an hour from one without a token.
    private static let token = ProcessInfo.processInfo.environment["GITHUB_TOKEN"].flatMap { $0.isEmpty ? nil : $0 }

    /// A real version of one of Tau's own examples, from GitHub. `link-refused` names one that does not exist.
    /// For `link-private` GitHub turns the first try away, as it does with a private repository, and the account opens it.
    private static func openLink(in app: AppModel) async throws {
        let first = view == "link-private" ? "nobody" : token
        app.links.token = { first }
        let digits = "dea74ba02d354316ddeba0755db052ac29cd0a1", folder = "libs/tau-examples/src/kernels/openscad/fluted-vase"
        let link = VersionLink(host: .gitHub, repository: "911881422", version: digits + (view == "link-refused" ? "5" : "4"), folder: folder)
        guard let path = versionLinkPath(link: link), let address = URL(string: path, relativeTo: Configuration.web), app.links.open(address.absoluteURL, in: app) else {
            return print("demo failed: not a link") // lint: allow read by CI
        }
        if view == "link-reading" { return print("demo ready: link-reading") } // lint: allow read by CI
        await app.links.settled()
        await app.document?.settled()
        print("link: \(app.problem ?? "opened \(app.document?.project.name ?? "nothing"), \(app.document?.scene == nil ? "not built" : "built")")") // lint: allow read by CI
        print("demo ready: \(view ?? "")") // lint: allow read by CI
    }

    /// Tau's own repository, which anybody may read, and a model in it.
    /// Longer than any bar has room for.
    static let longName = "Phone on a stand that also holds a pen, a card, a cup of tea and everything else that lies on a desk"
    private static let repository = GitHub.Repository(id: 911_881_422, name: "tau", owner: "taucad", isPrivate: false, offer: .change, connection: "one")
    private static let vase = "libs/tau-examples/src/kernels/openscad/fluted-vase"

    /// The way a tap in the list goes: look for models, pick one and open it as a project. Then the link to it is opened.
    private static func openFromRepository(in app: AppModel) async throws {
        await app.gitHubProjects.open(repository, in: app)
        if let choice = app.gitHubProjects.choice, let model = choice.models.first(where: { $0.folder == vase }) {
            await app.gitHubProjects.open(model, from: choice, in: app)
        }
        await app.document?.settled()
        let source = app.document?.project.source
        print("repository: \(app.gitHubProjects.problem ?? "opened \(app.document?.project.name ?? "nothing") from \(source?.main.name ?? "nowhere"), \(app.document?.scene == nil ? "not built" : "built")")") // lint: allow read by CI
        app.links.token = { [token] in token }
        if let link = source?.link, app.links.open(link, in: app) {
            await app.links.settled()
            await app.document?.settled()
        }
        let copy = app.document?.project
        print("shared: \(app.problem ?? (copy?.source == nil ? "opened \(copy?.name ?? "nothing"), \(app.document?.scene == nil ? "not built" : "built")" : "no link"))") // lint: allow read by CI
        print("demo ready: repository") // lint: allow read by CI
    }

    static func run(in app: AppModel) async {
        guard let view else { return }
        await takeShape()
        // Kept between runs, so set for each.
        (app.showsLines, app.showsGrid) = (view != "plain", view != "plain")
        // The settings of a project tell what is the same as the app's default.
        app.models.choose(view.hasPrefix("project-setup-") ? "claude-opus-5-6" : nil)
        app.instructions = view.hasPrefix("settings") || view.hasPrefix("project-") ? "My printer has a 0.4 mm nozzle. I use M3 screws." : ""
        app.turn(.debugging, on: ["project-debug", "room-bright"].contains(view))
        app.roomBrightness = view == "room-bright" ? 1 : 0
        app.turn(.deviceModels, on: view == "device" || view == "settings-models" || view.hasPrefix("device-models"))
        app.turn(.github, on: view.hasPrefix("settings-github") || view == "link-private")
        app.turn(.signatures, on: view == "settings-signatures" || view.hasPrefix("settings-github"))
        app.gitHubKeys.show(["one": .on])
        for project in app.projects where project.name == name || project.name == phoneStand || DemoTogether.names.contains(project.name) || Example.all.contains(where: { $0.name == project.name }) { await app.delete(project) }
        app.models.allowed = view == "permission" ? [] : ["Anthropic", "OpenAI"]
        // Written straight away, so CI sees it even if the app then stops.
        setvbuf(stdout, nil, _IONBF, 0)
        print("button shapes: \(UIAccessibility.buttonShapesEnabled ? "on" : "off")") // lint: allow read by CI
        if view.hasPrefix("welcome") { return print("demo ready: \(view)") } // lint: allow read by CI
        do {
            if DemoTogether.views.contains(view) { return try await DemoTogether.run(view, in: app) }
            if view.hasPrefix("assembly"), let example = Example.with(id: "heat-exchanger") {
                try await app.open(example)
                await app.document?.settled()
                // One bolt touched in the model, which shows it among its copies.
                if view == "assembly-copies" { app.document?.select(app.document?.scene?.build.instances.first { $0.name?.hasSuffix("Bottom/Bolts/Bolt_2") == true }) }
                // The same, to be cut from blocks, which takes more than what is left of them.
                if view == "assembly-made" { app.design = .machining }
                // One part made in another way than the rest, picked by the person, with the choice under it.
                if view == "assembly-way", let document = app.document, let core = document.names(titled: "Core") {
                    _ = await app.make(core, by: .sheetMetal, in: document)
                    document.toggleAlone(Set(core))
                }
                _ = await app.go(to: ["assembly-parts", "assembly-copies", "assembly-made", "assembly-way"].contains(view) ? .parts : view == "assembly-parameters" ? .parameters : .model)
                if ["assembly-parts", "assembly-made", "assembly-way"].contains(view) {
                    await app.document?.weigh(for: app.ways(in: app.document))
                    print("weight: \(app.document?.weighing?.report ?? "none")") // lint: allow read by CI
                }
                if view == "assembly-shared" { try await showShared(in: app) }
                return print("demo ready: \(view) \(app.document?.summary(withSource: false) ?? "")") // lint: allow read by CI
            }
            // Parts of the list shown without the rest: every copy of one, one copy, and from a script. Then the way back.
            if view.hasPrefix("alone"), let example = Example.with(id: view == "alone-script" ? "v8-engine" : "heat-exchanger") {
                try await app.open(example)
                await app.document?.settled()
                _ = await app.go(to: .parts)
                try await showAlone(in: app)
                return print("demo ready: \(view)") // lint: allow read by CI
            }
            // A model in one piece, whose parts and conversation are nearly empty: only words of the app stand in them.
            if ["one-piece-parts", "one-piece-conversation"].contains(view), let example = Example.with(id: "gyroid-ball") {
                try await app.open(example)
                await app.document?.settled()
                _ = await app.go(to: view == "one-piece-parts" ? .parts : .conversation)
                return print("demo ready: \(view)") // lint: allow read by CI
            }
            // A script that names its parts, with every copy of one selected.
            if view == "engine-parts", let example = Example.with(id: "v8-engine") {
                try await app.open(example)
                await app.document?.settled()
                _ = await app.go(to: .parts)
                if let pistons = app.document?.scene?.build.parts.first(where: { $0.title == "Piston" }) { app.document?.parts = Set(pistons.names) }
                return print("demo ready: \(view) \(app.document?.selectedTitle ?? "nothing") selected, \(app.document?.summary(withSource: false) ?? "")") // lint: allow read by CI
            }
            // One file with modules: its parts are counted above its steps.
            if view.hasPrefix("chess-") || view.hasPrefix("quadcopter-"), let example = Example.with(id: view.hasPrefix("chess-") ? "chess-set" : "quadcopter") {
                try await app.open(example)
                await app.document?.settled()
                // To be printed: what names no material is taken to be of the usual one, and says so.
                if view == "quadcopter-made" {
                    app.design = .printing
                    await app.document?.weigh(for: app.ways(in: app.document))
                    print("weight: \(app.document?.weighing?.report ?? "none")") // lint: allow read by CI
                }
                if view == "chess-copies" { app.document?.select(app.document?.scene?.build.instances.first { $0.name?.hasSuffix("/pawn_3") == true }) }
                _ = await app.go(to: .parts)
                if view == "chess-steps" { app.document?.selection = app.document?.scene?.build.instances.last.flatMap { part in
                    part.sourceStart.flatMap { start in part.sourceEnd.map { start..<$0 } }
                } }
                return print("demo ready: \(view) \(app.document?.selectedTitle ?? "nothing") selected, \(app.document?.summary(withSource: false) ?? "")") // lint: allow read by CI
            }
            if view == "known-answers" {
                await app.showExamples()
                app.showsKnownAnswers = true
                try await Task.sleep(for: .seconds(1))
                return print("demo ready: known-answers, \(KnownAnswers.ready.count) ready, \(KnownAnswers.shipped?.waiting.count ?? 0) not yet, without a model: \(KnownAnswers.ready.compactMap(\.example).filter { Example.with(id: $0) == nil }.joined(separator: ", "))") // lint: allow read by CI
            }
            // One of those in sight without scrolling.
            if view.hasPrefix("examples"), let example = Example.with(id: "gearbox") {
                await app.showExamples()
                await watchStills(in: app)
                try await hold(.example(example), from: .page, in: app)
                return print("demo ready: \(view)") // lint: allow read by CI
            }
            if view == "vase-shared", let example = Example.with(id: "twisted-vase") {
                try await app.open(example)
                await app.document?.settled()
                try await showShared(in: app)
                return print("demo ready: vase-shared") // lint: allow read by CI
            }
            if view == "repository" { return try await openFromRepository(in: app) }
            if view.hasPrefix("link") { return try await openLink(in: app) }
            if view == "samples" { return try await openEach(in: app) }
            if view == "part-pictures" { return try await drawParts(in: app) }
            if view == "project-before" { return try await DemoBefore.run(in: app) }
            if view == "project-versions" { return try await DemoVersions.run(in: app) }
            if view == "project-question" { return try await DemoVersions.ask(in: app) }
            if view == "project-brought" { return try await DemoVersions.bring(in: app) }
            if view == "library" { return try await showLibrary(in: app) }
            if view.hasPrefix("arm") || view.hasPrefix("box"),
               let example = Example.with(id: view.hasPrefix("arm") ? "robot-arm" : "keepsake-box") {
                try await app.open(example)
                await app.document?.settled()
                if view == "arm-moved" { _ = app.document?.set(["Elbow.position": "-70", "Shoulder.position": "40", "Grip.position": "20"]) }
                await app.document?.settled()
                _ = await app.go(to: view == "arm-parameters" ? .parameters : .model)
                if view == "arm-hand" { try await workByHand(in: app) }
                if view == "arm-passed" { try await passOver(in: app) }
                if view.hasPrefix("arm-tapped") { try await tapParts(in: app, opensList: view == "arm-tapped-list") }
                if view == "box-shared" { try await showShared(in: app) }
                if view == "arm-broken" { try await breakOff(in: app) }
                return print("demo ready: \(view) \(app.document?.summary(withSource: false) ?? "")") // lint: allow read by CI
            }
            if view == "cords-hand", let example = Example.with(id: "elbow") {
                try await app.open(example)
                await app.document?.settled()
                _ = await app.go(to: .model)
                try await pullCords(in: app)
                return print("demo ready: \(view) \(app.document?.summary(withSource: false) ?? "")") // lint: allow read by CI
            }
            if view == "handle-parameters", let example = Example.with(id: "grab-handle") {
                try await app.open(example)
                await app.document?.settled()
                // The bar stands where a rule stops it, and the bends have no room any more.
                _ = app.document?.set(["bar": "20.5", "Room for the hand": "25", "bend": "28"])
                await app.document?.settled()
                _ = await app.go(to: .parameters)
                return print("demo ready: \(view) \(app.document?.summary(withSource: false) ?? "")") // lint: allow read by CI
            }
            if view.hasPrefix("trial") { return try await DemoTrial.run(view, in: app) }
            if view == "passing" { return try await DemoPassing.run(in: app) }
            if view.hasPrefix("checks") { return try await DemoChecks.run(view, in: app) }
            if view.hasPrefix("bench") { return try await DemoBench.run(view, in: app) }
            if view.hasPrefix("analysis") { return try await DemoCheck.run(view, in: app) }
            if view.hasPrefix("device-models") { return try await showDeviceModels(in: app) }
            if view == "check" { return try await check(in: app) }
            if view == "offer" {
                // Taken once, and offered again for the photograph.
                try await ask(for: "Twisted vase", in: app)
                app.agent.openExample()
                while app.document == nil { try await Task.sleep(for: .milliseconds(50)) }
                await app.document?.settled()
                print("offer: opened \(app.document?.project.name ?? "nothing"), \(app.agent.isWorking ? "still working" : "nothing else goes on")") // lint: allow read by CI
                await app.startNew()
                // Nobody taps before the page is there. It brings the keyboard, which goes when the request begins.
                while app.wantsRequest { try await Task.sleep(for: .milliseconds(50)) }
                try await Task.sleep(for: .seconds(1))
                try await ask(for: "Twisted vase", in: app)
                return print("demo ready: offer") // lint: allow read by CI
            }
            if view == "started" { return try await startProject(in: app) }
            if view == "device" { return try await makeFromList(in: app) }
            if view == "stress" {
                let passed = try await Stress.run(in: app)
                return print("demo \(passed ? "ready" : "failed"): stress") // lint: allow read by CI
            }
            if view == "glide" { return try await Glides.run(in: app) }
            if view == "build" { return try await buildAssembly(in: app) }
            if view == "ideas-at-work" { return try await DemoTeam.workInIdeas(in: app) }
            if view.hasPrefix("variants-") { return try await DemoTeam.makeVariants(view, in: app) }
            if view == "team" { return try await DemoTeam.run(in: app) }
            if view.hasPrefix("questions-") { return try await DemoTeam.showQuestions(view, in: app) }
            if view.hasPrefix("threads-") { return try await DemoTeam.show(view, in: app) }
            if ["projects", "sidebar", "preview", "tapped", "list-tapped", "turning", "leaving"].contains(where: view.hasPrefix) { try await fillList(in: app) }
            if DemoPreviews.views.contains(view) { return try await DemoPreviews.run(view, in: app) }
            if view == "room-check" { return try await standInRoom(in: app) }
            if ["room", "room-bright", "room-entering", "room-left"].contains(view), let example = Example.with(id: "robot-arm") {
                try await app.open(example)
                await app.document?.settled()
                guard try await enterRoom(in: app) else { return }
                if view == "room-bright" {
                    Room.newest?.showsBrightness = true
                    try await Task.sleep(for: .seconds(1))
                }
                if view == "room-left" {
                    _ = await app.go(to: .model)
                    try await Task.sleep(for: .seconds(2))
                }
                return print("demo ready: \(view)") // lint: allow read by CI
            }
            if ["room-camera", "room-dim"].contains(view), let example = Example.with(id: "robot-arm") {
                try await app.open(example)
                await app.document?.settled()
                guard try await enterRoom(in: app) else { return }
                // A slow Mac takes its time until the model stands. Before that it goes along with the phone.
                for _ in 0..<60 where app.measurements.log.room["Last picture turned"] == nil { try await Task.sleep(for: .milliseconds(500)) }
                try await lookAtCamera(in: app)
                return print("demo ready: \(view) in the room: \(app.isInRoom)") // lint: allow read by CI
            }
            // Many parts, and two that wear the same picture.
            if ["room-many", "room-alike"].contains(view), let example = Example.with(id: view == "room-many" ? "v8-engine" : "keepsake-box") {
                try await app.open(example)
                await app.document?.settled()
                if view == "room-alike", let source = app.document?.source {
                    app.document?.write(source.replacing("/Materials/Oak>", with: "/Materials/Walnut>"))
                    await app.document?.settled()
                }
                guard try await enterRoom(in: app) else { return }
                try await compareDraws(view, in: app)
                return print("demo ready: \(view) in the room: \(app.isInRoom)") // lint: allow read by CI
            }
            if view == "room-house" {
                try await app.create(named: "Dollhouse")
                app.document?.write(house)
                await app.document?.settled()
                guard try await enterRoom(in: app) else { return }
                return print("demo ready: room-house in the room: \(app.isInRoom)") // lint: allow read by CI
            }
            if view == "room-worked" { return try await workInRoom(in: app) }
            if view == "room-tapped" { return try await tapInRoom(in: app) }
            if view.hasPrefix("room-tried") { return try await DemoTrial.inRoom(view, in: app) }
            if view == "room-beside" { return try await placeBeside(in: app) }
            if ["room-gliding", "room-glided"].contains(view), let example = Example.with(id: "bearing-block") {
                try await app.open(example)
                await app.document?.settled()
                guard try await enterRoom(in: app) else { return }
                try await Task.sleep(for: .seconds(2))
                _ = app.document?.set(["axis": "62", "width": "150"])
                await app.document?.settled()
                try await Task.sleep(for: .seconds(1))
                return print("demo ready: \(view) in the room: \(app.isInRoom)") // lint: allow read by CI
            }
            if view.hasPrefix("room-"), let example = Example.with(id: "robot-arm") {
                try await app.open(example)
                await app.document?.settled()
                guard try await enterRoom(in: app) else { return }
                if view == "room-parts" { app.document?.select(app.document?.scene?.build.instances.last) }
                _ = await app.go(to: view == "room-parts" ? .parts : .parameters)
                try await Task.sleep(for: .seconds(1))
                _ = app.document?.set(["Elbow.position": "-70", "Shoulder.position": "40"])
                await app.document?.settled()
                return print("demo ready: \(view) in the room: \(app.isInRoom), \(app.document?.selectedTitle ?? "nothing") selected") // lint: allow read by CI
            }
            try await app.create(named: name)
            app.document?.write(source)
            app.document?.say(ChatEntry(role: .person, text: "Make a desk tidy with a pen cup and a tray"))
            app.document?.say(ChatEntry(role: .assistant, text: "Here is a desk tidy with a cup for pens and a shallow tray. The cup is 80 mm tall, so short pencils still stand out.", author: app.content.pack.currentModel))
            await app.document?.settled()
            switch view {
            case "projects", "projects-search", "projects-nothing", "projects-filter", "projects-pick":
                if view == "projects-filter" { app.projectKind = .assembly }
                await app.close()
                await app.pictured()
                _ = await app.go(to: .projects)
                if view == "projects" { await waitForRest() }
            case "preview", "preview-landed", "tapped":
                await app.close()
                await app.pictured()
                _ = await app.go(to: .projects)
                if let project = app.projects.first(where: { $0.name == name }) { try await hold(.project(project), from: .page, in: app) }
            case "turning":
                await app.close()
                await app.pictured()
                _ = await app.go(to: .projects)
                try await turnTile(in: app)
            case "preview-list":
                await app.pictured()
                _ = await app.go(to: .projects)
                if let project = app.projects.first(where: { $0.name == "Robot arm" }) { try await hold(.project(project), from: .list, in: app) }
            case "sidebar":
                _ = await app.go(to: .projects)
                // Its own row turns once the model has been left alone.
                try await Task.sleep(for: .seconds(5))
                await measureTurning()
            case "list-tapped": try await openFromList(in: app)
            case "leaving": try await leaveForPages(in: app)
            case "sidebar-conversation": app.panel = .conversation
            case "models", "models-project", "more-models", "effort", "designs", "kernels", "teams":
                if view != "models-project" { await app.close() }
                await app.models.refresh()
                try await Task.sleep(for: .seconds(1))
                prepared = Composer(chooser: view == "designs" ? .design : view == "kernels" ? .kernel : view == "teams" ? .team : .model)
                try await Task.sleep(for: .seconds(1))
            case "composer":
                let picture = await closeUp(in: app, from: .front)
                try await Task.sleep(for: .seconds(1))
                prepared = Composer(draft: "Make the cup taller, like the one in this picture", pictures: [picture].compactMap(\.self))
                try await Task.sleep(for: .seconds(2))
            case "composer-projects":
                // Where a new design begins: the row names what it is designed for.
                await app.close()
                try await Task.sleep(for: .seconds(1))
                prepared = Composer(draft: "A shelf bracket for a heavy plant")
                try await Task.sleep(for: .seconds(2))
            case "composer-tapped":
                // As a finger does it: the system gives the field the keyboard, and nobody tells the bar.
                await app.close()
                _ = await app.go(to: .projects)
                try await Task.sleep(for: .seconds(1))
                try await DemoHold.write()
            case "composer-left":
                await app.close()
                _ = await app.go(to: .projects)
                try await Task.sleep(for: .seconds(1))
                try await DemoHold.write()
                try await DemoHold.leave()
            case "composer-pictures":
                try await Task.sleep(for: .seconds(1))
                prepared = Composer(draft: "Make the cup taller, with a rim like the one in these pictures and a foot as wide as the tray", pictures: await photos(of: app, count: 6))
                try await Task.sleep(for: .seconds(3))
            case "photos":
                try await Task.sleep(for: .seconds(1))
                prepared = Composer(draft: "Make a stand for this", showsPhotos: true)
                try await Task.sleep(for: .seconds(4))
            case "reply", "reply-parameters", "reply-conversation", "reply-formula":
                // Said without touching the model, so there is nothing to check.
                let answer = view == "reply-formula" ? DemoWords.brief : answer
                script = [Reply(content: [["type": "text", "text": .string(answer)]], text: answer, stopReason: "end_turn")]
                try await play("How do I print it?", in: app)
                if view == "reply-parameters" { app.panel = .parameters }
                if view == "reply-conversation" { app.showReply() }
            case "formatting", "formatting-lists", "formatting-wide", "formatting-formulas", "formatting-formulas-more":
                let words = DemoWords.answer(for: view)
                let request = view == "formatting-formulas" ? #"Is \(F = m \cdot g\) all that the strands carry?"# : "Which sliders are there?"
                script = [Reply(content: [["type": "text", "text": .string(words)]], text: words, stopReason: "end_turn")]
                try await play(request, in: app)
                app.showReply()
                try await Task.sleep(for: .seconds(1))
                DemoWords.report(view)
            case "scrolling": try await DemoScroll.run(in: app)
            case "talk-long": await DemoScroll.time(in: app)
            case "streaming", "streaming-half": try await DemoStream.run(view, in: app)
            case "formatting-half":
                // In the middle of a row.
                half = (String(DemoWords.answer(for: view).prefix { $0 != "D" }) + "Diff_lo", {})
                app.agent.send("Which sliders are there?")
                app.showReply()
                try await Task.sleep(for: .seconds(2))
            case "pictures", "pictures-shown", "pictures-alone", "pictures-pulled", "pictures-drawing", "pictures-marked": try await lookThrough(in: app)
            case "talk", "talk-working": try await talk(in: app)
            case "working", "working-conversation", "working-list", "working-parameters":
                app.agent.send("Round every edge that a hand touches")
                // The bar's own button opens the conversation, and closes it again while the work goes on.
                for _ in 0..<(view == "working-conversation" ? 1 : 2) { AgentBar.panels(of: app).first { $0.title == Panel.conversation.title }?.run() }
                if view == "working-parameters" { app.toggle(.parameters) }
                if view == "working-list" { _ = await app.go(to: .projects) }
                try await Task.sleep(for: .seconds(2))
                let activity = app.document.flatMap { app.activity(in: $0.id) }
                print("activity: \(activity?.words ?? "none"), said in the conversation: \(app.isActivityInSight)") // lint: allow read by CI
                print("working: \(app.agent.isWorking), over the model: \(app.panel?.title.lowercased() ?? "nothing")") // lint: allow read by CI
            case "working-typing":
                app.agent.send("Round every edge that a hand touches")
                try await Task.sleep(for: .seconds(1))
                prepared = Composer(draft: "And make the cup a little taller")
                try await Task.sleep(for: .seconds(2))
                print("working: \(app.agent.isWorking), written: \(app.agent.draft.words)") // lint: allow read by CI
            case "working-waiting":
                app.agent.send("Round every edge that a hand touches")
                app.panel = .conversation
                try await Task.sleep(for: .seconds(2))
                app.agent.send("And make the cup a little taller")
                try await Task.sleep(for: .seconds(1))
                print("waiting: \(app.agent.waiting.map(\.words).joined(separator: " / "))") // lint: allow read by CI
            case "styles", "styles-more":
                present(UIHostingController(rootView: Specimen(surfaces: view == "styles" ? [.bar, .rows] : [.talk, .page])))
                Specimen.measure()
            case "follow": try await followUp(in: app)
            case "steps-refused": try await refuse(in: app)
            case "claims": try await claims(in: app)
            case "claims-shape": try await claimsOfShape(in: app)
            case "claims-motion": try await claimsOfMotion(in: app)
            case "quick": try await change(in: app)
            case "away": try await goAway(in: app)
            case "paused": try await pause(in: app)
            case "title-menu": try await DemoHold.closeTitleMenu()
            case "title-long", "title-long-conversation":
                if let document = app.document { app.rename(document, to: longName) }
                if view == "title-long-conversation" { app.panel = .conversation }
                try await DemoBar.reportAtRest(withRight: view == "title-long")
            case "command": try await command(in: app)
            case "settings", "settings-usage", "settings-assistant", "settings-models", "settings-account", "settings-privacy", "settings-about", "settings-notifications", "settings-flags", "settings-signatures", "settings-github", "settings-github-new", "settings-github-models":
                await app.close()
                if view == "settings-signatures" { try await sign(in: app) }
                app.settingsPage = SettingsPage(rawValue: String(view.dropFirst("settings-".count).prefix { $0 != "-" }))
                app.showsSettings = true
                if view == "settings-github-models" {
                    try await Task.sleep(for: .seconds(1))
                    await app.gitHubProjects.open(repository, in: app)
                    print("models: \(app.gitHubProjects.problem ?? "\(app.gitHubProjects.choice?.models.contains { $0.folder == vase } == true ? "found" : "missed") the vase")") // lint: allow read by CI
                    try await Task.sleep(for: .seconds(1))
                }
            case "project-general", "project-setup", "project-setup-threads", "project-setup-workers", "project-usage":
                guard let id = app.document?.id else { break }
                if view != "project-setup", view.hasPrefix("project-setup") {
                    // The coordinator's model, and for threads another one that new ones start with.
                    let isThreads = view.hasSuffix("threads")
                    await app.note(id) { $0.team = isThreads ? .threaded : .flat }
                    // As the two rows of the settings choose.
                    func pick(_ model: String, _ scope: SwitchScope) { ModelScope(app: app, project: id, scope: scope, isInSettings: true).choose(model) }
                    pick("claude-opus-5-6", .project)
                    if isThreads { pick("claude-sonnet-5-6", .started) }
                    let own = app.project(id)
                    print("setup: coordinator \(own?.model ?? "none"), new ones \(own?.threadsModel ?? "the same")") // lint: allow read by CI
                }
                await app.note(id) { $0.instructions = "It stands on a shelf 90 mm deep, so keep it shallow. Round every edge that a hand touches." }
                let note = ContextItem(name: "Shelf sizes.txt", isPicture: false)
                try await app.add(note, Data("The shelf is 90 mm deep and 240 mm wide.".utf8), to: id)
                if let picture = await closeUp(in: app, from: .front) {
                    let new = try await ContextItem.picture(picture, name: "The old one")
                    try await app.add(new.item, new.data, to: id)
                }
                // What the assistant would be sent, for CI to read.
                let blocks = await app.store.blocks(of: app.project(id) ?? Project(name: name, with: nil))
                print("context: \(blocks.count) blocks, \(blocks.compactMap { $0["text"]?.string }.joined(separator: " ").replacing("\n", with: " "))") // lint: allow read by CI
                print("instructions: \(app.standingInstructions(in: app.document).replacing("\n", with: " "))") // lint: allow read by CI
                let model = AppleProvider.id, pack = app.content.pack
                if let profile = pack.profile(for: model) {
                    let ask = DeviceAsk(words: "Make it deeper", pictures: 0, added: blocks, earlier: [], steps: [])
                    let request = PlannedRequest(ask, for: model, profile, pack, of: app.document, on: nil, in: app)
                    for cut in [Cut.whole, .noHistory] {
                        let body = DeviceRequest(request.body(cut))
                        let words = [body.instructions.suffix(400), body.conversation[0].text.prefix(400)].joined(separator: " ")
                        print("device \(cut): \(words.replacing("\n", with: " "))") // lint: allow read by CI
                    }
                }
                if view == "project-usage" { await tellUse(of: id, in: app) }
                app.projectInSettings = app.project(id)
                try await Task.sleep(for: .seconds(1))
            case "project-github":
                guard let id = app.document?.id else { break }
                await app.note(id) {
                    $0.source = GitHubSource(
                        repository: 11, owner: "ada", name: "pencil-pots", connection: "one", login: "ada", canChange: true, folder: "", entry: $0.start, version: String(repeating: "a", count: 40),
                        main: GitHubSource.Stand(name: "main", version: ""), own: GitHubSource.Stand(name: "rev0/pencil-pot", version: "")
                    )
                }
                app.projectInSettings = app.project(id)
                try await Task.sleep(for: .seconds(1))
            case "project-linked":
                guard let document = app.document else { break }
                await app.note(document.id) { $0.cloudAccount = "one" }
                document.keeper.use(DemoVersions.Taker())
                let link = await app.link(to: document.project)
                let named = link.flatMap { readVersionLink(path: $0.path(percentEncoded: false)) }
                print("link: \(named?.host == .tau && named?.repository == TauPlace.id(of: document.project) ? "names the project" : "none")") // lint: allow read by CI
                app.projectInSettings = app.project(document.id)
                try await Task.sleep(for: .seconds(2))
            case "reports", "report", "report-shared", "artifacts", "artifacts-other": try await DemoReports.show(view, in: app)
            case "project-debug":
                app.projectInSettings = app.document?.project
                try await Task.sleep(for: .seconds(1))
            case "project-zip":
                guard let id = app.document?.id else { break }
                try await DemoZip.prepare(in: app)
                try await DemoZip.check(in: app)
                present(UIHostingController(rootView: NavigationStack { DebugZipPage(project: id) }.environment(app)))
                try await Task.sleep(for: .seconds(2))
            case "speed":
                try await measure(in: app)
                present(UIHostingController(rootView: NavigationStack { SettingsPage.speed.content.page("Speed") }.environment(app).tint(Theme.accent)))
            case "credit":
                await app.close()
                present(UIHostingController(rootView: NavigationStack { SettingsPage.credit.content.page("Credit") }.environment(app)))
            case "no-credit", "permission":
                try await play("Make the cup taller", in: app)
            case "no-credit-chat", "no-credit-typing":
                try await play("Make the cup taller", in: app)
                // The app was closed since, and the last thing that was said is that there was too little.
                guard let document = app.agent.document else { break }
                await app.agent.leave()
                await app.agent.meet(document)
                print("credit: opened again, waits to go on: \(app.agent.waitsToGoOn), needs credit: \(app.agent.needsCredit)") // lint: allow read by CI
                app.showReply()
                if view == "no-credit-typing" {
                    try await Task.sleep(for: .seconds(1))
                    prepared = Composer()
                    try await Task.sleep(for: .seconds(2))
                }
            case "no-credit-coming", "no-credit-short", "no-credit-added", "no-credit-enough":
                try await topUp(view, in: app)
            case "refused":
                app.agent.send("Make a silencer for my rifle")
                await app.agent.finished()
                print("refused: \(app.agent.problem ?? "nothing")") // lint: allow read by CI
                let before = app.document?.source
                var work = await seen(in: app, isBrief: true)
                let written = ToolCall(id: "refused", name: AgentTool.writeModel.rawValue, input: ["source": "// swastika\ncube(10);"])
                let result = await app.run(written, work: &work, in: app.agent)
                print("refused: written \(result.failed), model \(app.document?.source == before ? "as before" : "changed")") // lint: allow read by CI
            case "licences":
                await app.close()
                present(UIHostingController(rootView: NavigationStack { LicencesScreen() }.environment(app)))
            case "things", "things-open", "things-turning": try await showThings(view, in: app)
            case "real-things", "real-things-page": try await bringThings(in: app)
            case "catalogue", "catalogue-search", "part-sheet", "parts-refused", "parts-newer", "parts-updated", "parts-update-undone", "parts-needed": try await showParts(view, in: app)
            case "parts-projects", "parts-theirs", "parts-clash": try await showTheirs(view, in: app)
            case "wood", "wood-needed", "wood-shared-out", "wood-part", "wood-makers", "wood-maker": try await showWood(view, in: app)
            case "history", "history-look", "history-ideas", "history-picture": try await showHistory(view, in: app)
            case "compare", "compare-two", "compare-kept": try await showComparison(view, in: app)
            case "selection":
                app.document?.selection = app.document?.scene?.build.instances.first.flatMap { part in
                    part.sourceStart.flatMap { start in part.sourceEnd.map { start..<$0 } }
                }
            default: _ = await app.go(to: Destination(word: view) ?? .model)
            }
            await Ruler.report()
            print("demo ready: \(view) \(app.document?.summary(withSource: false) ?? "")") // lint: allow read by CI
        } catch {
            print("demo failed: \(error)") // lint: allow read by CI
        }
    }

    /// What the assistant is told of the model on the screen before it changes it.
    static func seen(in app: AppModel, isBrief: Bool = false) async -> TurnWork {
        var work = TurnWork(base: 0, isBrief: isBrief)
        let now = await app.agent.reading(for: &work)
        work.saw(now)
        return work
    }

    /// A few steps by hand and by the assistant, one of them taken back, and ideas that were started, used and put away.
    private static func showHistory(_ view: String, in app: AppModel) async throws {
        guard let document = app.document else { return }
        func said(_ text: String, _ values: [String: String]) async {
            document.say(ChatEntry(role: .person, text: text))
            guard let page = await document.page(in: document.view) else { return }
            let now = await page.read()
            guard let change = now.change(overrides: now.project.overrides.merging(values) { $1 }) else { return }
            _ = await page.write(change, at: now.version, by: document.newestRequest.map { SceneAuthor(name: SceneAuthor.assistant, request: $0) })
            await document.settled()
        }
        await said("Make the cup taller", ["cup_height": "110"])
        _ = document.set(["cup_height": "120"])
        await document.settled()
        await document.undo()
        if view == "history-ideas" {
            let main = document.view
            await document.startIdea(named: "Low and wide", from: nil)
            await said("Try it low", ["cup_height": "50"])
            await document.show(main)
            // The rest is the assistant's, with its tool.
            await said("Try it very tall too, then use the low one", [:])
            var work = await seen(in: app)
            work.author = document.newestRequest.map { SceneAuthor(name: SceneAuthor.assistant, request: $0) }
            for input: JSONValue in [
                ["do": "start_idea", "name": "Tall"], ["do": "use_idea", "idea": "main"], ["do": "put_away", "idea": "tall"],
                ["do": "use_idea", "idea": "low and wide"], ["do": "go_back", "step": 99],
            ] {
                let result = await app.run(ToolCall(id: "demo", name: AgentTool.history.rawValue, input: input), work: &work, in: app.agent)
                let first = result.text.split(separator: "\n").first ?? ""
                print("history tool: \(result.failed ? "failed, " : "")\(first)") // lint: allow read by CI
            }
            await document.startIdea(named: "Between the two", from: nil)
            await said("Something between the two", ["cup_height": "80"])
        }
        if view == "history-picture" {
            // What it looked at once, after the model has changed.
            var work = await seen(in: app)
            let input: JSONValue = ["from": "inside_from_right", "expecting": "A cup with a floor."]
            let result = await app.run(ToolCall(id: "demo", name: AgentTool.lookAtModel.rawValue, input: input), work: &work, in: app.agent)
            guard result.sight != nil else { return print("demo failed: \(result.text)") } // lint: allow read by CI
            // On from there: round to the back right, closer, and cut across the other axis.
            let next: JSONValue = ["like": 1, "turn": [45, 30], "closer": .number(1.25), "cut": ["across": "y"], "expecting": "The same wall from above."]
            let moved = await app.run(ToolCall(id: "demo", name: AgentTool.lookAtModel.rawValue, input: next), work: &work, in: app.agent)
            guard let sight = moved.sight else { return print("demo failed: \(moved.text)") } // lint: allow read by CI
            let kept = await app.store.capture(2, of: document.id)?.sight == sight
            print("history: a picture from a picture: \(moved.text.prefix { !$0.isNewline }), kept: \(kept)") // lint: allow read by CI
            let along = await app.run(ToolCall(id: "demo", name: AgentTool.lookAtModel.rawValue, input: ["from": "front", "cut": ["across": "x"], "expecting": ""]), work: &work, in: app.agent)
            print("history: along the cut: \(along.failed)") // lint: allow read by CI
            _ = document.set(["cup_height": "60"])
            await document.settled()
            app.look(like: sight)
            // The camera follows the version, which takes a busy Mac longer than a second.
            for _ in 0..<120 where document.sight != sight { try await Task.sleep(for: .milliseconds(250)) }
            await document.settled()
            print("history: a look like the picture: \(document.isLook), \(document.sight == sight), \(document.parameters.first { $0.name == "cup_height" }.map(document.literal) ?? "none")") // lint: allow read by CI
            return
        }
        _ = await app.go(to: .history)
        // The panel has slid in by then, and leaving another one ends a look.
        try await Task.sleep(for: .seconds(1))
        let past = await document.past()
        if view == "history-look", let first = past.steps.dropLast().last { await document.look(at: first.version) }
        await document.settled()
        let steps = past.steps.map { "\($0.agents.first ?? "you")\($0.counts ? "" : " taken back")" }.joined(separator: ", ")
        print("history: \(past.views.count) views, in \(document.idea ?? "main"), look: \(document.isLook), steps: \(steps)") // lint: allow read by CI
    }

    /// The model beside the ideas that were started from it, and one of them kept.
    private static func showComparison(_ view: String, in app: AppModel) async throws {
        guard let document = app.document else { return }
        let main = document.view
        for (name, height) in [("Low and wide", "50"), ("Tall", "140"), ("As it is", nil)].prefix(view == "compare-two" ? 1 : 3) {
            await document.startIdea(named: name, from: nil)
            if let height { _ = document.set(["cup_height": height]) }
            await document.settled()
            await document.show(main)
        }
        await document.settled()
        if view == "compare-kept" {
            // The main one is changed at the same place meanwhile, so the person is asked first.
            _ = document.set(["cup_height": "95"])
            await document.settled()
            let before = await document.past().views
            guard let tall = before.first(where: { $0.name == "Tall" }) else { return print("demo failed: no idea") } // lint: allow read by CI
            let seen = Set(before.filter { $0.name != "As it is" }.map(\.view))
            var asked: [SceneThing] = []
            if case .clash(let things) = await document.keep(tall, of: before, seen: seen) { asked = things }
            let ends = { (views: [SceneViewed]) in views.map { "\($0.name ?? "Main") \($0.end == nil ? "open" : $0.end == .givenUp ? "put away" : "used")" }.joined(separator: ", ") }
            print("compare: asked about \(document.words(for: asked)), so far: \(ends(await document.past().views))") // lint: allow read by CI
            let result = await document.keep(tall, of: before, seen: seen, asked: asked)
            await document.settled()
            func height() -> String { document.parameters.first { $0.name == "cup_height" }.map(document.literal) ?? "none" }
            let isKept = if case .kept = result { true } else { false }
            print("compare: kept: \(isKept), in main: \(document.isMain), height \(height()), then: \(ends(await document.past().views))") // lint: allow read by CI
            await document.undo()
            print("compare: after one undo: height \(height())") // lint: allow read by CI
            await document.redo()
            await document.settled()
            _ = await app.go(to: .history)
            try await Task.sleep(for: .seconds(1))
            return
        }
        print("compare: opened: \(await app.go(to: .compare))") // lint: allow read by CI
        // Each is built and drawn.
        try await Task.sleep(for: .seconds(3))
    }

    /// What only a tap on the page of projects brings.
    static func arrange(search: (String) -> Void, pick: (Int) -> Void) async {
        guard let view, view.hasPrefix("projects-") else { return }
        do { try await Task.sleep(for: .seconds(1)) } catch { return }
        switch view {
        case "projects-search": search("ro")
        case "projects-nothing": search("teapot")
        case "projects-pick": pick(2)
        default: break
        }
    }

    /// A few projects of different kinds, two of them pinned.
    private static func fillList(in app: AppModel) async throws {
        app.showsProjects = true
        for id in ["robot-arm", "fluted-vase", "gyroid-ball", "led-board", "gears-and-screws", "keepsake-box"] {
            guard let example = Example.with(id: id) else { continue }
            try await app.open(example)
            await app.document?.settled()
            await app.close()
            let clock = ContinuousClock()
            let start = clock.now
            await app.pictured()
            guard let project = app.projects.first(where: { $0.name == example.name }) else { continue }
            let pictures = await Turntable.read(app.store.turntable(of: project.id))
            print("turntable: \(id) \(pictures.count) pictures, \(pictures.reduce(0) { $0 + $1.count } / 1024) KB in \((clock.now - start) / .milliseconds(1)) ms") // lint: allow read by CI
            if pictures.count != Turntable.count { throw AppError.noGraphics }
            if ["robot-arm", "gyroid-ball"].contains(id) { await app.pin(project, true) }
        }
    }

    /// What a long hold on a project or an example does, and a tap. The simulator has no finger to hold with.
    private static func hold(_ piece: Piece, from place: ProjectPlace, in app: AppModel) async throws {
        // Until its picture is on the screen, and then until it has arrived where it goes.
        for _ in 0..<40 where app.places.spot(of: piece.id, in: place)?.image == nil { try await Task.sleep(for: .milliseconds(100)) }
        if view == "examples" { return }
        if view?.hasSuffix("tapped") == true {
            app.choose(piece, from: place)
            let flew = app.peek != nil
            // Drawing the first model of a new simulator takes a while, and the picture stays until then.
            for _ in 0..<200 where app.peek != nil || app.document == nil { try await Task.sleep(for: .milliseconds(100)) }
            try await Task.sleep(for: .seconds(1))
            if !flew || app.peek != nil || app.document?.project.name != piece.name { print("demo failed: \(piece.name) did not fly to the viewer") } // lint: allow read by CI
            return
        }
        app.pickUp(piece.id, from: place)
        try await Task.sleep(for: .seconds(view == "preview-landed" ? 6 : 2))
        if app.peek == nil { print("demo failed: \(piece.name) was not picked up") } // lint: allow read by CI
    }

    /// One tile is touched, then another, which goes on turning, also after a pointer was on the first. Once something covers
    /// the page nothing may be drawn.
    private static func turnTile(in app: AppModel) async throws {
        let spinner = app.spinner
        guard let surface = spinner.surface, app.projects.count > 1 else { throw AppError.noGraphics }
        try await Task.sleep(for: .seconds(1))
        let clock = ContinuousClock()
        func seen(_ piece: Piece.ID) async throws -> Int {
            let start = clock.now
            while !spinner.shows(piece), clock.now - start < .seconds(20) { try await Task.sleep(for: .milliseconds(2)) }
            return Int((clock.now - start) / .milliseconds(1))
        }
        let (one, other) = (Piece.ID.project(app.projects[0].id), Piece.ID.project(app.projects[1].id))
        spinner.touch(one)
        let first = try await seen(one)
        let before = surface.drawn
        try await Task.sleep(for: .seconds(2))
        let (pictures, seconds) = (surface.drawn.pictures - before.pictures, surface.drawn.seconds - before.seconds)
        print("spin: seen after \(first) ms, \(pictures) pictures in 2 s, main thread \(Int(seconds / Double(max(pictures, 1)) * 1_000_000)) us each") // lint: allow read by CI
        spinner.touch(other)
        let second = try await seen(other)
        print("spin: the next one after \(second) ms, first gone: \(!spinner.shows(one))") // lint: allow read by CI
        spinner.point(at: one, true)
        _ = try await seen(one)
        spinner.point(at: one, false)
        _ = try await seen(other)
        let begin = surface.drawn.pictures
        try await Task.sleep(for: .seconds(3))
        print("spin: goes on: \(spinner.shows(other) && surface.drawn.pictures - begin > 15)") // lint: allow read by CI
        app.showsSettings = true
        try await Task.sleep(for: .seconds(1))
        let rest = surface.drawn.pictures
        try await Task.sleep(for: .seconds(1))
        print("spin: covered, at rest: \(spinner.shown == nil), \(surface.drawn.pictures - rest) pictures drawn") // lint: allow read by CI
        app.showsSettings = false
        try await Task.sleep(for: .seconds(1))
        // For the photograph.
        spinner.touch(one)
        _ = try await seen(one)
    }

    /// Taps in the list: to a project that was not open lately, back to one that was, and to two of them quickly after each
    /// other. The last one is photographed as the screen comes back.
    private static func openFromList(in app: AppModel) async throws {
        await app.pictured()
        let clock = ContinuousClock()
        func row(_ name: String) async throws -> Project {
            _ = await app.go(to: .projects)
            guard let project = app.projects.first(where: { $0.name == name }) else { throw AppError.noExample }
            // Until the list stands still.
            try await Task.sleep(for: .seconds(1.5))
            return project
        }
        func open(_ project: Project) async throws -> String {
            let start = clock.now
            app.choose(.project(project))
            var (isEmpty, isOld) = (false, false)
            var opened: Duration?, shown: Duration?, slid: Duration?, last = Duration.zero, pause = Duration.zero
            // Until the screen has come back, which takes less than half a second.
            while clock.now - start < .seconds(20), shown == nil || slid.map({ last - $0 < .seconds(0.6) }) ?? true {
                let time = clock.now - start
                if app.document == nil { isEmpty = true }
                if opened == nil, app.document?.id == project.id { opened = time }
                if shown == nil, app.document?.id == project.id, app.document?.isInSight == true { shown = time }
                if slid != nil { pause = max(pause, time - last) }
                if slid == nil, !app.isDrawerOpen {
                    slid = time
                    isOld = app.document?.id != project.id && !app.hidesLeft
                }
                last = time
                try await Task.sleep(for: .milliseconds(4))
            }
            let times = [opened, shown, slid, pause].map { $0.map { "\(Int($0 / .milliseconds(1)))" } ?? "never" }
            print("opening: \(project.name): open after \(times[0]) ms, in sight after \(times[1]), the screen comes back after \(times[2]), held up for \(times[3]) at most") // lint: allow read by CI
            return "\(isEmpty ? "empty in between" : "never empty"), \(isOld ? "with the old one" : "without the old one")"
        }
        let arm = try await row("Robot arm")
        print("opening: new: \(try await open(arm))") // lint: allow read by CI
        await app.document?.settled()
        let ball = try await row("Gyroid ball")
        print("opening: next: \(try await open(ball))") // lint: allow read by CI
        await app.document?.settled()
        _ = try await row("Robot arm")
        print("opening: back: \(try await open(arm))") // lint: allow read by CI

        // Another one at once, and another while the first is being opened.
        for (wait, name) in [(1, "at once"), (60, "while it opens")] {
            _ = try await row("Gyroid ball")
            let pot = try await row("Fluted vase")
            app.choose(.project(ball))
            try await Task.sleep(for: .milliseconds(wait))
            app.choose(.project(pot))
            try await Task.sleep(for: .seconds(4))
            print("opening: two taps, \(name): \(app.document?.project.name ?? "nothing") is open, the list too: \(app.isDrawerOpen)") // lint: allow read by CI
            _ = try await row("Robot arm")
            _ = try await open(arm)
        }

        let last = try await row("Gyroid ball")
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        guard let window = scene?.keyWindow else { return }
        app.choose(.project(last))
        let start = clock.now
        var pictures: [(Int, UIImage)] = []
        // Drawing them holds up what they show, so they are no larger than it takes to see it.
        let format = UIGraphicsImageRendererFormat()
        format.scale = 2
        while clock.now - start < .milliseconds(1_500) {
            let time = Int((clock.now - start) / .milliseconds(1))
            pictures.append((time, UIGraphicsImageRenderer(bounds: window.bounds, format: format).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: false) }))
            try await Task.sleep(for: .milliseconds(60))
        }
        for (time, picture) in pictures {
            try picture.jpegData(compressionQuality: 0.8)?.write(to: .documentsDirectory.appending(path: "opening-\(String(format: "%04d", time)).jpg"))
        }
    }

    private final class Moment { var time: ContinuousClock.Instant? }

    /// Taps on “Projects” and “Examples” in the list while a project is open, as it was and with a change just made.
    private static func leaveForPages(in app: AppModel) async throws {
        await app.pictured()
        let clock = ContinuousClock()
        guard let arm = app.projects.first(where: { $0.name == "Robot arm" }) else { throw AppError.noExample }
        for (page, isChanged) in [("projects", false), ("projects", true), ("examples", true), ("projects", false), ("projects", true)] {
            try await app.open(arm)
            await app.document?.settled()
            // Until it has been left alone and drawn.
            try await Task.sleep(for: .seconds(4))
            if isChanged {
                _ = app.document?.set(["Elbow.position": app.document?.project.overrides["Elbow.position"] == "-60" ? "-70" : "-60"])
                await app.document?.settled()
            }
            _ = await app.go(to: .projects)
            try await Task.sleep(for: .seconds(1.5))
            let frames = FrameMeter()
            let start = clock.now
            // The moment the project lets go of the screen. What comes after that is the system's drawing.
            let released = Moment()
            withObservationTracking { _ = app.document } onChange: { MainActor.assumeIsolated { released.time = ContinuousClock.now } }
            let leaving = Task { if page == "projects" { await app.showProjects() } else { await app.showExamples() } }
            var there: Duration?, back: Duration?
            while clock.now - start < .seconds(10), there == nil || back == nil {
                // Its tiles have been laid out.
                if there == nil, page == "projects" ? app.isAtProjects : app.isAtExamples, app.places.hasAny(in: .page) { there = clock.now - start }
                if back == nil, !app.isDrawerOpen { back = clock.now - start }
                try await Task.sleep(for: .milliseconds(2))
            }
            await leaving.value
            let done = clock.now - start
            // Until the list has slid away.
            try await Task.sleep(for: .seconds(0.8))
            let times = [released.time.map { $0 - start }, there, back, done].map { $0.map { "\(Int($0 / .milliseconds(1)))" } ?? "never" }
            print("leaving: to \(page), \(isChanged ? "changed" : "as it was"): let go after \(times[0]) ms, there after \(times[1]) ms, the list goes after \(times[2]), done after \(times[3]); \(frames.stop())") // lint: allow read by CI
        }
        // Again and not timed, for the calls that CI writes down meanwhile. That starts a few seconds late.
        print("leaving: once more") // lint: allow read by CI
        for _ in 0..<6 {
            try await app.open(arm)
            await app.document?.settled()
            _ = await app.go(to: .projects)
            try await Task.sleep(for: .seconds(1))
            await app.showProjects()
            try await Task.sleep(for: .seconds(1))
        }
    }

    /// The pictures in sight come in one go, and not one after another.
    private static func watchStills(in app: AppModel) async {
        func count(_ isThere: (Piece.ID) -> Bool) -> Int { Example.all.count { isThere(.example($0.id)) } }
        for _ in 0..<2_000 where count({ app.stills[$0] != nil }) == 0 { try? await Task.sleep(for: .milliseconds(1)) }
        let first = count { app.stills[$0]?.image != nil }
        print("stills: \(first) at first, \(count { app.places.spot(of: $0, in: .page) != nil }) in sight") // lint: allow read by CI
    }

    /// Percent of one core that the app uses during the next second.
    private static func nextSecond() async -> Int {
        func processorTime() -> Double {
            var usage = rusage()
            getrusage(RUSAGE_SELF, &usage)
            return Double(usage.ru_utime.tv_sec + usage.ru_stime.tv_sec) + Double(usage.ru_utime.tv_usec + usage.ru_stime.tv_usec) / 1_000_000
        }
        let before = processorTime()
        try? await Task.sleep(for: .seconds(1))
        return Int((processorTime() - before) * 100)
    }

    /// What it costs to have every row turning.
    private static func measureTurning() async {
        try? await Task.sleep(for: .seconds(2))
        let memory = Stress.megabytes()
        var seconds: [Int] = []
        for _ in 0..<9 { seconds.append(await nextSecond()) }
        print("turning: \(seconds.sorted()[4]) % of one core, by the second \(list(seconds)), \(memory) MB, then \(Stress.megabytes()) MB") // lint: allow read by CI
    }

    /// A page of pictures that stand still costs nothing once what came before it is done. What goes on by itself, as
    /// pictures that turn do, never lets three seconds in a row be this quiet.
    private static func waitForRest() async {
        var seconds: [Int] = []
        while seconds.count < 40 {
            seconds.append(await nextSecond())
            if seconds.count >= 3, seconds.suffix(3).allSatisfy({ $0 <= 10 }) {
                return print("page: at rest, by the second \(list(seconds)) % of one core") // lint: allow read by CI
            }
            // `screens.sh` then writes down what the app is doing.
            if seconds.count == 5 { print("page: busy") } // lint: allow read by CI
        }
        print("page: never at rest, by the second \(list(seconds)) % of one core") // lint: allow read by CI
    }

    private static func list(_ numbers: [Int]) -> String { numbers.map(String.init).joined(separator: " ") }

    /// The first room of a run starts RealityKit, which takes a stalled machine a while.
    static func enterRoom(in app: AppModel) async throws -> Bool {
        _ = await app.go(to: .room)
        for _ in 0..<120 where app.roomPicture == nil { try await Task.sleep(for: .milliseconds(500)) }
        guard app.roomPicture != nil else {
            print("demo failed: the room never opened") // lint: allow read by CI
            return false
        }
        // Long enough for the viewer to fade and the model to come down.
        try await Task.sleep(for: .seconds(4))
        return true
    }

    /// A point where nothing hides the camera's picture has to have its very colour.
    private static func lookAtCamera(in app: AppModel) async throws {
        guard let picture = await app.roomPicture?()?.cgImage, let bytes = picture.dataProvider?.data as Data? else {
            return print("room-camera: no picture") // lint: allow read by CI
        }
        // The middle of the fourth field of the top row (`StillCamera`), which is as tall as the screen.
        let (width, height) = (Double(picture.width), Double(picture.height))
        func colour(across: Double, down: Double) -> String {
            let place = Int(down) * picture.bytesPerRow + Int(across) * 4
            return "\(bytes[place + 2]) \(bytes[place + 1]) \(bytes[place])"
        }
        print("room-camera: camera colour \(colour(across: width / 2 - height / 12, down: height / 12))") // lint: allow read by CI
        // The plate between the arm's two bars, which is orange.
        print("room-camera: arm colour \(colour(across: width * 0.493, down: height * 0.34))") // lint: allow read by CI
        print(Report(log: app.measurements.log).text) // lint: allow read by CI
    }

    /// Parts that are drawn together have to look exactly as they do one by one.
    private static func compareDraws(_ view: String, in app: AppModel) async throws {
        guard let room = Room.newest else { return print("demo failed: there is no room") } // lint: allow read by CI
        func look(_ name: String) async throws -> [UInt8] {
            try await Task.sleep(for: .seconds(2))
            print("\(view): \(name): \(room.draws.parts) parts in \(room.draws.draws) draws") // lint: allow read by CI
            guard let data = await app.roomPicture?()?.cgImage?.dataProvider?.data as Data? else { return [] }
            return [UInt8](data)
        }
        func compare(_ name: String, _ one: [UInt8], _ other: [UInt8]) {
            guard !one.isEmpty, one.count == other.count else { return print("\(view): \(name): no pictures") } // lint: allow read by CI
            var (sum, far) = (0, 0)
            for index in one.indices {
                let off = abs(Int(one[index]) - Int(other[index]))
                sum += off
                if off > 24 { far += 1 }
            }
            let mean = Double(sum) / Double(one.count), share = 100 * Double(far) / Double(one.count)
            print("\(view): \(name): \(mean.formatted(.number.precision(.fractionLength(3)))) off, \(share.formatted(.number.precision(.fractionLength(3)))) % far off") // lint: allow read by CI
        }
        // An engine at life size is more than the screen can hold.
        if view == "room-many" {
            // The first pinch that is felt only begins it.
            room.zoom(by: 1.5)
            room.zoom(by: 0.45)
            room.endZoom()
        }
        let together = try await look("together")
        room.keepsApart = true
        let apart = try await look("apart")
        let still = try await look("apart again")
        room.keepsApart = false
        let again = try await look("together again")
        compare("the same twice", apart, still)
        compare("together and apart", together, apart)
        compare("apart and together", still, again)
        // One that is touched leaves its group at once, and the groups are made anew.
        app.document?.select(app.document?.scene?.build.instances.last)
        _ = try await look("one selected")
        app.document?.select(nil)
        _ = try await look("none selected")
    }

    /// Share the open model as USDZ, and show the file as RealityKit draws it. That is the renderer behind Apple's own
    /// viewers; Quick Look itself shows only a file's name in the simulator.
    private static func showShared(in app: AppModel) async throws {
        guard let document = app.document else { return }
        let data = try await document.export(.usdz)
        try data.write(to: .documentsDirectory.appending(path: "shared.usdz"))
        let file = try await ExportedFile.write(data: data, name: document.project.name, format: .usdz)
        let model = try await Entity(contentsOf: file.url)
        let bounds = model.visualBounds(relativeTo: nil)
        print("shared: \(data.count) bytes, \(bounds.extents.x) × \(bounds.extents.y) × \(bounds.extents.z) m") // lint: allow read by CI
        var (bodies, mass, colliders) = (0, Float(0), 0)
        func count(_ entity: Entity) {
            if let body = entity.components[PhysicsBodyComponent.self] {
                bodies += 1
                mass += body.massProperties.mass
            }
            if let shape = entity.components[CollisionComponent.self] { colliders += shape.shapes.count }
            entity.children.forEach(count)
        }
        count(model)
        print("shared: \(bodies) bodies of \(mass) kg, \(colliders) colliders") // lint: allow read by CI
        let camera = PerspectiveCamera()
        camera.look(at: bounds.center, from: bounds.center + [-0.59, 0.45, 0.81] * bounds.boundingRadius * 4, relativeTo: nil)
        let light = DirectionalLight()
        light.look(at: .zero, from: [-0.3, 1, 1], relativeTo: nil)
        let screen = UIHostingController(rootView: RealityView { content in // NATIVE
            content.camera = .virtual
            content.add(model)
            content.add(camera)
            content.add(light)
        }.background(.white))
        present(screen)
    }

    static func present(_ screen: UIViewController) {
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        scene?.keyWindow?.rootViewController?.present(screen, animated: false)
    }

    /// What taps on rows of the parts list do, and the button that leads back. The view is left as its name says.
    private static func showAlone(in app: AppModel) async throws {
        guard let document = app.document, let whole = document.scene?.build.instances.count,
              let part = document.scene?.build.parts.first(where: { $0.names.count > 1 }), let one = part.names.first
        else { return print("demo failed: no part that repeats") } // lint: allow read by CI
        func report(_ what: String) {
            let count = document.shown?.build.instances.count ?? 0
            print("alone: \(what): \(count == whole ? "everything" : "\(count)"), \(document.isolatedTitle ?? "nothing") alone") // lint: allow read by CI
        }
        let all = Set(part.names)
        // Seen before it goes, as by a person.
        try await Task.sleep(for: .seconds(1))
        document.toggleAlone(all)
        report("a row")
        document.toggleAlone([one])
        report("one copy")
        document.toggleAlone([one])
        report("the same again")
        document.toggleAlone(all)
        document.showWhole()
        report("the button")
        document.toggleAlone(view == "alone-copy" ? [one] : all)
        if view == "alone" { app.panel = nil }
        if view == "alone-parameters" { app.panel = .parameters }
        try await Task.sleep(for: .seconds(2))
        if view == "alone-moving" { try await followWayBack(in: app) }
    }

    /// The button that leads back, on its way from the panel to the bar and back again: where it is, and pictures of it.
    private static func followWayBack(in app: AppModel) async throws {
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        guard let window = scene?.keyWindow else { return }
        /// Whether it was seen between its two ends. A slow Mac can miss all of the way there.
        func follow(_ what: String) async throws -> Bool {
            var places: [String] = []
            for number in 0..<12 {
                try await Task.sleep(for: .milliseconds(30))
                guard let place = app.wayBack.place else { continue }
                places.append("\(Int(place.frame.midX)),\(Int(place.frame.midY)) \(Int(place.frame.width)) wide \(Int(place.share * 100)) %")
                // A picture holds the app up, so the first one waits until the button has been seen at three places.
                guard number > 1, number.isMultiple(of: 2) else { continue }
                let picture = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: false) }
                try picture.jpegData(compressionQuality: 0.8)?.write(to: .documentsDirectory.appending(path: "way-back-\(what)-\(number).jpg"))
            }
            try await Task.sleep(for: .seconds(1.5))
            let turned = Set(places).count > 2
            print("way back: \(what): \(turned ? "moved" : "did not move"), \(app.wayBack.isFlying ? "still going" : "landed")") // lint: allow read by CI
            print("way back: \(what): \(places.joined(separator: "; "))") // lint: allow read by CI
            return turned
        }
        /// What was missed is done again. What jumps is missed every time.
        func watch(_ what: String, from panel: Panel?, move: () -> Void) async throws {
            for _ in 0..<3 {
                app.panel = panel
                try await Task.sleep(for: .seconds(1.5))
                move()
                if try await follow(what) { return }
            }
        }
        try await watch("closed", from: .parts) { app.panel = nil }
        try await watch("opened", from: nil) { app.panel = .parts }
        // As by a finger that pulls the sheet down: the system closes it, and the app hears of it afterwards.
        try await watch("pulled", from: .parts) { window.rootViewController?.presentedViewController?.dismiss(animated: true) }
        app.panel = .parts
        try await Task.sleep(for: .seconds(1))
    }

    /// A finger goes over the forearm without resting there. That turns the view, and says how to move the part instead.
    private static func passOver(in app: AppModel) async throws {
        try await Task.sleep(for: .seconds(1))
        TrialDesk.forgetHands()
        guard let document = app.document, let canvas = DemoTrial.canvas(), let start = canvas.hand.places().first else {
            return print("hand: found nothing that moves") // lint: allow read by CI
        }
        let before = canvas.camera
        canvas.landed(at: start)
        for step in 1...12 {
            canvas.hand.moved(to: CGPoint(x: start.x + CGFloat(step) * 4, y: start.y), at: CACurrentMediaTime())
            try await Task.sleep(for: .milliseconds(8))
        }
        canvas.hand.lifted(at: CACurrentMediaTime())
        canvas.hand.left()
        try await Task.sleep(for: .seconds(1))
        print("hand: a finger that passes turns the view: \(canvas.camera != before), changes nothing: \(document.project.overrides.isEmpty), and is told to hold: \(document.trial.teaches)") // lint: allow read by CI
    }

    /// Pull a part that muscles go to, and keep hold of it: they are drawn with it, and no build comes in between.
    private static func pullCords(in app: AppModel) async throws {
        try await Task.sleep(for: .seconds(1))
        guard let document = app.document, let canvas = DemoTrial.canvas() else { return print("cords: no view") } // lint: allow read by CI
        let places = canvas.hand.places()
        guard !places.isEmpty else { return print("cords: found nothing that moves") } // lint: allow read by CI
        let (start, built) = (places[places.count / 2], document.scene?.id)
        canvas.landed(at: start)
        for _ in 0..<40 where canvas.hand.control == nil { try await Task.sleep(for: .milliseconds(25)) }
        for step in 1...12 {
            canvas.hand.moved(to: CGPoint(x: start.x - CGFloat(step) * 3, y: start.y - CGFloat(step) * 5), at: CACurrentMediaTime())
            try await Task.sleep(for: .milliseconds(16))
        }
        try await Task.sleep(for: .milliseconds(200))
        print("cords: \(canvas.bent) are drawn with the part, \(canvas.hand.lag.map { "\(Int($0.rounded())) points" } ?? "nothing held") behind the finger, and waited for a build: \(document.scene?.id != built)") // lint: allow read by CI
    }

    /// Take hold of the forearm and pull it, as a finger would, then undo and redo. The hand stays on it for the photograph.
    private static func workByHand(in app: AppModel) async throws {
        // The view appears first and finds its size.
        try await Task.sleep(for: .seconds(1))
        func canvas(in view: UIView) -> ModelCanvas? {
            view as? ModelCanvas ?? view.subviews.lazy.compactMap { canvas(in: $0) }.first
        }
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        guard let document = app.document, let window = scene?.keyWindow, let canvas = canvas(in: window) else {
            return print("hand: no view") // lint: allow read by CI
        }
        let forearm = canvas.hand.places().filter { canvas.hand.control(at: $0) == "Elbow.position" }
        func position() -> String { document.project.overrides["Elbow.position"] ?? "as written" }
        func pull(from start: CGPoint) async throws {
            canvas.landed(at: start)
            // It rests there until it has the part.
            for _ in 0..<40 where canvas.hand.control == nil { try await Task.sleep(for: .milliseconds(25)) }
            for step in 1...12 {
                canvas.hand.moved(to: CGPoint(x: start.x - CGFloat(step) * 4, y: start.y - CGFloat(step) * 7), at: CACurrentMediaTime())
                try await Task.sleep(for: .milliseconds(16))
            }
        }
        // Towards the far end, which moves the most, and in the middle of what is seen there.
        let far = forearm.sorted { $0.x < $1.x }.suffix(forearm.count / 3).sorted { $0.y < $1.y }
        guard let start = far.isEmpty ? nil : far[far.count / 2] else { return print("hand: found no forearm") } // lint: allow read by CI
        let built = document.scene?.id
        try await pull(from: start)
        // A few pictures later, with no build in between, the part is where the finger has it.
        try await Task.sleep(for: .milliseconds(200))
        print("hand: the picture is behind the finger by \(canvas.hand.lag.map { "\(Int($0.rounded())) points" } ?? "nothing held"), and waited for a build: \(document.scene?.id != built)") // lint: allow read by CI
        canvas.hand.lifted(at: CACurrentMediaTime())
        canvas.hand.left()
        let pulled = position()
        await document.undo()
        let undone = position()
        await document.redo()
        print("hand: pulled to \(pulled), one undo is \(undone), redo is \(position())") // lint: allow read by CI
        await document.settled()
        // By the forearm again. The gripper's fingers have a way too short to be drawn from here.
        let raised = canvas.hand.places().filter { canvas.hand.control(at: $0) == "Elbow.position" }
        guard !raised.isEmpty else { return print("hand: found no forearm") } // lint: allow read by CI
        try await pull(from: raised[raised.count / 2])
        await document.settled()
        print("hand: how far it goes is drawn, with its stops: \(canvas.hand.marks().map { $0.strokes.count >= 4 && $0.ring != nil } == true)") // lint: allow read by CI
    }

    /// Tap the forearm: its name stands beside the place. Another tap lets go of it, and two quick ones leave what was. With
    /// the parts list open the name is not needed.
    private static func tapParts(in app: AppModel, opensList: Bool) async throws {
        try await Task.sleep(for: .seconds(1))
        guard let document = app.document, let canvas = DemoTrial.canvas() else { return }
        let desk = document.trial
        func tap(_ point: CGPoint, count: Int = 1) async throws {
            canvas.landed(at: point, count: count)
            canvas.hand.lifted(at: CACurrentMediaTime())
            canvas.hand.left()
            try await Task.sleep(for: .milliseconds(500))
        }
        func isNamed() -> Bool { PartNameTag.isShown(desk, listsParts: app.panel == .parts) }
        let forearm = canvas.hand.places(of: "Forearm")
        guard !forearm.isEmpty else { return print("tap: found no forearm") } // lint: allow read by CI
        let place = forearm[forearm.count / 2]
        try await tap(place)
        let title = document.selectedTitle
        print("tap: selected \(title ?? "nothing"), named \(isNamed() ? desk.name?.words ?? "nothing" : "nothing")") // lint: allow read by CI
        let off = desk.name.map { hypot($0.place.x - place.x, $0.place.y - place.y) } ?? .infinity
        print("tap: the name is at the place: \(off < 2)") // lint: allow read by CI
        try await tap(place)
        print("tap: another tap lets go: \(document.parts.isEmpty && document.selection == nil), and the name is gone: \(!isNamed())") // lint: allow read by CI
        try await tap(place)
        try await tap(place)
        try await tap(place, count: 2)
        try await DemoTrial.until { !canvas.isGliding }
        print("tap: two quick taps leave what was: \(document.selectedTitle == title && isNamed())") // lint: allow read by CI
        guard opensList else { return }
        _ = await app.go(to: .parts)
        try await Task.sleep(for: .seconds(1))
        print("tap: with the list open it is selected: \(document.selectedTitle == title), and named: \(isNamed())") // lint: allow read by CI
    }

    /// The same in the room.
    private static func tapInRoom(in app: AppModel) async throws {
        guard let example = Example.with(id: "robot-arm") else { return }
        try await app.open(example)
        await app.document?.settled()
        guard try await enterRoom(in: app), let document = app.document, let room = RoomVisit.newest?.room else { return }
        // On a slow simulator the model can still be on its way down.
        var forearm: [CGPoint] = []
        for _ in 0..<40 where forearm.isEmpty {
            forearm = room.hand.places(of: "Forearm")
            if forearm.isEmpty { try await Task.sleep(for: .milliseconds(500)) }
        }
        guard !forearm.isEmpty else { return print("demo failed: found no forearm in the room") } // lint: allow read by CI
        func tap() async throws {
            room.hand.landed(at: forearm[forearm.count / 2])
            room.hand.lifted(at: CACurrentMediaTime())
            room.hand.left()
            try await Task.sleep(for: .seconds(1))
        }
        func named() -> String { PartNameTag.isShown(document.trial, listsParts: false) ? document.trial.name?.words ?? "nothing" : "nothing" }
        var all: [String] = []
        for _ in 0..<3 {
            try await tap()
            all.append("selected \(document.selectedTitle ?? "nothing"), named \(named())")
        }
        print("room-tapped: \(all.joined(separator: "; "))") // lint: allow read by CI
        print("demo ready: room-tapped") // lint: allow read by CI
    }

    /// The same in the room, by the same rule. The hand stays on it for the photograph, and the arm stands where it stood.
    private static func workInRoom(in app: AppModel) async throws {
        guard let example = Example.with(id: "robot-arm") else { return }
        try await app.open(example)
        await app.document?.settled()
        guard try await enterRoom(in: app), let document = app.document, let room = RoomVisit.newest?.room else { return }
        let hand = room.hand, foot = room.foot
        // On a slow simulator the model can still be on its way down, and until it stands no part can be taken.
        var forearm: [CGPoint] = []
        for _ in 0..<40 where forearm.isEmpty {
            forearm = hand.places().filter { hand.control(at: $0) == "Elbow.position" }
            if forearm.isEmpty { try await Task.sleep(for: .milliseconds(500)) }
        }
        guard !forearm.isEmpty else { return print("demo failed: found no forearm in the room") } // lint: allow read by CI
        let start = forearm[forearm.count / 2]
        hand.landed(at: start)
        for _ in 0..<40 where hand.control == nil { try await Task.sleep(for: .milliseconds(25)) }
        for step in 1...12 {
            hand.moved(to: CGPoint(x: start.x - CGFloat(step) * 3, y: start.y - CGFloat(step) * 5), at: CACurrentMediaTime())
            try await Task.sleep(for: .milliseconds(16))
        }
        await document.settled()
        try await Task.sleep(for: .seconds(1))
        print("room-worked: the elbow moved: \(document.project.overrides["Elbow.position"] != nil), it is held: \(hand.touch.stage == .held), and the arm stands where it stood: \(room.foot == foot)") // lint: allow read by CI
        print("demo ready: room-worked") // lint: allow read by CI
    }

    /// What the assistant does when it is asked in the room to put a candlestick next to the dollhouse.
    private static func placeBeside(in app: AppModel) async throws {
        try await app.create(named: "Dollhouse")
        app.document?.write(house)
        await app.document?.settled()
        guard try await enterRoom(in: app) else { return }
        try await Task.sleep(for: .seconds(2))
        var work = await seen(in: app)
        func call(_ what: String, _ input: JSONValue) async {
            let result = await app.run(ToolCall(id: "demo", name: AgentTool.placeBeside.rawValue, input: input), work: &work, in: app.agent)
            let lines = result.text.split(separator: "\n")
            print("beside: \(what): \(result.failed ? "failed, " : "")\(lines.first ?? "")") // lint: allow read by CI
        }
        await call("a mistake", ["name": "Candlestick", "file": "candlestick.scad", "text": "cylinder(r=26", "side": "right", "gap": 40, "expecting": ""])
        await call("next to it", ["name": "Candlestick", "file": "candlestick.scad", "text": .string(candlestick), "side": "right", "gap": 40, "expecting": ""])
        await app.document?.undo()
        print("beside: after one undo: \(app.document?.items.count ?? 0) and \(app.document?.files.count ?? 0) files") // lint: allow read by CI
        await app.document?.redo()
        await call("another", ["name": "Second candlestick", "file": "candlestick.scad", "side": "left", "gap": 20, "expecting": ""])
        await call("moved", ["name": "Second candlestick", "beside": "Candlestick", "side": "front", "gap": 10, "expecting": ""])
        await app.document?.settled()
        print("beside: at the end: \(app.document?.items.count ?? 0) and \(app.document?.files.count ?? 0) files") // lint: allow read by CI
        try await Task.sleep(for: .seconds(1))
        print("demo ready: room-beside in the room: \(app.isInRoom)") // lint: allow read by CI
    }

    private static let candlestick = "color(\"#c9a24b\") { cylinder(r=26, h=6); cylinder(r=5, h=110); translate([0, 0, 104]) cylinder(r=14, h=8); }"

    /// A project with several things turns on the page as all of them, with nobody having it open.
    private static func turnThings(of project: UUID, in app: AppModel) async throws {
        await app.close()
        await app.pictured()
        _ = await app.go(to: .projects)
        try await Task.sleep(for: .seconds(1))
        let piece = Piece.ID.project(project)
        app.spinner.touch(piece)
        for _ in 0..<200 where !app.spinner.shows(piece) { try await Task.sleep(for: .milliseconds(100)) }
        let isWhole = app.projects.first { $0.id == project }?.isMoreThanFiles == true
        print("things: turns: \(app.spinner.shows(piece)), more than files: \(isWhole)") // lint: allow read by CI
        // Far enough round that the photograph differs from the still picture.
        try await Task.sleep(for: .seconds(2))
    }

    /// The thing whose sizes are shown when the panel opens.
    static var openedThing: String?

    /// A vase that stands there twice, once wider than its file says, and a box whose file has a mistake by now.
    private static func showSizes(of document: ModelDocument) async throws {
        func add(_ name: String, _ text: String, beside other: SceneItem) async {
            let path = "\(name.lowercased()).scad"
            let thing = ScenePlacing.Thing.new(name: name, path: path, files: [ProjectFile(path: path, bytes: Data(text.utf8))], traits: [])
            _ = await document.place(ScenePlacing(thing: thing, beside: other.item, side: .right, gap: 20))
        }
        for item in document.items.dropFirst() { await document.change(item, [.there(is: false)]) }
        guard let house = document.items.first else { return }
        await add("Vase", "radius = 20; // [10:60]\nheight = 90; // [40:200]\ncolor(\"#2f6fb5\") cylinder(r1=radius, r2=radius * 1.4, h=height);", beside: house)
        guard let vase = document.items.last else { return }
        await add("Box", "color(\"#c8372d\") cube([50, 50, 40]);", beside: vase)
        let problem = await document.add(another: vase)
        guard let second = document.items.last, let radius = await document.controls(of: second).first(where: { $0.name == "radius" }) else { return }
        document.set(radius, to: "40", of: second)
        var files = document.files
        files["box.scad"] = "color(\"#c8372d\") cube([50, 50, 40);"
        _ = document.write(files, start: document.project.start)
        await document.settled()
        openedThing = second.item
        let values = document.items.map { "\(document.title(of: $0)) \($0.values.map(\.literal).joined(separator: " "))" }.joined(separator: ", ")
        let older = document.items.filter { document.older.contains($0.item) }.map(document.title).joined(separator: ", ")
        print("things: values: \(values), older: \(older), problem: \(problem ?? "none")") // lint: allow read by CI
    }

    private static let phoneStand = "Phone stand"

    /// A stand, and a phone put beside it as a tap on the page of real things does it. Then the assistant puts a card on the
    /// table and a second phone beside the first.
    private static func bringThings(in app: AppModel) async throws {
        try await app.create(named: phoneStand)
        guard let document = app.document else { return }
        document.write("color(\"#2f6fb5\") rotate([90, 0, 90]) linear_extrude(70, center=true)\n  polygon([[-45, 0], [45, 0], [45, 6], [12, 6], [38, 80], [31, 82], [2, 6], [-30, 6], [-30, 16], [-36, 16], [-36, 6], [-45, 6]]);")
        await document.settled()
        if let phone = RealThing.with(id: "phone-6-1") { print("real: phone, \(await document.add(phone) ?? "there")") } // lint: allow read by CI
        await document.settled()
        var work = await seen(in: app)
        func call(_ input: JSONValue) async {
            let result = await app.run(ToolCall(id: "demo", name: AgentTool.placeBeside.rawValue, input: input), work: &work, in: app.agent)
            print("real: \(result.failed ? "failed, " : "")\(result.text.split(separator: "\n").first ?? "")") // lint: allow read by CI
        }
        await call(["name": "Bank card", "real_thing": "card", "side": "front", "gap": 20, "expecting": ""])
        await call(["name": "Another phone", "real_thing": "phone-6-1", "beside": "Phone, 6.1 inch", "side": "right", "gap": 10, "expecting": ""])
        await call(["name": "Teapot", "real_thing": "teapot", "side": "left", "gap": 10, "expecting": ""])
        await document.settled()
        print("real: \(document.items.map(document.title).joined(separator: ", ")), \(document.files.count) files") // lint: allow read by CI
        // Every one of them has its picture, its files and where its measures are from.
        var broken: [String] = []
        // What the project has already is not copied again, and beside another version's files it gets a folder of its own.
        if let phone = RealThing.with(id: "phone-6-1") {
            let again = await phone.copies(for: document.files), beside = await phone.copies(for: ["things/phone/phone.scad": "// older"])
            print("real: again \(again?.files.count ?? -1), beside \(beside?.path ?? "nothing")") // lint: allow read by CI
        }
        for thing in RealThing.all where thing.sources.isEmpty || thing.picture == nil { broken.append(thing.id) }
        for thing in RealThing.all { if await thing.copies(for: [:])?.files.count != thing.files.count + 1 { broken.append(thing.id) } }
        print("real: \(RealThing.all.count) things, broken: \(broken.joined(separator: ", "))") // lint: allow read by CI
        if view == "real-things-page" {
            _ = await app.go(to: .parts)
            app.showsThings = true
        }
        try await Task.sleep(for: .seconds(1))
        print("demo ready: \(view ?? "")") // lint: allow read by CI
    }

    /// Two things beside the dollhouse, which the assistant and then the person give other colours and names.
    private static func showThings(_ view: String, in app: AppModel) async throws {
        try await app.create(named: "Dollhouse")
        guard let document = app.document else { return }
        document.write(house)
        await document.settled()
        var work = await seen(in: app)
        // Nobody else is at work, so “undo” means the newest change.
        work.isAlone = true
        func call(_ tool: AgentTool, _ input: JSONValue) async {
            let result = await app.run(ToolCall(id: "demo", name: tool.rawValue, input: input), work: &work, in: app.agent)
            print("things: \(result.failed ? "failed, " : "")\(result.text.split(separator: "\n").first ?? "")") // lint: allow read by CI
        }
        await call(.placeBeside, ["name": "Candlestick", "file": "candlestick.scad", "text": .string(candlestick), "side": "right", "gap": 40, "expecting": ""])
        await call(.placeBeside, ["name": "Second candlestick", "file": "candlestick.scad", "side": "left", "gap": 40, "expecting": ""])
        await call(.changeThing, ["name": "candlestick", "colour": "#2f6fb5", "new_name": "Blue candlestick"])
        // The next one takes the place of the first, and Undo gives it back.
        await call(.changeThing, ["name": "Dollhouse", "take_away": true])
        print("things: without the first: \(document.items.map(document.title).joined(separator: ", ")), starts with \(document.project.start)") // lint: allow read by CI
        await call(.undo, [:])
        await call(.changeThing, ["name": "Second candlestick", "take_away": true])
        print("things: \(document.items.map(document.title).joined(separator: ", "))") // lint: allow read by CI
        await document.undo()
        if let second = document.items.last { await document.change(second, [.finish(finish: SceneFinish(colour: 0xB4B8BD, metalness: 1, roughness: 0.35))]) }
        await document.settled()
        print("things: \(document.items.map(document.title).joined(separator: ", "))") // lint: allow read by CI
        if view == "things-open" { try await showSizes(of: document) }
        if view == "things" {
            // The scene is in the project's folder as USD once it is saved.
            await document.saveNow()
            let layer = app.store.folder(document.id).appending(path: ".tau/scene/scene.usda")
            let text = (try? String(contentsOf: layer, encoding: .utf8)) ?? ""
            print("things: in USD: \(text.components(separatedBy: "prepend payload").count - 1)") // lint: allow read by CI
        }
        if view == "things-turning" { return try await turnThings(of: document.id, in: app) }
        _ = await app.go(to: .parts)
        try await Task.sleep(for: .seconds(1))
    }

    /// Put the arm on the simulator's floor and work it as hands and ARKit would. Its foot has to stay where it is unless
    /// a finger or the floor moves it.
    private static func standInRoom(in app: AppModel) async throws {
        guard let example = Example.with(id: "robot-arm") else { return }
        try await app.open(example)
        await app.document?.settled()
        let room = Room()
        let camera = RoomCamera(showing: room.anchor) { _, _ in }
        func pass(_ seconds: Double) { for _ in 0..<Int(seconds * 60) { room.update(with: camera, after: 1 / 60) } }
        func report(_ what: String) {
            let foot = room.foot
            let place = [foot.x, foot.y, foot.z].map { Int(($0 * 1_000).rounded()) }.map(String.init).joined(separator: " ")
            print("room: \(what): \(room.isPlaced ? "stands" : "hangs") at \(place), \(Int((room.scale * 100).rounded())) %") // lint: allow read by CI
        }
        func show() { room.show(app.document?.scene, selection: nil) }
        show()
        let floor = camera.floorHeight ?? 0
        camera.floorHeight = nil
        pass(1)
        report("no floor")
        camera.floorHeight = floor
        pass(2)
        report("floor")
        // ARKit's looks at one floor differ by millimetres.
        for step in 0..<30 {
            camera.floorHeight = floor + (step.isMultiple(of: 2) ? 0.003 : -0.003)
            pass(0.1)
        }
        camera.floorHeight = floor
        report("restless floor")
        _ = app.document?.set(["Elbow.position": "-70", "Shoulder.position": "40"])
        await app.document?.settled()
        show()
        pass(0.5)
        report("arm swung out")
        let zero = room.zero
        if let document = app.document, let arm = document.items.first {
            let candlestick = ScenePlacing.Thing.new(name: "Candlestick", path: "candlestick.scad", files: [ProjectFile(path: "candlestick.scad", bytes: Data("translate([0, 0, -30]) cylinder(r=20, h=150);".utf8))], traits: [])
            _ = await document.place(ScenePlacing(thing: candlestick, beside: arm.item, side: .left, gap: 30))
            await document.settled()
        }
        show()
        pass(1)
        report("candlestick beside")
        print("room: \(app.document?.items.count ?? 0) things, and the arm moved \(Int((simd_distance(room.zero, zero) * 1_000).rounded())) mm") // lint: allow read by CI
        camera.floorHeight = floor - 0.02
        pass(2)
        report("floor found 20 mm lower")
        camera.onMove?(Transform(translation: room.foot + [0.01, 0, 0]).matrix)
        pass(0.5)
        report("anchor corrected by 10 mm")
        let before = room.foot
        room.holdsSize = true
        room.zoom(by: 1.5)
        room.endZoom()
        report("pinched with the size locked")
        room.holdsSize = false
        room.zoom(by: 1.05)
        room.endZoom()
        report("hardly pinched")
        room.zoom(by: 1.5)
        room.zoom(by: 3)
        room.endZoom()
        report("pinched")
        room.grasp(with: camera)
        if let place = camera.place(of: before) { room.slide(to: CGPoint(x: place.x + 40, y: place.y), with: camera) }
        pass(0.5)
        room.letGo(with: camera)
        pass(0.5)
        report("slid to the right")
        print("demo ready: room-check") // lint: allow read by CI
    }

    /// Move a slider, time the examples, and print the report for CI to read.
    private static func measure(in app: AppModel) async throws {
        guard let renderer = app.renderer, let parameter = app.document?.parameters.first(where: { $0.name == "cup_height" }) else { return }
        for step in 0..<20 {
            app.document?.set(parameter, to: "\(60 + step)", gesture: "drag")
            try await Task.sleep(for: .milliseconds(30))
        }
        await app.document?.settled()
        await app.close()
        app.measurements.startTrial(renderer: renderer)
        while app.measurements.trial != nil { try await Task.sleep(for: .milliseconds(100)) }
        app.measurements.startFieldTrial(renderer: renderer)
        while app.measurements.fieldTask != nil { try await Task.sleep(for: .milliseconds(100)) }
        // Two of them show that the app can do it. The simulator of the kernels' own checks builds all (`kernel_trial.rs`).
        app.measurements.startKernelTrial(KernelTiming.examples.filter { ["bike-stem", "grab-handle"].contains($0.id) })
        while app.measurements.kernelsDone != nil { try await Task.sleep(for: .milliseconds(100)) }
        print("kernels: \(app.measurements.log.kernelTrial?.last ?? "nothing")") // lint: allow read by CI
        let failed = app.measurements.log.trial?.rows.filter { $0.problem != nil }.map(\.example) ?? []
        print(Report(log: app.measurements.log).text) // lint: allow read by CI
        print("speed: \(app.measurements.log.trial?.rows.count ?? 0) of \(Trial.count) timed, \(failed.count) failed") // lint: allow read by CI
    }

    /// Open every example, and keep a picture, the time and the memory of each.
    private static func openEach(in app: AppModel) async throws {
        var broken: [String] = []
        for example in Example.all {
            try await app.open(example)
            await app.document?.settled()
            guard let document = app.document else { continue }
            let build = document.scene?.build
            if let scene = document.scene, let picture = await app.renderer?.closeUp(of: scene, from: .corner, size: 768) {
                try picture.write(to: .documentsDirectory.appending(path: "sample-\(example.id).jpg"))
                // What the page of examples shows, to be put in the example's folder when it has changed.
                try await app.renderer?.thumbnail(of: scene, size: 512)?.write(to: .documentsDirectory.appending(path: "sample-\(example.id).png"))
            }
            if example.picture.flatMap({ UIImage(contentsOfFile: $0.path(percentEncoded: false)) }) == nil { broken.append("\(example.id) without a picture") }
            let problems = [document.failure].compactMap(\.self) + (build?.degradations ?? []) + (build?.warnings ?? [])
            if build == nil || !problems.isEmpty { broken.append(example.id) }
            if document.project.isExact {
                let file = try await document.export(.step)
                if !file.starts(with: Data("ISO-10303-21;".utf8)) { broken.append("\(example.id) as STEP") }
            }
            if document.hasFlatPattern {
                let file = String(decoding: try await document.export(.dxf), as: UTF8.self)
                if !file.contains("BEND_UP") || !file.hasSuffix("EOF\n") { broken.append("\(example.id) as DXF") }
            }
            let used = Int(Stress.megabytes())
            print("sample: \(example.id) \(Int(build?.milliseconds ?? 0)) ms, \(build?.triangleCount ?? 0) triangles, \(used) MB \(problems.joined(separator: "; "))") // lint: allow read by CI
            await app.close()
            print("sample: \(example.id) closed, \(Int(Stress.megabytes())) MB") // lint: allow read by CI
        }
        print("demo \(broken.isEmpty ? "ready" : "failed"): samples \(broken.joined(separator: ", "))") // lint: allow read by CI
    }

    /// A model that needs the library in the core, and what the assistant reads when it looks something up.
    private static func showLibrary(in app: AppModel) async throws {
        try await app.create(named: name)
        app.document?.write(hardware)
        await app.document?.settled()
        var work = TurnWork(base: 0)
        let found = await app.run(ToolCall(id: "demo", name: "look_up_library", input: ["query": "screw_hole"]), work: &work, in: app.agent)
        print("library: \(found.text.prefix(400))") // lint: allow read by CI
        print("demo ready: library \(app.document?.summary(withSource: false) ?? "")") // lint: allow read by CI
    }

    // MARK: - The feedback loop

    /// Replies to play instead of asking the gateway, so the whole loop runs where nobody is signed in.
    static var script: [Reply] = []
    /// Long enough to be cut short on its card.
    private static let answer = """
    Print it standing up, as it is on the screen, with no supports. Use a 0.2 mm layer and three walls. The cup is the \
    tallest part, so slow the printer down for its last centimetre. The tray has a flat floor and needs no brim on a \
    clean plate. If a corner lifts, add a brim of 5 mm.

    PLA is fine for a desk. Take PETG where the sun reaches it, because PLA goes soft in a hot window.
    """
    /// Which option the decision model is taken to choose, by a word in it, because the simulator cannot run it.
    private static var picks: [String] = []
    static func nextPick(among options: [Option]) -> Int? {
        guard !picks.isEmpty else { return nil }
        let word = picks.removeFirst()
        return options.firstIndex { $0.meaning.contains(word) }
    }

    /// Values changed by words alone: taken back, asked again, and one that is not only values, which the assistant gets.
    private static func change(in app: AppModel) async throws {
        guard let document = app.document else { return }
        func value(_ name: String) -> String { document.project.overrides[name] ?? "as written" }
        (picks, script) = (["pen cup", "exactly", "Wall thickness", "goes up"], [])
        try await play("Make the cup 100 tall and the walls thicker", in: app)
        let (cup, wall) = (value("cup_height"), value("wall"))
        await app.agent.takeBack()
        print("quick: \(cup) and \(wall), one undo is \(value("cup_height")) and \(value("wall"))") // lint: allow read by CI
        picks = ["None of these"]
        script = [Reply(content: [["type": "text", "text": "It has a lid now."]], text: "It has a lid now.", stopReason: "end_turn")]
        try await play("Put a lid on the cup", in: app)
        print("quick: \(script.isEmpty ? "the assistant was asked" : "nobody was asked"), cup \(value("cup_height"))") // lint: allow read by CI
        picks = ["pen cup", "exactly", "Wall thickness", "goes up"]
        try await play("Make the cup 100 tall and the walls thicker", in: app)
        await document.settled()
    }

    /// Ask for something that is among the examples, and wait until it is offered.
    private static func ask(for example: String, in app: AppModel) async throws {
        // It is no command, and then the examples are asked about. A realistic design has settled the kernel.
        picks = ["None of these", example]
        app.agent.send("Make me a vase with a twist")
        while app.agent.example == nil, app.agent.isWorking { try await Task.sleep(for: .milliseconds(50)) }
        print("offer: \(app.agent.example?.name ?? "nothing")") // lint: allow read by CI
    }

    /// A request made without a project, seen in the conversation of the one the assistant has just made for it.
    private static func startProject(in app: AppModel) async throws {
        picks = ["None of these", "None of these"]
        script = [call("create_project", ["name": .string(name)])]
        // The answer after that never comes to its end.
        meanwhile = [{ half = ("", {}) }]
        app.agent.send("Make a desk tidy with a pen cup and a tray")
        while app.document == nil, app.agent.isWorking { try await Task.sleep(for: .milliseconds(50)) }
        app.panel = .conversation
        try await Task.sleep(for: .seconds(2))
        print("started: working: \(app.agent.isWorking), said: \((app.document?.project.chat ?? []).map(\.text).joined(separator: " / "))") // lint: allow read by CI
        print("demo ready: started") // lint: allow read by CI
    }

    /// A file that is half written, as while the assistant works on it. What the person can set stays, and so does what
    /// they have set.
    private static func breakOff(in app: AppModel) async throws {
        guard let document = app.document else { throw AppError.noExample }
        let whole = document.source, count = document.parameters.count
        _ = document.set(["Elbow.position": "-70"])
        document.write(String(whole.prefix(whole.count / 2)))
        await document.settled()
        print("broken: \(document.failure == nil ? "builds" : "does not build"), parameters kept: \(count > 0 && document.parameters.count == count)") // lint: allow read by CI
        document.write(whole)
        await document.settled()
        print("broken: whole again, Elbow.position is \(document.project.overrides["Elbow.position"] ?? "as written")") // lint: allow read by CI
        // The photograph has the broken one, with what is said about it in the bar.
        await document.undo()
        await document.settled()
    }

    /// What happens while the assistant is asked, once.
    private static var meanwhile: [() -> Void] = []

    /// Three messages while the assistant works. The first is sent while it calls a tool, and goes in with the result. The
    /// second comes with its answer, and is the next request. The third is taken back and never goes.
    private static func followUp(in app: AppModel) async throws {
        func says(_ text: String) -> Reply { Reply(content: [["type": "text", "text": .string(text)]], text: text, stopReason: "end_turn") }
        let spoken = app.document?.project.chat.count ?? 0
        // Each request is first taken for one the app could answer by itself.
        picks = ["None of these", "None of these", "None of these", "None of these"]
        script = [call("read_model", [:]), says("The lid is on, in blue."), says("It weighs 80 g.")]
        meanwhile = [
            { app.agent.send("In blue, please") },
            {
                app.agent.send("Say what it weighs")
                app.agent.send("Never mind this")
                if let last = app.agent.waiting.last { app.agent.takeBack(last.id) }
            },
        ]
        try await play("Put a lid on the cup", in: app)
        let kept = (app.document?.project.chat ?? []).dropFirst(spoken).map { "\($0.role.rawValue): \($0.text)" }.joined(separator: " / ")
        print("follow: \(kept)") // lint: allow read by CI
        print("follow: waiting \(app.agent.waiting.count), written again: \(app.agent.draft.words)") // lint: allow read by CI
        // Stopped, the assistant goes on with what was sent meanwhile.
        app.agent.draft = Draft()
        picks = ["None of these", "None of these", "None of these", "None of these"]
        script = [call("read_model", [:]), says("The cup is taller.")]
        meanwhile = [{
            app.agent.send("Make it taller instead")
            app.agent.stop()
        }]
        try await play("Make it wider", in: app)
        print("follow: after a stop: \(app.agent.reply)") // lint: allow read by CI
        // The person does not wait for the end of a long answer.
        let before = app.document?.project.chat.count ?? 0
        picks = ["None of these", "None of these"]
        script = [says("The slot is round.")]
        half = ("First I measure the tray.", {
            app.agent.send("Make it round")
            if let last = app.agent.waiting.last { app.agent.hurry(last.id) }
        })
        try await play("Cut a slot in the tray", in: app)
        print("follow: sent now: \((app.document?.project.chat ?? []).dropFirst(before).map { "\($0.role.rawValue): \($0.text)" }.joined(separator: " / "))") // lint: allow read by CI
    }

    /// An answer that has only begun, and what the person does then. It never comes to its end by itself.
    static var half: (words: String, then: () -> Void)?
    static func linger(from start: () -> Void = {}, _ write: (String) -> Void) async throws {
        if try await DemoStream.linger(from: start, write) { return }
        guard let begun = half else { return }
        half = nil
        start()
        write(begun.words)
        begun.then()
        try await Task.sleep(for: .seconds(600))
    }

    /// How often the connection still breaks, as it does when the system suspends an app that has left the screen.
    private static var breaks = 0
    static func breakLine(of away: AwayWork) throws {
        guard breaks > 0 else { return }
        breaks -= 1
        away.left()
        Task {
            try? await Task.sleep(for: .milliseconds(400))
            away.returned()
        }
        throw URLError(.networkConnectionLost)
    }

    /// The app is left while a request is under way: once, which nobody notices, and then too often, which asks the person.
    private static func goAway(in app: AppModel) async throws {
        func ready(_ text: String) -> [Reply] { [Reply(content: [["type": "text", "text": .string(text)]], text: text, stopReason: "end_turn")] }
        // Each request is first taken for one the app could answer by itself.
        (picks, script, breaks) = (["None of these", "None of these"], ready("It has a lid now."), 1)
        app.notices.left()
        try await play("Put a lid on the cup", in: app)
        func told() -> String { app.notices.shown.values.map { "\($0.state.shown.map { "\($0)" } ?? "nothing"): \($0.words.text)" }.joined(separator: " / ") }
        let done = told()
        app.notices.returned()
        print("notices: \(done), back: \(told().isEmpty)") // lint: allow read by CI
        print("away: left once: \(app.agent.reply)") // lint: allow read by CI
        (picks, script, breaks) = (["None of these", "None of these"], ready("It has a handle now."), 4)
        try await play("Put a handle on the cup", in: app)
        print("away: left too often: \(app.agent.problem ?? "no problem")") // lint: allow read by CI
        app.agent.goOn()
        await app.agent.finished()
        print("away: went on: \(app.agent.reply)") // lint: allow read by CI
        (picks, breaks) = (["None of these", "None of these"], 4)
        try await play("Put a foot under the cup", in: app)
    }

    /// The person pauses the project in the middle of an answer, leaves it, and resumes it later. Then they pause it at rest.
    private static func pause(in app: AppModel) async throws {
        guard let id = app.document?.id else { return }
        let text = "The cup has a handle now."
        (picks, script) = (["None of these", "None of these"], [Reply(content: [["type": "text", "text": .string(text)]], text: text, stopReason: "end_turn")])
        half = ("First I look at the cup.", { Task { await app.pause(id) } })
        try await play("Put a handle on the cup", in: app)
        print("paused: \(app.project(id)?.pause?.request ?? "nothing kept"), takes more: \(app.agent.send("Make it taller"))") // lint: allow read by CI
        await app.close()
        print("paused: closed, still paused: \(app.project(id)?.isPaused == true)") // lint: allow read by CI
        await app.resume(id)
        await app.agent.finished()
        print("paused: resumed: \(app.agent.reply)") // lint: allow read by CI
        await app.pause(id)
        app.panel = .conversation
        try await Task.sleep(for: .seconds(1))
    }

    /// Requests the app answers by itself: a question, a command, a step back, and one part brought closer.
    private static func command(in app: AppModel) async throws {
        guard let document = app.document else { return }
        func ask(_ words: String, _ answers: String...) async throws {
            // The first question is about parameters, and none is meant.
            (picks, script) = (["None of these"] + answers, [])
            try await play(words, in: app)
            print("command: \(app.agent.reply)") // lint: allow read by CI
        }
        try await ask("How tall is it?", "how tall", "The whole model")
        try await ask("How big is the tray?", "how big", "Tray")
        try await ask("What is the wall set to?", "one of its values", "Wall thickness")
        try await ask("Call it Pencil pot", "name that is said")
        document.rename(name)
        _ = document.set(["cup_height": "100"])
        try await ask("Undo", "Take back")
        print("command: cup \(document.project.overrides["cup_height"] ?? "as written")") // lint: allow read by CI
        try await ask("Hide the grid", "Hide the grid")
        print("command: grid \(app.showsGrid ? "on" : "off")") // lint: allow read by CI
        app.showsGrid = true
        try await ask("Show me the tray", "closer at one part", "Tray")
        // The camera takes a moment to get there.
        try await Task.sleep(for: .seconds(2))
    }

    private static var pictures = 0
    private static var album = "check"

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
        // It is no command, and then the kernel is asked about, which only a design for printing leaves open.
        app.design = .printing
        picks = ["None of these", "From simple solids"]
        try await play("Make a mug", in: app)
        print("kernel: \(app.agent.making)") // lint: allow read by CI
        print("demo ready: check") // lint: allow read by CI
    }

    /// What a model on the device does, without one: a list with a mistake in it, the right list, and the closing words.
    /// Then what each of them would be sent, and whether Apple's framework takes the schema.
    private static func makeFromList(in app: AppModel) async throws {
        func coaster(_ solid: JSONValue) -> JSONValue {
            ["name": .string(name), "size": [90, 90, 4], "bodies": [["name": "coaster", "colour": "blue", "solids": [solid], "cuts": []]]]
        }
        script = [
            call("write_features", coaster(["shape": "cylinder", "d": 90, "at": [0, 0, 0]])),
            call("write_features", coaster(["shape": "cylinder", "d": 90, "h": 4, "at": [0, 0, 0]])),
            try Reply(step: StepSchema.step(saying: "The coaster is ready, 90 mm across."), number: 3),
        ]
        await app.close()
        try await play("Make a coaster", in: app)
        guard let document = app.document, featuresOf(source: document.source) != nil else {
            return print("demo failed: the list made no model") // lint: allow read by CI
        }
        let list = document.source
        for source in [list, Demo.source] {
            document.write(source)
            await document.settled()
            for id in [AppleProvider.id, "device-other"] {
                guard let profile = app.content.pack.profile(for: id) else { return print("demo failed: no profile for \(id)") } // lint: allow read by CI
                let ask = DeviceAsk(words: "Make it wider", pictures: 0, added: [], earlier: [], steps: [])
                let request = PlannedRequest(ask, for: id, profile, app.content.pack, of: app.document, on: nil, in: app)
                let cut = await request.plan(for: Capacity(window: 4_096) { Capacity.estimate($0) })
                let body = DeviceRequest(request.body(cut))
                _ = try AppleSchema.schema(from: body.schema)
                let size = body.turns.reduce(0) { $0 + Capacity.estimate($1.text) }
                print("device: \(id) is sent \(cut), about \(size) tokens and room for \(body.limit), with \(body.schema.count) characters of schema") // lint: allow read by CI
            }
        }
        document.write(list)
        await document.settled()
        // What was said to a model here must not be in what a later request sends to Tau.
        document.say(ChatEntry(role: .person, text: "Make it for my secret cup", staysHere: true))
        document.say(ChatEntry(role: .assistant, text: "It fits the secret cup.", staysHere: true))
        document.say(ChatEntry(role: .person, text: "Make it blue"))
        let sent = [true, false].map { toTau in app.agent.history(toTau: toTau).contains { $0.text.contains("secret") } }
        print("device: what was said here goes to Tau: \(sent[0]), to a model here: \(sent[1])") // lint: allow read by CI
        // Nobody is signed in, so Tau cannot answer. A model here is offered, and does not take over.
        app.agent.send("Make it thicker")
        await app.agent.finished()
        print("device: without Tau: \(app.agent.problem ?? "no problem"), offered: \(app.agent.standIn ?? "nothing")") // lint: allow read by CI
        print("demo ready: device \(document.summary(.features))") // lint: allow read by CI
    }

    /// A conversation as Tau would send it: a request with a question in between, and a correction right after it.
    private static func talk(in app: AppModel) async throws {
        func event(_ type: String, _ text: String) -> JSONValue { ["type": .string(type), "text": .string(text)] }
        script = [Reply(content: [["type": "text", "text": "The cup is 110 mm tall now."]], text: "The cup is 110 mm tall now.", stopReason: "end_turn")]
        let spoken = app.document?.project.chat.count ?? 0
        app.conversation.play([
            event("heard", "Make the cup"), event("heard", " taller."), event("said", "How tall?"), event("heard", "Ten centimetres."),
            ["type": "task", "task": "first"], event("said", "Ten centimetres, one moment."),
            event("heard", "No, eleven."), ["type": "task", "task": "second"],
            event("said", "Eleven then. I’m making the cup eleven centimetres tall."),
        ])
        try await Task.sleep(for: .seconds(4))
        if view == "talk" {
            // Somebody else is spoken to. Nothing of it may reach the assistant or the project.
            Heard.scripted = 970
            app.conversation.play([event("heard", "Leo, dinner is ready."), ["type": "task", "task": "third"]])
            try await Task.sleep(for: .seconds(1))
            app.conversation.play([["type": "said", "text": "The cup is eleven centimetres tall now.", "from": 9_000, "to": 11_000]])
        }
        let kept = (app.document?.project.chat ?? []).dropFirst(spoken).map { "\($0.role.rawValue): \($0.text)" }.joined(separator: " / ")
        print("talk: kept \(kept)") // lint: allow read by CI
    }

    static func play(_ words: String, in app: AppModel) async throws {
        app.agent.send(words)
        while app.agent.isWorking { try await Task.sleep(for: .milliseconds(50)) }
        print("check: \(script.count) replies left, problem: \(app.agent.problem ?? "none")") // lint: allow read by CI
    }

    /// A stand put together from two files, first with one of them missing. Then undo, and what the disk has kept.
    private static func buildAssembly(in app: AppModel) async throws {
        album = "build"
        try await app.create(named: name)
        let look: JSONValue = ["size": [80, 60, 36], "bodies": 3, "look": "A dark plate with two brass posts standing on it."]
        let taller: JSONValue = ["size": [80, 60, 46], "bodies": 3, "look": "The same stand with taller posts."]
        func file(_ path: String, _ text: String) -> JSONValue { ["path": .string(path), "text": .string(text)] }
        script = [
            call("write_assembly", ["assembly": .string(stand), "files": [file("plate.scad", plate)], "expect": look]),
            call("write_assembly", ["files": [file("post.scad", post)], "expect": look]),
            call("edit_model", ["edits": [["file": "assembly.usda", "find": "params:height = 30", "replace": "params:height = 40"]], "expect": taller]),
            call("read_model", ["file": "post.scad"]),
            Reply(
                content: [["type": "text", "text": "The stand is ready, with two brass posts."]],
                text: "The stand is ready, with two brass posts.", stopReason: "end_turn"
            ),
        ]
        try await play("Make a stand with two brass posts", in: app)
        guard let document = app.document else { return }
        let made = document.files
        while document.canUndo { await document.undo() }
        let undone = !document.project.isAssembly && document.isEmpty
        while document.canRedo { await document.redo() }
        await document.settled()
        await app.close()
        guard let project = app.projects.first(where: { $0.name == name }) else { return }
        try await app.open(project)
        await app.document?.settled()
        let kept = made.count == 3 && app.document?.files == made
        print("build: undo \(undone ? "works" : "fails"), files \(kept ? "kept" : "lost")") // lint: allow read by CI
        print("demo ready: build \(app.document?.summary(withSource: false) ?? "")") // lint: allow read by CI
    }

    /// Tau's books in the form Tau sends them, for the pages that show them. Nobody is signed in here.
    static func answer(to path: String, _ query: [String: String]) -> JSONValue? {
        if path == "v1/billing/credits", let balance { return ["balance": ["eligibleAvailableCreditAtoms": .string("\(balance)"), "debtCreditAtoms": "0"]] }
        if view?.hasPrefix("settings-github") == true || view == "repository" || view == "link-private" { return gitHub(path, query) }
        guard ["settings-usage", "project-usage", "threads-usage", "threads-usage-list"].contains(view) else { return nil }
        func model(_ id: String, _ name: String, _ atoms: String) -> JSONValue {
            ["modelId": .string(id), "modelDisplayName": .string(name), "netUsedCreditAtoms": .string(atoms), "eventCount": "9"]
        }
        switch path {
        case "v1/billing/usage":
            if let project = query["projects"] { return use(of: project, isMore: query["cursor"] != nil) }
            let most = model("openai-gpt-6.2-sol", "GPT-6.2 Sol", "4210000")
            let some = model("anthropic-claude-opus-5.5", "Claude Opus 5.5", "1905000")
            let few = model("openai-gpt-6.2-luna", "GPT-6.2 Luna", "5000")
            return ["totals": ["netUsedCreditAtoms": "6120000", "eventCount": "231"], "models": ["items": [most, some, few]]]
        case "v1/billing/credits":
            return ["balance": [
                "planGrantCreditAtoms": "13880000", "purchasedCreditAtoms": "2500000", "promoGrantCreditAtoms": "0", "debtCreditAtoms": "0",
            ]]
        case "v1/billing/entitlements": return ["tier": "pro"]
        default: return nil
        }
    }

    /// Tau's record of a project's requests, on two pages. In the project with threads, the fifth and the sixth agent are
    /// helpers of the fourth, the ninth is long gone, and some requests are from before Rev0 said who asked.
    private static func use(of project: String, isMore: Bool) -> JSONValue {
        func row(_ agent: Int?, _ input: Int, _ output: Int, _ written: Int, _ read: Int) -> JSONValue {
            [
                "kind": "base", "customerState": "settled",
                "activity": ["chatHint": agent.map { .string("\(project)_\($0)") } ?? .null],
                "tokens": ["uncachedInput": .string("\(input)"), "output": .string("\(output)"), "cacheWrite": .string("\(written)"), "cacheRead": .string("\(read)")],
            ]
        }
        let hasThreads = view != "project-usage"
        let first = hasThreads
            ? [row(4, 4_100_000, 610_000, 1_900_000, 21_400_000), row(5, 90_000, 12_000, 60_000, 700_000), row(3, 820_000, 140_000, 390_000, 5_200_000), ["kind": "correction", "activity": ["chatHint": .null]]]
            : [row(0, 212_000, 31_400, 148_000, 1_120_000)]
        let second = hasThreads
            ? [row(6, 45_000, 9_000, 30_000, 310_000), row(2, 300_000, 52_000, 170_000, 1_900_000), row(1, 110_000, 21_000, 80_000, 640_000), row(0, 41_000, 8_400, 38_000, 160_000), row(9, 20_000, 3_000, 9_000, 88_000), row(nil, 60_000, 9_000, 41_000, 500_000)]
            : [row(0, 18_000, 2_600, 9_000, 96_000)]
        return [
            "totals": ["netUsedCreditAtoms": hasThreads ? "26160000" : "384000", "eventCount": "14"],
            "rows": ["items": .array(isMore ? second : first), "nextCursor": isMore ? .null : "v1_more"],
        ]
    }

    /// What the page of a project's use shows, for CI to read.
    static func tellUse(of project: UUID, in app: AppModel) async {
        let reader = UsageReader()
        await reader.read(of: project, in: app)
        guard let use = reader.project, let sessions = reader.sessions else { return print("demo failed: no use, \(reader.problem ?? "signed out")") } // lint: allow read by CI
        let rows = sessions.rows.map { row in
            if case .session(_, let title) = row.who { "\(title) \(row.tokens)" } else { "\(row.who) \(row.tokens)" }
        }
        print("use: \(sessions.count) sessions, \(tokensTotal(tokens: use.tokens)) tokens, rows \(sessions.rows.reduce(0) { $0 + $1.tokens }): \(rows.joined(separator: ", "))") // lint: allow read by CI
    }

    /// The keys as CryptoKit has them, signing and checking. The files are for CI, which asks GnuPG and Git about them.
    private static func sign(in app: AppModel) async throws {
        let keys = try SigningKeys.passing()
        let trial = try keys.tryOut()
        app.signingDevices.show(keys, trial, others: [SigningDevices.Device(id: "ipad", name: "iPad", added: Date(timeIntervalSince1970: 1_797_000_000), isRemoved: false)])
        let who = "Ada <ada@example.com>"
        let (key, certificate) = try AccountSigningKey.passing(who: who)
        let content = Data("tree 4b825dc642cb6eb9a060e54bf8d69288fbee4904\nauthor \(who) 1798000000 +0000\ncommitter \(who) 1798000000 +0000\n\nMake a cube\n".utf8)
        try Data(certificate.utf8).write(to: .documentsDirectory.appending(path: "signing-key.asc"))
        try key.sign(content).write(to: .documentsDirectory.appending(path: "signed-version"))
        print("signing: version and seal hold, in the chip: \(keys.isInChip), \(trial.version) and \(trial.seal)") // lint: allow read by CI
    }

    /// A connected account with two owners, one of them an organization, or none yet.
    private static func gitHub(_ path: String, _ query: [String: String]) -> JSONValue? {
        func repository(_ id: Int, _ name: String, of owner: String, _ detail: JSONValue, isPrivate: Bool = false, access: String = "write", archived: Bool = false) -> JSONValue {
            [
                "id": .number(Double(id)), "name": .string(name), "owner": ["login": .string(owner)], "description": detail,
                "visibility": .string(isPrivate ? "private" : "public"), "access": .string(access), "archived": .bool(archived), "disabled": false,
            ]
        }
        switch path {
        // Without one GitHub is asked as anybody may.
        case "v1/github/connections/one/token": return ["accessToken": token.map { .string($0) } ?? .null]
        case "v1/github/connections": return view == "settings-github-new" ? [] : [["id": "one", "login": "ada"]]
        case "v1/github/installations":
            return ["totalCount": 2, "installations": [["id": 1, "suspended": false], ["id": 2, "suspended": false]]]
        case "v1/github/repositories" where query["installationId"] == "1":
            return ["totalCount": 3, "repositories": [
                repository(11, "pencil-pots", of: "ada", "Pots for the desk, one size for each drawer", isPrivate: true),
                repository(12, "bike-parts", of: "ada", .null),
                repository(13, "first-prints", of: "ada", "What I made in 2024", archived: true),
            ]]
        case "v1/github/repositories":
            return ["totalCount": 1, "repositories": [repository(21, "bench-fixtures", of: "north-workshop", "Clamps and jigs", access: "read")]]
        default: return nil
        }
    }

    /// What a request sets aside, and what the account has, in the demonstrations of a request that was refused.
    static let price: Int64 = 1_200_000
    static var balance: Int64?

    /// Credit comes in after a request was refused: from the web, or bought here. The simulator has no store, so Apple's part
    /// is only said. The balance is read, and the state found, as always.
    private static func topUp(_ view: String, in app: AppModel) async throws {
        func reach(_ wanted: TopUp) async throws {
            for _ in 0..<120 where app.credit.topUp != wanted { try await Task.sleep(for: .milliseconds(100)) }
            print("top-up: \(app.credit.topUp), \(app.agent.trouble.map { "\(remedy(trouble: $0).first.map { "\($0)" } ?? "nothing")" } ?? "no trouble") first") // lint: allow read by CI
        }
        balance = 0
        try await play("Make the cup taller", in: app)
        // Also a request that was refused before the app was closed.
        guard let document = app.agent.document else { return }
        await app.agent.leave()
        await app.agent.meet(document)
        try await reach(.missing)
        if view == "no-credit-enough" {
            // From the web, with the conversation closed and the refusal put away.
            app.panel = nil
            balance = 5_400_000
            return try await reach(.enough)
        }
        app.showReply()
        app.credit.pretend(paid: true)
        try await reach(.coming)
        if view == "no-credit-coming" { return }
        let isShort = view == "no-credit-short"
        balance = isShort ? 600_000 : 5_400_000
        app.credit.pretend(paid: false, added: isShort ? 600_000 : 5_000_000)
        try await reach(isShort ? .short : .enough)
    }

    /// What the App Store would offer. The simulator has no products.
    static let packs = [
        CreditStore.Pack(id: "500", credits: 5_000_000, price: "$5.99"), CreditStore.Pack(id: "1000", credits: 10_000_000, price: "$10.99"),
        CreditStore.Pack(id: "2500", credits: 25_000_000, price: "$27.99"),
    ]

    /// The next scripted reply. Prints what the assistant was sent and keeps the pictures for CI.
    static func nextReply(to messages: [JSONValue]) -> Reply? {
        guard !script.isEmpty else { return nil }
        for block in messages.last?["content"]?.array ?? [] {
            for item in block["content"]?.array ?? [block] {
                if let text = item["text"]?.string { print("check: \(text)") } // lint: allow read by CI
                guard let encoded = item["source"]?["data"]?.string, let data = Data(base64Encoded: encoded) else { continue }
                pictures += 1
                try? data.write(to: .documentsDirectory.appending(path: "\(album)-\(pictures).jpg"))
            }
        }
        if !meanwhile.isEmpty { meanwhile.removeFirst()() }
        return script.removeFirst()
    }

    static func call(_ name: String, _ input: JSONValue) -> Reply {
        let id = "demo_\(name)"
        return Reply(
            content: [["type": "tool_use", "id": .string(id), "name": .string(name), "input": input]],
            calls: [ToolCall(id: id, name: name, input: input)], stopReason: "tool_use"
        )
    }

    static let stand = """
    #usda 1.0
    (
        defaultPrim = "Stand"
        metersPerUnit = 0.001
        upAxis = "Z"
    )

    def Xform "Stand"
    {
        def Scope "Looks"
        {
            def Material "Brass"
            {
                token outputs:surface.connect = <Surface.outputs:surface>

                def Shader "Surface"
                {
                    uniform token info:id = "UsdPreviewSurface"
                    color3f inputs:diffuseColor = (0.80, 0.55, 0.18)
                    float inputs:metallic = 1
                    float inputs:roughness = 0.3
                    token outputs:surface
                }
            }
        }

        def Xform "Plate" (
            prepend payload = @./plate.scad@
        )
        {
            double tau:part:params:width = 80
            color3f[] primvars:displayColor = [(0.10, 0.11, 0.13)]
        }

        def Xform "Post_1" (
            prepend apiSchemas = ["MaterialBindingAPI"]
            prepend payload = @./post.scad@
        )
        {
            double tau:part:params:height = 30
            rel material:binding = </Stand/Looks/Brass>
            double3 xformOp:translate = (30, 20, 6)
            uniform token[] xformOpOrder = ["xformOp:translate"]
        }

        def "Post_2" (
            prepend references = </Stand/Post_1>
        )
        {
            double3 xformOp:translate = (-30, 20, 6)
        }
    }
    """
    static let plate = """
    width = 80; // [70:1:120]
    translate([-width / 2, -30, 0]) cube([width, 60, 6]);
    """
    static let post = """
    // How tall it is
    height = 30; // [10:1:60]
    $fn = 48;
    difference() {
        cylinder(h = height, d = 12);
        translate([0, 0, height - 10]) cylinder(h = 11, d = 5);
    }
    """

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

    private static let hardware = """
    include <BOSL2/std.scad>
    include <BOSL2/gears.scad>
    include <BOSL2/screws.scad>
    // How many teeth the big wheel has
    teeth = 28; // [16:1:40]
    /* [Hidden] */
    $fn = 48;
    small = 12;
    module plate() {
        diff() cuboid([100, 60, 6], rounding = 8, edges = "Z", anchor = BOTTOM) {
            grid_copies([80, 40]) attach(TOP) screw_hole("M5", length = 20, head = "flat", anchor = TOP);
        }
    }
    module wheel(count) spur_gear(circ_pitch = 5, teeth = count, thickness = 8, shaft_diam = 8, anchor = BOTTOM);
    color("Gainsboro") plate();
    color("SteelBlue") translate([-12, 0, 7]) wheel(teeth);
    color("Tomato") translate([gear_dist(circ_pitch = 5, teeth1 = teeth, teeth2 = small) - 12, 0, 7]) zrot(180 / small) wheel(small);
    color("DimGray") translate([-12, 0, 6]) screw("M8", head = "hex", length = 12, anchor = BOTTOM);
    """

    /// Hollow, so its rooms should be dark at the back, and its floors reach the outside of its walls, where two colours
    /// share one plane.
    private static let house = """
    color("#efe2c4") difference() {
        cube([180, 140, 120]);
        translate([4, -1, 4]) cube([172, 137, 117]);
        for (x = [40, 110], z = [20, 78]) translate([x, 130, z]) cube([28, 20, 26]);
        for (y = [30, 85], z = [20, 78]) translate([-1, y, z]) cube([200, 26, 26]);
    }
    color("#efe2c4") translate([100, 0, 0]) cube([4, 90, 120]);
    color("#8c5a3c") for (z = [0, 58, 116]) translate([0, 0, z]) cube([180, 140, 4]);
    color("#2f5449") translate([0, -4, 120]) rotate([90, 0, 90]) translate([0, 0, -6]) linear_extrude(192)
        difference() { polygon([[-4, 0], [74, 52], [152, 0]]); polygon([[4, -1], [74, 46], [144, -1]]); }
    """

    static let name = "Desk tidy"
    static let source = """
    /* [Cup] */
    // How tall the pen cup is (mm)
    cup_height = 80; // [40:1:140]
    // Across the outside of the cup (mm)
    cup_width = 64; // [40:1:100]
    /* [Tray] */
    // Length of the tray (mm)
    tray_length = 120; // [80:1:200]
    // Show the divider
    divider = true;
    // Wall thickness everywhere (mm)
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
