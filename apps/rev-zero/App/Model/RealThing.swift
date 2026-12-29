import Foundation
import RevZeroCore

/// Something real that comes with the app at its own size and weight, in `content/things`: a phone to try in its case, a
/// coin to see how large a model is.
///
/// Its measures are published ones, and `sources` says where. `core/examples/things.rs` builds each and compares.
nonisolated struct RealThing: Identifiable, Hashable, Codable, Sendable {
    let id: String
    let name: String
    /// What it is, in a few words.
    let detail: String
    /// The file it starts in, and the others, inside `content/things`.
    let entry: String
    let files: [String]
    /// The published size in millimetres, along X, Y and Z.
    let size: [Double]
    /// What stands out further than that, such as buttons.
    let over: [Double]
    let grams: Double
    let sources: [URL]

    struct Group: Identifiable, Codable, Sendable {
        let name: String
        let things: [RealThing]
        var id: String { name }
    }

    private static let folder = Bundle.main.url(forResource: "things", withExtension: nil)

    static let groups: [Group] = {
        guard let list = folder?.appending(path: "things.json"), let data = try? Data(contentsOf: list) else { return [] }
        return (try? JSONDecoder().decode([Group].self, from: data)) ?? []
    }()
    static let all = groups.flatMap(\.things)
    static func with(id: String) -> RealThing? { all.first { $0.id == id } }

    /// All of them in one line, for the assistant.
    static let brief = all.map { "\($0.id) (\($0.name.lowercased()), \($0.size.map(Literal.format).joined(separator: " × ")) mm)" }.joined(separator: ", ")

    /// Where it starts in a project. They keep to a folder of their own, so that they meet no file of the person's.
    var path: String { "things/\(entry)" }
    var picture: URL? {
        let picture = Self.folder?.appending(path: "pictures/\(id).png")
        return picture.flatMap { FileManager.default.fileExists(atPath: $0.path(percentEncoded: false)) ? $0 : nil }
    }

    /// As they are called in a project, or nothing if one is missing.
    @concurrent func files() async -> [ProjectFile]? {
        guard let folder = Self.folder else { return nil }
        return try? ([entry] + files).map { ProjectFile(path: "things/\($0)", bytes: try Data(contentsOf: folder.appending(path: $0))) }
    }
}
