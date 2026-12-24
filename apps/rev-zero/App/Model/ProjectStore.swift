import Foundation
import RevZeroCore
import os

/// Projects on this device: one folder each, holding `project.json`, a thumbnail and the model's files.
/// Most models are one file, `main.scad`. An assembly has more.
///
/// Finished geometry is not here. The engine keeps it for every project together (`EngineHost`).
actor ProjectStore {
    private let root: URL
    private let log = Logger(subsystem: "com.taucad.revzero", category: "store")

    init(root: URL = .documentsDirectory.appending(path: "Projects", directoryHint: .isDirectory)) {
        self.root = root
    }

    nonisolated func thumbnail(of id: UUID) -> URL { root.appending(path: "\(id.uuidString)/thumbnail.png") }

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

    func source(of project: Project) throws -> String {
        try String(contentsOf: folder(project.id).appending(path: project.start), encoding: .utf8)
    }

    /// The model's other files, which the one it starts in may use.
    func files(of project: Project) throws -> [ProjectFile] {
        let folder = folder(project.id)
        // The list comes back with links resolved, so the folder's own path must be too.
        let root = folder.resolvingSymlinksInPath().path(percentEncoded: false)
        let found = FileManager.default.enumerator(at: folder, includingPropertiesForKeys: [.isRegularFileKey])
        return try (found?.compactMap { $0 as? URL } ?? []).compactMap { url in
            guard try url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else { return nil }
            let path = String(url.resolvingSymlinksInPath().path(percentEncoded: false).dropFirst(root.count).drop { $0 == "/" })
            guard ![project.start, "project.json", "thumbnail.png"].contains(path) else { return nil }
            return ProjectFile(path: path, bytes: try Data(contentsOf: url))
        }
    }

    /// Start a project from a folder of files.
    func add(_ project: Project, from folder: URL) throws {
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        try FileManager.default.copyItem(at: folder, to: self.folder(project.id))
        try write(project)
    }

    func save(_ project: Project, source: String) throws {
        let folder = folder(project.id)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try Data(source.utf8).write(to: folder.appending(path: project.start), options: .atomic)
        try write(project)
    }

    private func write(_ project: Project) throws {
        try JSONEncoder.project.encode(project).write(to: folder(project.id).appending(path: "project.json"), options: .atomic)
    }

    func saveThumbnail(_ png: Data, of id: UUID) throws {
        try png.write(to: thumbnail(of: id), options: .atomic)
    }

    func delete(_ id: UUID) throws {
        try FileManager.default.removeItem(at: folder(id))
    }

    private func folder(_ id: UUID) -> URL { root.appending(path: id.uuidString, directoryHint: .isDirectory) }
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
