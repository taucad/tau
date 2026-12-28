import Foundation
import RevZeroCore
import UIKit

/// A project as a zip, to look into a fault with the same model, values and record of the agents' work.
///
/// It is the project's own folder and `about.json`. The account is not in that folder: it is in the keychain. Only the
/// agents' messages can name other projects, and those names are taken out.
nonisolated struct DebugZip: Sendable {
    /// One kind of thing that is in it, as the person is told before it is shared.
    struct Row: Hashable, Identifiable, Sendable {
        var title: String
        var value: String
        var id: String { title }
    }

    var url: URL
    var bytes: Int
    var rows: [Row]

    /// What the project's folder does not say.
    struct About: Codable, Sendable {
        var project: UUID
        var name: String
        var start: String
        /// Every parameter as it was in force. Missing when the project was not open; its changed values are in `project.json`.
        var values: [String: String]?
        /// Why the newest text did not build.
        var failure: String?
        var team: String
        var app: String
        var instructions: Int
        var service: String
        var device: String
        var system: String
        /// In bytes. How much detail and how many finished parts are kept follows from it.
        var memory: UInt64
        var madeAt: Date
    }

    private static let place = URL.temporaryDirectory.appending(path: "Debug", directoryHint: .isDirectory)

    /// The one made before goes, so there is never more than one.
    @concurrent static func make(_ about: About, from store: ProjectStore) async throws -> DebugZip {
        let files = FileManager.default
        if files.fileExists(atPath: place.path(percentEncoded: false)) { try files.removeItem(at: place) }
        let name = "\(ExportedFile.safe(about.name)) debug"
        let folder = place.appending(path: name, directoryHint: .isDirectory)
        let project = folder.appending(path: "project", directoryHint: .isDirectory)
        try files.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? files.removeItem(at: folder) }

        try await store.copy(about.project, to: project)
        try forgetOthers(in: project, but: about.project)
        try JSONEncoder.project.encode(about).write(to: folder.appending(path: "about.json"))
        let contents = try rows(of: project, about)

        let url = place.appending(path: "\(name).zip")
        try zip(folder, to: url)
        return DebugZip(url: url, bytes: try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0, rows: contents)
    }

    /// The assistant is told the person's list of projects, a line of id and name for each, and a turn that is not over
    /// keeps what its model was told.
    private static func forgetOthers(in project: URL, but own: UUID) throws {
        let agents = project.appending(path: ProjectStore.agents)
        // Without agents there is no folder of them.
        let found = (try? FileManager.default.contentsOfDirectory(at: agents, includingPropertiesForKeys: nil)) ?? []
        for file in found where file.pathExtension == "json" {
            // The text is still JSON here: a name ends at an escaped line break or at the end of the string.
            let line = /([0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}) (?:[^"\\]|\\[^n])*/
            let text = try String(contentsOf: file, encoding: .utf8)
            let kept = text.replacing(line) { $0.output.1 == own.uuidString ? String($0.output.0) : "(another project)" }
            try Data(kept.utf8).write(to: file)
        }
    }

    /// Counted in the copy, so it says what is there.
    private static func rows(of folder: URL, _ about: About) throws -> [Row] {
        struct Members: Decodable {
            struct Member: Decodable { var id: UInt32 }
            var members: [Member]
        }
        func names(_ path: String) -> [String] { (try? FileManager.default.contentsOfDirectory(atPath: folder.appending(path: path).path(percentEncoded: false))) ?? [] }
        let project = try JSONDecoder.project.decode(Project.self, from: Data(contentsOf: folder.appending(path: "project.json")))
        let team = try? JSONDecoder().decode(Members.self, from: Data(contentsOf: folder.appending(path: "\(ProjectStore.agents)/team.json")))
        let model = try ProjectStore.modelFiles(in: folder)
        let counts = [
            ("Model files", model.count),
            ("Parameters you changed", project.overrides.count),
            // What Undo can bring back is in there too.
            ("Earlier and present versions of its files", names("\(ProjectStore.scene)/contents").count),
            ("Messages in the conversation", project.chat.count),
            // The first is the conversation itself.
            ("Sessions, with their work", team?.members.count { $0.id != 0 } ?? 0),
            ("Pictures the assistant saw", names("\(ProjectStore.agents)/pictures").count),
            ("Context you added", names(ContextItem.folder).count),
        ]
        var rows = counts.filter { $0.1 > 0 }.map { Row(title: $0.0, value: "\($0.1)") }
        if project.instructions?.isEmpty == false { rows.append(Row(title: "Instructions", value: "For this project")) }
        return rows + [Row(title: "Device", value: "\(about.device), \(about.system)"), Row(title: "Rev0", value: about.app)]
    }

    // NATIVE: the system zips a folder that is read for an upload. The zip is gone once the closure ends.
    private static func zip(_ folder: URL, to url: URL) throws {
        var fault: NSError?
        var copied = Result<Void, any Error>.failure(CocoaError(.fileWriteUnknown))
        NSFileCoordinator().coordinate(readingItemAt: folder, options: .forUploading, error: &fault) { made in
            copied = Result { try FileManager.default.copyItem(at: made, to: url) }
        }
        if let fault { throw fault }
        try copied.get()
    }
}

extension ProjectStore {
    /// The whole folder but the turning pictures, which are large and can be drawn again. Nothing is saved meanwhile.
    func copy(_ id: UUID, to place: URL) throws {
        try FileManager.default.copyItem(at: folder(id), to: place)
        for pictures in [turntable(of: id), tile(of: id)] {
            let copy = place.appending(path: pictures.lastPathComponent)
            if FileManager.default.fileExists(atPath: copy.path(percentEncoded: false)) { try FileManager.default.removeItem(at: copy) }
        }
    }
}

extension AppModel {
    /// A project as it is now, on the screen, behind it or closed.
    func debugZip(of id: UUID) async throws -> DebugZip {
        // The last change may still wait to be written.
        let document = session(of: id)?.document
        await document?.saveNow()
        guard let project = project(id) else { throw CocoaError(.fileNoSuchFile) }
        let device = UIDevice.current
        let about = DebugZip.About(
            project: id, name: project.name, start: project.start,
            values: document.map { open in Dictionary(open.parameters.map { ($0.name, open.literal(of: $0)) }) { first, _ in first } },
            failure: document?.failure, team: (project.team ?? usualTeam).rawValue, app: AboutPage.version,
            instructions: content.pack.version, service: "\(TauService.current)",
            device: Report.model, system: "\(device.systemName) \(device.systemVersion)",
            memory: ProcessInfo.processInfo.physicalMemory, madeAt: .now
        )
        return try await DebugZip.make(about, from: store)
    }
}
