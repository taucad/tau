#if DEBUG
import RevZeroCore
import SwiftUI

/// The projects of another device before they are downloaded: their names, and the pictures that it has sent. Tau Cloud is
/// a list here, because nobody is signed in in the simulator.
enum DemoPreviews {
    static let views: Set<String> = ["projects-elsewhere", "projects-elsewhere-list"]

    /// What Tau Cloud has of each project, by its name there.
    private actor Shelf: PreviewPlace {
        private(set) var kept: [String: Data] = [:]
        private(set) var asked = 0
        /// The names on the other device, by those here.
        private var others: [String: String] = [:]

        func rename(_ names: [String: String]) { others = names }

        func preview(of project: String) async throws -> Data? {
            asked += 1
            return kept[others[project] ?? project]
        }

        func keep(_ webp: Data, of project: String, replaces: Bool) async throws {
            guard replaces || kept[project] == nil else { return }
            kept[project] = webp
        }
    }

    /// The projects are made and drawn here, and their pictures go to the cloud. Then they are gone from this device, and the
    /// cloud lists them as those of another one.
    static func run(_ view: String, in app: AppModel) async throws {
        let shelf = Shelf()
        app.previewPlace = shelf
        await app.close()
        await app.pictured()
        // Views before this one may have left others, which stay as they are.
        let made = app.projects.filter { project in Example.all.contains { $0.name == project.name } }
        for project in made { await app.note(project.id) { $0.cloudAccount = "one" } }
        await app.pretend(try made.map { try listed($0.name, as: TauPlace.id(of: $0)) }, of: "one")
        print("previews: sent \(await shelf.kept.count) of \(made.count)") // lint: allow read by CI

        for project in made { try await app.store.delete(project.id) }
        var names: [String: String] = [:]
        var there: [CloudProject] = []
        for (place, project) in made.enumerated() {
            let name = TauPlace.id(of: UUID())
            names[name] = TauPlace.id(of: project)
            there.append(try listed(project.name, as: name, hoursAgo: place + 1))
        }
        await shelf.rename(names)
        await app.pretend(there, of: "one")
        let came = there.filter { app.elsewhere[$0.here] != nil && FileManager.default.fileExists(atPath: app.previews.picture(of: $0.here).path(percentEncoded: false)) }
        // Nothing is asked for again at once.
        await app.pretend(there, of: "one")
        print("previews: not here \(app.elsewhere.count), with a picture \(came.count), asked \(await shelf.asked)") // lint: allow read by CI
        _ = await app.go(to: .projects)
        app.showsProjects = true
        app.isDrawerOpen = view.hasSuffix("list")
        try await Task.sleep(for: .seconds(2))
        print("demo ready: \(view)") // lint: allow read by CI
    }

    private static func listed(_ name: String, as id: String, hoursAgo: Int = 0) throws -> CloudProject {
        let row: [String: JSONValue] = [
            "id": .string(id), "name": .string(name), "role": "owner", "cloudState": "active", "origin": "rev0", "canDeleteCloud": true,
            "updatedAt": .string(Date.now.addingTimeInterval(-3_600 * Double(hoursAgo)).formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))),
        ]
        return try JSONDecoder().decode(CloudProject.self, from: JSONEncoder().encode(row))
    }
}
#endif
