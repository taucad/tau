import Foundation
import RevZeroCore
import os

/// Projects on this device: one folder each, holding `project.json`, its pictures and the model's files.
/// Most models are one file, `main.scad`. An assembly starts in a `.usda` file and has one more for each kind of part.
///
/// Finished geometry is not here. The engine keeps it for every project together (`EngineHost`).
actor ProjectStore {
    private let root: URL
    private let log = Logger(subsystem: "com.taucad.revzero", category: "store")

    init(root: URL = .documentsDirectory.appending(path: "Projects", directoryHint: .isDirectory)) {
        self.root = root
    }

    nonisolated func thumbnail(of id: UUID) -> URL { root.appending(path: "\(id.uuidString)/thumbnail.png") }
    /// The model from every side (`Turntable`).
    nonisolated func turntable(of id: UUID) -> URL { root.appending(path: "\(id.uuidString)/turntable.plist") }
    /// The same, as large as a tile on the page of projects.
    nonisolated func tile(of id: UUID) -> URL { root.appending(path: "\(id.uuidString)/tile.plist") }

    /// The history of the model is in this folder of a project. Its name keeps it out of `files`.
    static let scene = ".scene"
    nonisolated func scene(of id: UUID) -> URL { root.appending(path: "\(id.uuidString)/\(Self.scene)", directoryHint: .isDirectory) }

    /// Whether the turning pictures show the model as it is now. That for a tile is written last.
    nonisolated func isPictured(_ project: Project) -> Bool {
        let attributes = try? FileManager.default.attributesOfItem(atPath: tile(of: project.id).path(percentEncoded: false))
        return (attributes?[.modificationDate] as? Date).map { $0 >= project.updatedAt } ?? false
    }

    func all() -> [Project] {
        let folders = (try? FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)) ?? []
        return folders.compactMap { folder in
            let file = folder.appending(path: "project.json")
            do {
                return try JSONDecoder.project.decode(Project.self, from: Data(contentsOf: file))
            } catch {
                // Left where it is: an unreadable project is evidence, not rubbish.
                log.error("Skipped \(folder.lastPathComponent, privacy: .public): \(error, privacy: .public)")
                return nil
            }
        }
        .sorted { $0.updatedAt > $1.updatedAt }
    }

    /// The model's files: the one it starts in and those it may use.
    func files(of project: Project) throws -> [ProjectFile] {
        let files = try Self.modelFiles(in: folder(project.id))
        // Opened without its text, the model would be saved as an empty one.
        guard let start = files.first(where: { $0.path == project.start })?.bytes, String(data: start, encoding: .utf8) != nil
        else { throw CocoaError(.fileReadCorruptFile) }
        return files
    }

    /// Those in a project's folder that are not the app's own.
    static func modelFiles(in folder: URL) throws -> [ProjectFile] {
        // The list comes back with links resolved, so the folder's own path must be too.
        let root = folder.resolvingSymlinksInPath().path(percentEncoded: false)
        let found = FileManager.default.enumerator(at: folder, includingPropertiesForKeys: [.isRegularFileKey])
        return try (found?.compactMap { $0 as? URL } ?? []).compactMap { url in
            guard try url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else { return nil }
            let path = String(url.resolvingSymlinksInPath().path(percentEncoded: false).dropFirst(root.count).drop { $0 == "/" })
            guard !["project.json", "thumbnail.png", "turntable.plist", "tile.plist"].contains(path), !path.hasPrefix("\(ContextItem.folder)/"), !path.hasPrefix(".") else { return nil }
            return ProjectFile(path: path, bytes: try Data(contentsOf: url))
        }
    }

    /// Start a project from a folder of files.
    func add(_ project: Project, from folder: URL) throws {
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        try FileManager.default.copyItem(at: folder, to: self.folder(project.id))
        try write(project)
    }

    /// Start a project from files that came from elsewhere. Their paths come from `VersionReader`, so they stay in the
    /// project's folder.
    func add(_ project: Project, _ files: [ProjectFile]) throws {
        let folder = folder(project.id)
        do {
            for file in files {
                let place = folder.appending(path: file.path)
                try FileManager.default.createDirectory(at: place.deletingLastPathComponent(), withIntermediateDirectories: true)
                try file.bytes?.write(to: place)
            }
            try write(project)
        } catch {
            // Half a project is none.
            try? FileManager.default.removeItem(at: folder)
            throw error
        }
    }

    /// Write what changed. The paths come from `modelPath`, so they stay in the project's folder.
    ///
    /// Files go first, the project that names them next and deletions last, so stopping in between leaves a
    /// file too many and never one too few.
    func save(_ project: Project, writing files: [String: String], removing gone: [String]) throws {
        let folder = folder(project.id)
        for (path, text) in files {
            let file = folder.appending(path: path)
            try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data(text.utf8).write(to: file, options: .atomic)
        }
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try write(project)
        for path in gone {
            let file = folder.appending(path: path)
            if FileManager.default.fileExists(atPath: file.path(percentEncoded: false)) { try FileManager.default.removeItem(at: file) }
        }
    }

    private func write(_ project: Project) throws {
        try JSONEncoder.project.encode(project).write(to: folder(project.id).appending(path: "project.json"), options: .atomic)
    }

    func saveThumbnail(_ png: Data, of id: UUID) throws {
        try png.write(to: thumbnail(of: id), options: .atomic)
    }

    func saveTurntable(_ pictures: [Data], for place: Turntable.Place, of id: UUID) throws {
        try Turntable.pack(pictures).write(to: place == .row ? turntable(of: id) : tile(of: id), options: .atomic)
    }

    // MARK: - What the assistant gets with every request

    func add(_ item: ContextItem, _ data: Data, to id: UUID) throws {
        let file = place(of: item, in: id)
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: file, options: .atomic)
    }

    func remove(_ item: ContextItem, from id: UUID) { try? FileManager.default.removeItem(at: place(of: item, in: id)) }

    /// In the form it is sent. One that cannot be read is left out.
    func blocks(of project: Project) -> [JSONValue] {
        (project.context ?? []).flatMap { item in
            do {
                return item.blocks(try Data(contentsOf: place(of: item, in: project.id)))
            } catch {
                log.error("Left out \(item.file, privacy: .public): \(error, privacy: .public)")
                return []
            }
        }
    }

    private func place(of item: ContextItem, in id: UUID) -> URL { folder(id).appending(path: "\(ContextItem.folder)/\(item.file)") }

    func delete(_ id: UUID) throws {
        try FileManager.default.removeItem(at: folder(id))
    }

    func folder(_ id: UUID) -> URL { root.appending(path: id.uuidString, directoryHint: .isDirectory) }
}

nonisolated extension JSONEncoder {
    /// Sorted and indented, so the same project is the same bytes and a later Git diff reads well.
    static var project: JSONEncoder {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .prettyPrinted, .withoutEscapingSlashes]
        encoder.dateEncodingStrategy = .iso8601
        return encoder
    }
}

nonisolated extension JSONDecoder {
    static var project: JSONDecoder {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return decoder
    }
}
