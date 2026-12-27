#if DEBUG
import Foundation

/// A project with something of every kind in it, and the zip of it for CI to open.
enum DemoZip {
    static func prepare(in app: AppModel) async throws {
        guard let document = app.document, let parameter = document.parameters.first else { throw AppError.noExample }
        _ = document.set([parameter.name: "77"])
        document.note { $0.instructions = "It stands on a shelf 90 mm deep, so keep it shallow." }
        document.say(ChatEntry(role: .person, text: "Make it wider"))
        document.say(ChatEntry(role: .assistant, text: "It is 77 mm wide now."))
        try await app.add(ContextItem(name: "Shelf sizes.txt", isPicture: false), Data("The shelf is 90 mm deep.".utf8), to: document.id)
        // What a model was told in a turn that is not over: the person's list of projects, of which one is this.
        let told = "Their projects:\n\(document.id) \(document.project.name) (pinned)\n\(UUID()) Lamp for “Ada” \"\\new\"\nMake it wider"
        let record: JSONValue = ["members": [["id": 0, "messages": [["role": "user", "content": .string(told)]]], ["id": 1, "messages": []]]]
        _ = await app.store.keep(picture: Data("A picture".utf8), of: document.id)
        try JSONEncoder().encode(record).write(to: await app.store.folder(document.id).appending(path: "\(ProjectStore.agents)/team.json"))
    }

    /// The same way as the page makes it, and out of the way of the page's own.
    static func check(in app: AppModel) async throws {
        guard let id = app.document?.id else { throw AppError.noExample }
        let zip = try await app.debugZip(of: id)
        print("zip: \(zip.rows.dropLast(2).map { "\($0.title): \($0.value)" }.joined(separator: "; "))") // lint: allow read by CI
        let place = URL.documentsDirectory.appending(path: "debug.zip")
        if FileManager.default.fileExists(atPath: place.path(percentEncoded: false)) { try FileManager.default.removeItem(at: place) }
        try FileManager.default.copyItem(at: zip.url, to: place)
    }
}
#endif
