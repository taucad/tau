#if DEBUG
import Foundation

/// Several projects at work at the same time, with their models' answers written down here, because nobody is signed in
/// in the simulator.
enum DemoTogether {
    static let views: Set<String> = ["together", "projects-working", "projects-working-list", "named", "named-working"]
    /// Deleted before each view, like the other projects of the demo.
    static let names = ["Pencil stand", "Shelf tidy", "Plant pot"]
    private static let heights = ["100", "120", "90"]

    /// What the assistant of each project answers, in order. The last words are said again when the app's own check asks
    /// once more.
    private static var script: [String: [Reply]] = [:]
    /// Projects whose model does not answer yet.
    private static var held: Set<String> = []

    /// The name a request gets, as the small model would find it.
    private static var name: String?
    /// Whether an assistant without a project was asked. The name comes after that, as it does from a real model.
    private static var isAsked = false
    static func nextName() async -> String? {
        guard let next = name else { return nil }
        name = nil
        while !isAsked { do { try await Task.sleep(for: .milliseconds(50)) } catch { return nil } }
        return next
    }

    /// Without a project its name is empty.
    static func nextReply(in project: String?) async throws -> Reply? {
        let project = project ?? ""
        guard script[project] != nil else { return nil }
        if project.isEmpty { isAsked = true }
        while held.contains(project) { try await Task.sleep(for: .milliseconds(50)) }
        guard let replies = script[project], let next = replies.first else { return nil }
        if replies.count > 1 { script[project]?.removeFirst() }
        return next
    }

    static func run(_ view: String, in app: AppModel) async throws {
        if view.hasPrefix("named") { return try await makeEarly(view, in: app) }
        // The last one is done before anybody is back.
        held = Set(names.prefix(2))
        var ids: [UUID] = []
        for (name, height) in zip(names, heights) {
            let words = "The cup is \(height) mm tall now."
            script[name] = [
                Demo.call("set_parameters", ["values": [["name": "cup_height", "value": .string(height)]]]),
                Reply(content: [["type": "text", "text": .string(words)]], text: words, stopReason: "end_turn"),
            ]
            try await app.create(named: name)
            app.document?.write(Demo.source)
            await app.document?.settled()
            if let id = app.document?.id { ids.append(id) }
            app.agent.send("Make the cup taller")
        }
        guard ids.count == names.count, let last = ids.last else { return print("demo failed: not every project opened") } // lint: allow read by CI
        await app.showProjects()
        try await rest(last, in: app)
        print("together: at work: \(ids.filter { app.activity(in: $0) != nil }.count), done: \(app.news(in: last)?.words ?? "nothing")") // lint: allow read by CI
        let pictured = ids.filter { FileManager.default.fileExists(atPath: app.store.thumbnail(of: $0).path(percentEncoded: false)) }
        print("together: pictures: \(pictured.count)") // lint: allow read by CI
        guard view == "together" else {
            app.isDrawerOpen = view.hasSuffix("list")
            app.showsProjects = true
            try await Task.sleep(for: .seconds(2))
            return print("demo ready: \(view)") // lint: allow read by CI
        }

        // A model on this device, chosen for one that is off the screen, is that one's alone.
        app.choose(AppleProvider.id, for: ids[0])
        let kept = ids.filter { app.models.isPrivate(app.content.pack, in: app.project($0)) }
        // The app's defaults change nothing in a project that there is: neither in one with a choice of its own, nor beside it.
        let was = ids.map { app.settingsInWords(of: $0) }
        let usual = (ProjectSeed.now, app.models.choice(app.content.pack, in: nil))
        app.models.choose(usual.1 == "claude-haiku-5-5" ? nil : "claude-haiku-5-5")
        (app.usualDesign, app.usualTeam, app.usualVariants) = (.woodworking, .flat, !usual.0.variants)
        let isSame = was == ids.map { app.settingsInWords(of: $0) }
        app.models.choose(usual.1)
        (app.usualDesign, app.usualTeam, app.usualVariants) = (usual.0.design, usual.0.team, usual.0.variants)
        app.choose(nil, for: ids[0])
        let isBack = !app.models.isPrivate(app.content.pack, in: app.project(ids[0]))
        print("together: kept on the device: \(kept == [ids[0]]), back to Auto: \(isBack), the same under other defaults: \(isSame)") // lint: allow read by CI

        // Back to one that is at work, and away again.
        weak let copy = app.session(of: ids[0])?.document
        if let project = app.project(ids[0]) { await app.visit(project) }
        print("together: the same copy: \(copy != nil && app.document === copy), still working: \(app.agent.isWorking)") // lint: allow read by CI
        await app.showProjects()
        held = []
        for id in ids { try await rest(id, in: app) }
        for (id, name) in zip(ids, names) {
            print("together: \(name): \(app.project(id)?.overrides["cup_height"] ?? "as written"), \(app.news(in: id)?.words ?? "nothing")") // lint: allow read by CI
        }
        for _ in 0..<100 where copy != nil { try await Task.sleep(for: .milliseconds(50)) }
        print("together: the memory is back: \(copy == nil)") // lint: allow read by CI
        if let project = app.project(ids[0]) { await app.visit(project) }
        await app.document?.settled()
        print("together: opened again: \(app.agent.reply)") // lint: allow read by CI
        print("demo ready: \(view)") // lint: allow read by CI
    }

