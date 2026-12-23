import Foundation
import os

/// Projects on this device: one folder each, holding `project.json`, `main.scad` and a thumbnail.
///
/// The engine's cache lives in Caches, where the system may delete it: losing it costs time, not work.
actor ProjectStore {
    private let root: URL
    private let caches: URL
    private let log = Logger(subsystem: "com.taucad.tau.revzero", category: "store")

    init(root: URL = .documentsDirectory.appending(path: "Projects", directoryHint: .isDirectory)) {
        self.root = root
        caches = .cachesDirectory.appending(path: "Geometry", directoryHint: .isDirectory)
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

    func source(of id: UUID) throws -> String {
        try String(contentsOf: folder(id).appending(path: "main.scad"), encoding: .utf8)
    }

    func save(_ project: Project, source: String) throws {
        let folder = folder(project.id)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try Data(source.utf8).write(to: folder.appending(path: "main.scad"), options: .atomic)
        try JSONEncoder.project.encode(project).write(to: folder.appending(path: "project.json"), options: .atomic)
    }

    func saveThumbnail(_ png: Data, of id: UUID) throws {
        try png.write(to: thumbnail(of: id), options: .atomic)
    }

    func delete(_ id: UUID) throws {
        try FileManager.default.removeItem(at: folder(id))
        try? FileManager.default.removeItem(at: cacheFile(id))
    }

    func geometryCache(of id: UUID) -> Data? { try? Data(contentsOf: cacheFile(id)) }

    func saveGeometryCache(_ data: Data, of id: UUID) {
        do {
            try FileManager.default.createDirectory(at: caches, withIntermediateDirectories: true)
            try data.write(to: cacheFile(id), options: .atomic)
        } catch {
            log.error("Geometry cache not saved: \(error, privacy: .public)")
        }
    }

    private func folder(_ id: UUID) -> URL { root.appending(path: id.uuidString, directoryHint: .isDirectory) }
    private func cacheFile(_ id: UUID) -> URL { caches.appending(path: "\(id.uuidString).cache") }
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
