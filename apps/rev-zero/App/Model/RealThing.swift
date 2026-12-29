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

    var picture: URL? {
        let picture = Self.folder?.appending(path: "pictures/\(id).png")
        return picture.flatMap { FileManager.default.fileExists(atPath: $0.path(percentEncoded: false)) ? $0 : nil }
    }

    /// Where it starts in a project that has the texts `there`, and the files to copy for that, or nothing if one is missing.
    ///
    /// They keep to a folder of their own, so that they meet no file of the person's. One that is there already is taken as
    /// it is, also when the person has changed it. Beside files of another version of the app they get the next folder.
    @concurrent func copies(for there: [String: String]) async -> (path: String, files: [ProjectFile])? {
        guard let folder = Self.folder else { return nil }
        let own = try? ([entry] + files).map { ($0, try String(contentsOf: folder.appending(path: $0), encoding: .utf8)) }
        guard let own else { return nil }
        for number in 1..<20 {
            let place = number == 1 ? "things" : "things-\(number)"
            if there["\(place)/\(entry)"] != nil { return ("\(place)/\(entry)", []) }
            guard own.allSatisfy({ path, text in there["\(place)/\(path)", default: text] == text }) else { continue }
            return ("\(place)/\(entry)", own.map { ProjectFile(path: "\(place)/\($0.0)", bytes: Data($0.1.utf8)) })
        }
        return nil
    }
}