    /// A request on the page of projects has its project before the assistant has answered at all, and goes on in it.
    private static func makeEarly(_ view: String, in app: AppModel) async throws {
        // Left by an earlier view that failed.
        for project in app.projects where project.name == "Pen holder" { await app.delete(project) }
        try await app.create(named: names[1])
        app.document?.write(Demo.plate)
        await app.document?.settled()
        await app.showProjects()
        name = names[0]
        held = [""]
        let words = "Here is a stand for your pencils."
        script[""] = [
            Demo.call("create_project", ["name": "Pen holder"]),
            Demo.call("write_model", ["source": .string(Demo.source)]),
            Reply(content: [["type": "text", "text": .string(words)]], text: words, stopReason: "end_turn"),
        ]
        // From then on the project has a name, under which the rest is asked for.
        script[names[0]] = Array((script[""] ?? []).dropFirst())
        app.agent.send("Make me a stand for my pencils")
        for _ in 0..<600 where app.document == nil { try await Task.sleep(for: .milliseconds(50)) }
        guard let id = app.document?.id else { return print("demo failed: no project was made") } // lint: allow read by CI
        for _ in 0..<100 where app.document?.project.chat.isEmpty != false { try await Task.sleep(for: .milliseconds(50)) }
        print("named: \(app.document?.project.name ?? "nothing"), said \(app.document?.project.chat.count ?? 0), still thinking: \(app.agent.isWorking)") // lint: allow read by CI
        await app.showProjects()
        print("named: on the page: \(app.projects.contains { $0.id == id }), \(app.activity(in: id)?.words ?? "not at work")") // lint: allow read by CI
        if view == "named-working" {
            try await Task.sleep(for: .seconds(2))
            return print("demo ready: \(view)") // lint: allow read by CI
        }
        held = []
        try await rest(id, in: app)
        let made = app.projects.filter { [names[0], "Pen holder"].contains($0.name) }
        print("named: \(made.map(\.name).joined(separator: ", ")), \(app.news(in: id)?.words ?? "nothing")") // lint: allow read by CI
        if let project = app.project(id) { await app.visit(project) }
        await app.document?.settled()
        print("named: has a model: \(app.document?.isEmpty == false), said \(app.document?.project.chat.count ?? 0)") // lint: allow read by CI
        print("demo ready: \(view)") // lint: allow read by CI
    }

    /// Wait until a project off the screen is done and put away.
    private static func rest(_ project: UUID, in app: AppModel) async throws {
        for _ in 0..<600 where app.session(of: project)?.document != nil { try await Task.sleep(for: .milliseconds(50)) }
    }
}
#endif

private extension AppModel {
    /// Everything that a project begins with, as it is read now.
    func settingsInWords(of id: UUID) -> String {
        let (project, pack) = (project(id), content.pack)
        return "\(models.choice(pack, in: project) ?? "Auto") \(models.effort(in: pack, for: models.inUse(pack, in: project), of: project)) \(design(of: project)) \(team(of: project)) \(makesVariants(in: project))"
    }
}
