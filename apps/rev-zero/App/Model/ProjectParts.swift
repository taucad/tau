import Foundation
import RevZeroCore

/// The files a project is saved in, beside the model's own.
///
/// `tau.json` and the values under `.tau/parameters` are Tau's own formats, and are the same on every device. The rest
/// belongs to this one and is in `.rev0`: the record, with dates and settings, and the conversation. Before that
/// everything was in `project.json`, and such a project is taken apart when it is next saved. The new place leaves that
/// name free, because a repository from elsewhere can have a file called that.
nonisolated struct ProjectParts {
    /// Where everything was before.
    static let former = "project.json"
    static let manifest = "tau.json"
    /// What is only for this device. No file of a model can be in it, because no name of one begins with a dot.
    static let own = ".rev0"
    static let record = "\(own)/project.json"
    private static let conversation = "\(own)/conversation.json"

    private let project: Project
    private let folder: URL
    /// The values as a file, and those no file of Tau's can hold.
    private let values: SharedValues
    /// Files of an earlier save that nothing names after this one.
    let leftovers: [String]

    /// Made before anything is written, because what is there now says what is kept and what goes.
    init(_ project: Project, in folder: URL) {
        self.project = project
        self.folder = folder
        let path = valuesPath(start: project.start)
        values = writeValues(values: project.overrideList, before: Self.bytes(folder.appending(path: path)))
        let start = Self.bytes(folder.appending(path: Self.manifest)).flatMap { readManifest(bytes: $0)?.start }
        let old = Self.bytes(folder.appending(path: Self.former)).flatMap { try? JSONDecoder.project.decode(Project.self, from: $0) }
        leftovers = (start.map { valuesPath(start: $0) }.filter { $0 != path }.map { [$0] } ?? [])
            // Only this project's own, not a file of the model that has the name.
            + (old?.id == project.id ? [Self.former] : [])
    }

    // MARK: - Reading

    static func read(_ folder: URL) throws -> Project {
        struct Form: Decodable { var form: UInt32 }
        let data = try contents(folder.appending(path: record))
        let form = try data.map { try JSONDecoder().decode(Form.self, from: $0).form }
        switch projectReading(form: form) {
        case .former: return try JSONDecoder.project.decode(Project.self, from: Data(contentsOf: folder.appending(path: former)))
        case .newer: throw PartsError.newer
        case .parts: break
        }
        guard let data else { throw PartsError.unreadable(record) }
        guard let manifest = readManifest(bytes: try Data(contentsOf: folder.appending(path: Self.manifest))) else { throw PartsError.unreadable(Self.manifest) }
        var kept = try JSONDecoder().decode([String: JSONValue].self, from: data)
        kept["name"] = .string(manifest.name)
        kept["chat"] = []
        var project = try JSONDecoder.project.decode(Project.self, from: JSONEncoder().encode(kept))
        project.start = manifest.start ?? Project.defaultEntry
        let path = valuesPath(start: project.start)
        if let file = try contents(folder.appending(path: path)) {
            guard let values = readValues(bytes: file) else { throw PartsError.unreadable(path) }
            // The record has only those that the file cannot hold.
            for value in values { project.overrides[value.name] = value.literal }
        }
        if let said = try contents(folder.appending(path: conversation)) { project.chat = try JSONDecoder.project.decode([ChatEntry].self, from: said) }
        return project
    }

    // MARK: - Writing

    /// The model's files and the leftovers are the store's to write and remove.
    func write(_ part: ProjectPart) throws {
        switch part {
        case .model, .leftovers: break
        case .values:
            let place = folder.appending(path: valuesPath(start: project.start))
            if let file = values.file { try Self.write(file, to: place) } else { try Self.remove(place) }
        case .manifest:
            let place = folder.appending(path: Self.manifest)
            try Self.write(writeManifest(name: project.name, start: project.start, before: Self.bytes(place)), to: place)
        case .conversation: try Self.write(JSONEncoder.project.encode(project.chat), to: folder.appending(path: Self.conversation))
        case .record: try Self.write(recorded(), to: folder.appending(path: Self.record))
        }
    }

    /// Everything about the project that has no file of its own, whatever is added to `Project`.
    private func recorded() throws -> Data {
        var rest = project
        (rest.entry, rest.chat) = (nil, [])
        rest.overrides = Dictionary(uniqueKeysWithValues: values.apart.map { ($0.name, $0.literal) })
        var kept = try JSONDecoder().decode([String: JSONValue].self, from: JSONEncoder.project.encode(rest))
        // They have files of their own.
        (kept["name"], kept["chat"]) = (nil, nil)
        kept["form"] = .number(Double(projectForm()))
        return try JSONEncoder.project.encode(kept)
    }

    /// A file that would be the same is left alone.
    static func write(_ data: Data, to file: URL) throws {
        guard bytes(file) != data else { return }
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: file, options: .atomic)
    }

    static func remove(_ file: URL) throws {
        if exists(file) { try FileManager.default.removeItem(at: file) }
    }

    private static func exists(_ file: URL) -> Bool { FileManager.default.fileExists(atPath: file.path(percentEncoded: false)) }

    private static func bytes(_ file: URL) -> Data? { try? Data(contentsOf: file) }

    /// `nil` only when there is no such file. One that is there and cannot be read is an error, or the next save would
    /// write over it.
    private static func contents(_ file: URL) throws -> Data? { exists(file) ? try Data(contentsOf: file) : nil }
}

nonisolated enum PartsError: LocalizedError {
    case newer, unreadable(String)

    var errorDescription: String? {
        switch self {
        case .newer: "This project was saved by a newer version of Rev0. Update the app to open it."
        case .unreadable(let file): "A file of this project cannot be read: \(file)."
        }
    }
}
