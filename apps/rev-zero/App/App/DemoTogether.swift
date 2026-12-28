#if DEBUG
import Foundation

/// Several projects at work at the same time, with their models' answers written down here, because nobody is signed in
/// in the simulator.
enum DemoTogether {
    static let views: Set<String> = ["together", "projects-working", "projects-working-list"]
    /// Deleted before each view, like the other projects of the demo.
    static let names = ["Pencil stand", "Shelf tidy", "Plant pot"]
    private static let heights = ["100", "120", "90"]

    /// What the assistant of each project answers, in order. The last words are said again when the app's own check asks
    /// once more.
    private static var script: [String: [Reply]] = [:]
    /// Projects whose model does not answer yet.
    private static var held: Set<String> = []

    static func nextReply(in project: String?) async throws -> Reply? {
        guard let project, script[project] != nil else { return nil }
        while held.contains(project) { try await Task.sleep(for: .milliseconds(50)) }
        guard let replies = script[project], let next = replies.first else { return nil }
        if replies.count > 1 { script[project]?.removeFirst() }
        return next
    }

    static func run(_ view: String, in app: AppModel) async throws {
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
        app.followSettings(ids[0])
        let isBack = !app.models.isPrivate(app.content.pack, in: app.project(ids[0]))
        print("together: kept on the device: \(kept == [ids[0]]), as in the settings again: \(isBack)") // lint: allow read by CI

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

    /// Wait until a project off the screen is done and put away.
    private static func rest(_ project: UUID, in app: AppModel) async throws {
        for _ in 0..<600 where app.session(of: project)?.document != nil { try await Task.sleep(for: .milliseconds(50)) }
    }
}
#endif
