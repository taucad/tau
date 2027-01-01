#if DEBUG
import Foundation

/// A project as the app saved it before `ProjectParts`, opened and saved by this version.
enum DemoBefore {
    /// Word for word what such a version wrote.
    private static func record(_ id: UUID) -> String {
        """
        {
          "chat" : [
            {
              "id" : "5B0E0C0A-6D3C-4B57-9C5B-0B7A4B1C2D3E",
              "role" : "person",
              "text" : "Make it wider"
            },
            {
              "author" : "claude-opus-5-6",
              "id" : "6B0E0C0A-6D3C-4B57-9C5B-0B7A4B1C2D3E",
              "role" : "assistant",
              "text" : "It is 77 mm now."
            }
          ],
          "createdAt" : "2026-12-24T10:00:00Z",
          "id" : "\(id.uuidString)",
          "instructions" : "It stands on a shelf.",
          "name" : "\(name)",
          "overrides" : {
            "width" : "77"
          },
          "pinned" : true,
          "updatedAt" : "2026-12-25T10:00:00Z"
        }
        """
    }

    private static let name = "Old cup"

    static func run(in app: AppModel) async throws {
        for project in app.projects where project.name == name { await app.delete(project) }
        let id = UUID()
        let folder = app.store.folder(id)
        func write(_ text: String, _ path: String) throws { try ProjectParts.write(Data(text.utf8), to: folder.appending(path: path)) }
        try write("width = 60; // [40:100]\ncube([width, 40, 20]);\n", "main.scad")
        try write(record(id), ProjectParts.former)
        // The app was stopped while it took the project apart, and the person had changed it by then.
        try write("{\"activeGroup\":\"default\",\"groups\":{\"default\":{\"values\":{\"width\":50}}}}", ".tau/parameters/main.scad.json")
        try write("[]", "\(ProjectParts.own)/conversation.json")

        await app.reload()
        guard let before = app.project(id) else { throw AppError.noExample }
        say("opened: \(before.name), \(before.overrides["width"] ?? "as written"), \(before.chat.count) said, pinned \(before.isPinned), \(before.instructions ?? "")")
        try await app.open(before)
        await app.document?.settled()
        await app.document?.saveNow()
        let files = (FileManager.default.enumerator(atPath: folder.path(percentEncoded: false))?.compactMap { $0 as? String } ?? [])
            // The history of the model has a folder of its own, and the debug zip says what is in it.
            .filter { $0.contains(".") && !$0.hasPrefix(ProjectStore.scene) && !$0.hasPrefix(".git") && !$0.hasSuffix(".plist") && !$0.hasSuffix(".png") && ![ProjectParts.own, ".tau", ".tau/parameters"].contains($0) }
        say("files: \(files.sorted().joined(separator: " "))")
        let written = try String(contentsOf: folder.appending(path: ProjectParts.record), encoding: .utf8)
        // Since D812 the person's messages are numbered, and nothing else of it changed.
        var again = try ProjectParts.read(folder)
        let isCounted = again.said == 1 && again.chat.map(\.number) == [1, nil]
        again.said = nil
        for place in again.chat.indices { again.chat[place].number = nil }
        say("read again: \(isCounted && again == before), the record names nothing: \(!written.contains(name) && !written.contains("wider"))")

        // The same folder as a version after this one might write it.
        let newer = URL.temporaryDirectory.appending(path: "Newer")
        try ProjectParts.write(Data(written.replacing(/"form" : \d+/, with: "\"form\" : 1000").utf8), to: newer.appending(path: ProjectParts.record))
        do {
            _ = try ProjectParts.read(newer)
            say("newer: opened")
        } catch PartsError.newer {
            say("newer: left as it is")
        }
        _ = await app.go(to: .parameters)
        try await Task.sleep(for: .seconds(1))
        print("demo ready: project-before") // lint: allow read by CI
    }

    private static func say(_ words: String) { print("before: \(words)") } // lint: allow read by CI
}
#endif
