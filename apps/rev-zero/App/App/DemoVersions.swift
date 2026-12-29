#if DEBUG
import Foundation
import RevZeroCore

/// A project whose versions are recorded by themselves. `screens.sh` reads them with Git afterwards.
enum DemoVersions {
    static func run(in app: AppModel) async throws {
        let name = "Recorded"
        for project in app.projects where project.name == name { await app.delete(project) }
        try await app.create(named: name)
        guard let document = app.document else { throw AppError.noExample }
        let folder = app.store.folder(document.id).path(percentEncoded: false)
        func newest() throws -> String? { try Versions(folder: folder).newest() }

        document.write("width = 60; // [40:100]\ncube([width, 40, 20]);\n")
        document.say(ChatEntry(role: .person, text: "Nobody else reads this"))
        try await Task.sleep(for: .seconds(5))
        let first = try newest()
        guard let width = document.parameters.first else { throw AppError.noExample }
        for step in 61...80 { document.set(width, to: "\(step)", gesture: "drag") }
        try await Task.sleep(for: .seconds(5))
        let held = try newest()
        document.endGesture()
        try await Task.sleep(for: .seconds(5))
        let released = try newest()
        say("recorded \(first != nil), while held \(held != first), after it \(released != first)")
        // Nothing waits when the project closes.
        app.rename(document, to: "\(name) twice")
        await app.close()
        await app.pictured()
        say("on closing \(try newest() != released)")
        // The next run finds it by its name.
        try await app.open(app.projects.first { $0.id == document.id } ?? document.project)
        if let document = app.document { app.rename(document, to: name) }
        await app.document?.saveNow()
        let copy = URL.documentsDirectory.appending(path: "versions")
        if FileManager.default.fileExists(atPath: copy.path(percentEncoded: false)) { try FileManager.default.removeItem(at: copy) }
        try await app.store.copy(document.id, to: copy, without: [ProjectStore.scene])
        _ = await app.go(to: .parameters)
        print("demo ready: project-versions") // lint: allow read by CI
    }

    /// Another device made the model lower where this one made it longer in the same line, so the person has a choice.
    static func ask(in app: AppModel) async throws {
        let name = "Changed twice"
        for project in app.projects where project.name == name { await app.delete(project) }
        try await app.create(named: name)
        guard let document = app.document else { throw AppError.noExample }
        document.write("difference() {\n  cube([60, 40, 30]);\n  translate([4, 4, 4]) cube([52, 32, 30]);\n}\n")
        await document.saveNow()
        await document.keeper.record()
        let files = FileManager.default
        let here = app.store.folder(document.id)
        let there = files.temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .isDirectory)
        try await app.store.copy(document.id, to: there, without: [ProjectStore.scene])
        try Data(document.source.replacing("[60, 40, 30]", with: "[60, 40, 12]").utf8).write(to: there.appending(path: "main.scad"))
        let other = try Versions(folder: there.path(percentEncoded: false))
        guard let prepared = try other.prepare(author: .nobody, now: 1_800_000_000, answers: nil) else { throw AppError.noExample }
        let version = try other.finish(commit: prepared.content)
        document.write(document.source.replacing("[60, 40, 30]", with: "[90, 40, 30]"))
        await document.saveNow()
        await document.keeper.record()
        // As if it had been fetched.
        for path in try files.subpathsOfDirectory(atPath: there.appending(path: ".git/objects").path(percentEncoded: false)) {
            let (from, to) = (there.appending(path: ".git/objects/\(path)"), here.appending(path: ".git/objects/\(path)"))
            if !files.fileExists(atPath: to.path(percentEncoded: false)) { try files.copyItem(at: from, to: to) }
        }
        let cloud = here.appending(path: ".git/refs/remotes/cloud")
        try files.createDirectory(at: cloud, withIntermediateDirectories: true)
        try Data("\(version)\n".utf8).write(to: cloud.appending(path: "main"))
        document.keeper.use(Told(newest: version))
        await document.keeper.look()
        await document.settled()
        say("asked \(document.keeper.question != nil), shows the other device's \(document.source.contains("[60, 40, 12]"))")
        // The pictures take a moment.
        try await Task.sleep(for: .seconds(6))
        print("demo ready: project-question") // lint: allow read by CI
    }

    /// A place that takes everything.
    struct Taker: VersionPlace {
        func ask(_ service: GitService, _ body: Data?) async throws -> Data? {
            service == .receive ? Data("000eunpack ok\n0017ok refs/heads/main\n0000".utf8) : nil
        }
    }

    /// Others changed the repository that a project came from: first something else, and then the same as here.
    static func bring(in app: AppModel) async throws {
        let name = "Brought in"
        for project in app.projects where project.name == name { await app.delete(project) }
        try await app.create(named: name)
        guard let document = app.document else { throw AppError.noExample }
        func model(_ width: Int, _ height: Int, _ hole: Int) -> String {
            "width = \(width);\nheight = \(height);\nhole = \(hole);\ndifference() {\n  cube([width, 40, height]);\n  translate([width / 2, 20, -1]) cylinder(d = hole, h = height + 2);\n}\n"
        }
        func found(_ text: String) -> Found { Found(files: [ProjectFile(path: document.project.start, bytes: Data(text.utf8))], start: document.project.start) }
        // Here it is wider, and there it is higher.
        document.write(model(90, 20, 10))
        let first = Elsewhere(before: found(model(60, 20, 10)), now: found(model(60, 35, 10)), sent: nil)
        await document.saveNow()
        let isAsked = try await app.bring(first, into: document.id)
        say("brought in \(document.source == model(90, 35, 10)), asked \(isAsked)")
        // Now both changed the hole, and what is on the disk is what is on the screen.
        document.write(model(90, 35, 16))
        await document.saveNow()
        let asks = try await app.bring(Elsewhere(before: found(model(60, 35, 10)), now: found(model(60, 35, 30)), sent: nil), into: document.id)
        let files = try await app.store.files(of: document.project)
        let isSaved = files.contains { $0.bytes == Data(model(90, 35, 30).utf8) }
        say("brought in again \(document.source == model(90, 35, 30)), saved \(isSaved), asked \(asks)")
        await document.settled()
        // The pictures take a moment.
        try await Task.sleep(for: .seconds(6))
        print("demo ready: project-brought") // lint: allow read by CI
    }

    /// A place that has one version and takes no other.
    private struct Told: VersionPlace {
        let newest: String

        func ask(_ service: GitService, _ body: Data?) async throws -> Data? {
            guard service == .upload else { throw PlaceError.notAllowed("") }
            let line = "\(newest) refs/heads/main\n"
            return Data((String(format: "%04x", line.utf8.count + 4) + line + "0000").utf8)
        }
    }

    private static func say(_ words: String) { print("versions: \(words)") } // lint: allow read by CI
}
#endif
