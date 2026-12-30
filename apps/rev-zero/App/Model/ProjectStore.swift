import Foundation
import RevZeroCore
import os

/// Projects on this device: one folder each, holding the model's files, what is known about them and pictures.
/// Most models are one file, `main.scad`. An assembly starts in a `.usda` file and has one more for each kind of part.
///
/// `ProjectParts` says which file holds what.
///
/// Finished geometry is not here. The engine keeps it for every project together (`EngineHost`).
actor ProjectStore {
    let root: URL
    let log = Logger(subsystem: "com.taucad.revzero", category: "store")

    /// What the disk has not taken yet, by what it is.
    private var unwritten: [Saved: Unwritten] = [:]
    /// Those whose agents are in a file that could not be read. It is set aside before another is written.
    var unread: Set<UUID> = []

    init(root: URL = .documentsDirectory.appending(path: "Projects", directoryHint: .isDirectory)) {
        self.root = root
    }

    nonisolated func thumbnail(of id: UUID) -> URL { root.appending(path: "\(id.uuidString)/thumbnail.png") }
    /// The model from every side (`Turntable`).
    nonisolated func turntable(of id: UUID) -> URL { root.appending(path: "\(id.uuidString)/turntable.plist") }

    /// The history of the model is in this folder of a project. Its name keeps it out of `files`.
    static let scene = ".scene"
    nonisolated func scene(of id: UUID) -> URL { root.appending(path: "\(id.uuidString)/\(Self.scene)", directoryHint: .isDirectory) }

    /// Copy a project's folder. Its scene goes on writing meanwhile, so that is copied in the order it is written backwards:
    /// a step's files are there before the step, and one that is half written has another name.
    func copy(_ id: UUID, to place: URL, without left: Set<String>) throws {
        let files = FileManager.default
        func inside(_ folder: URL) throws -> [String] { try files.contentsOfDirectory(atPath: folder.path(percentEncoded: false)) }
        let folder = folder(id)
        try files.createDirectory(at: place, withIntermediateDirectories: true)
        for name in try inside(folder) where name != Self.scene && !left.contains(name) {
            try files.copyItem(at: folder.appending(path: name), to: place.appending(path: name))
        }
        if !left.contains(Self.scene) { try copyScene(of: id, to: place) }
    }

    /// Every picture that an agent took is one line of this file, which is only ever added to.
    private nonisolated func captures(of id: UUID) -> URL { scene(of: id).appending(path: "captures") }

    /// Write down a picture. It gets the next number, or none when it could not be written.
    func record(_ capture: Capture, of id: UUID) -> Int? {
        let place = captures(of: id)
        var kept = Data()
        do { kept = try Data(contentsOf: place) } catch CocoaError.fileReadNoSuchFile {} catch { return nil }
        var capture = capture
        capture.number = (Self.lines(kept).last?.number ?? 0) + 1
        guard var line = try? JSONEncoder.line.encode(capture) else { return nil }
        // The app may have ended in the middle of the last one.
        if let last = kept.last, last != UInt8(ascii: "\n") { line.insert(UInt8(ascii: "\n"), at: 0) }
        line.append(UInt8(ascii: "\n"))
        do {
            if kept.isEmpty { try line.write(to: place) } else {
                let file = try FileHandle(forWritingTo: place)
                defer { try? file.close() }
                try file.seekToEnd()
                try file.write(contentsOf: line)
            }
        } catch { return nil }
        return capture.number
    }

    /// The picture with this number.
    func capture(_ number: Int, of id: UUID) -> Capture? {
        (try? Data(contentsOf: captures(of: id))).flatMap { Self.lines($0).last { $0.number == number } }
    }

    private static func lines(_ data: Data) -> [Capture] {
        data.split(separator: UInt8(ascii: "\n")).compactMap { try? JSONDecoder().decode(Capture.self, from: $0) }
    }

    /// Copy only the scene of a project, into the folder `place`.
    func copyScene(of id: UUID, to place: URL) throws {
        let files = FileManager.default
        func inside(_ folder: URL) throws -> [String] { try files.contentsOfDirectory(atPath: folder.path(percentEncoded: false)) }
        let scene = scene(of: id)
        guard files.fileExists(atPath: scene.path(percentEncoded: false)) else { return }
        let contents = "contents"
        try files.createDirectory(at: place.appending(path: "\(Self.scene)/\(contents)"), withIntermediateDirectories: true)
        for name in try inside(scene) where name != contents && !name.hasSuffix(".part") {
            try files.copyItem(at: scene.appending(path: name), to: place.appending(path: "\(Self.scene)/\(name)"))
        }
        for name in try inside(scene.appending(path: contents)) where !name.hasSuffix(".part") {
            try files.copyItem(at: scene.appending(path: "\(contents)/\(name)"), to: place.appending(path: "\(Self.scene)/\(contents)/\(name)"))
        }
    }

    /// Whether the turning picture shows the model as it is now.
    nonisolated func isPictured(_ project: Project) -> Bool { isNew(turntable(of: project.id), for: project) }

    /// Whether the still picture does.
    nonisolated func isPhotographed(_ project: Project) -> Bool { isNew(thumbnail(of: project.id), for: project) }

    private nonisolated func isNew(_ file: URL, for project: Project) -> Bool {
        let attributes = try? FileManager.default.attributesOfItem(atPath: file.path(percentEncoded: false))
        return (attributes?[.modificationDate] as? Date).map { $0 >= project.updatedAt } ?? false
    }

    /// Large turning pictures that an earlier version drew for the pages, some megabytes for each model.
    func dropTiles() {
        for folder in (try? FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)) ?? [] {
            try? FileManager.default.removeItem(at: folder.appending(path: "tile.plist"))
        }
        try? FileManager.default.removeItem(at: .cachesDirectory.appending(path: "Examples", directoryHint: .isDirectory))
    }

    func all() -> [Project] {
        let folders = (try? FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)) ?? []
        // One that is new may not even have a folder yet.
        let new = unwritten.keys.compactMap { name in if case .project(let id) = name, !folders.contains(where: { $0.lastPathComponent == id.uuidString }) { unwrittenProject(id)?.project } else { nil } }
        return (new + folders.compactMap { folder in
            finishLanding(folder)
            if let id = UUID(uuidString: folder.lastPathComponent), let newest = unwrittenProject(id) { return newest.project }
            do {
                return try ProjectParts.read(folder)
            } catch {
                // Left where it is: an unreadable project is evidence, not rubbish.
                log.error("Skipped \(folder.lastPathComponent, privacy: .public): \(error, privacy: .public)")
                return nil
            }
        })
        .sorted { $0.updatedAt > $1.updatedAt }
    }

    /// The model's files: the one it starts in and those it may use.
    func files(of project: Project, withReports: Bool = false) throws -> [ProjectFile] {
        var files = try Self.modelFiles(in: folder(project.id), withReports: withReports)
        if let newest = unwrittenProject(project.id) {
            files.removeAll { newest.files.keys.contains($0.path) }
            files += newest.files.compactMap { path, bytes in bytes.map { ProjectFile(path: path, bytes: $0) } }.sorted { $0.path < $1.path }
        }
        // Opened without its text, the model would be saved as an empty one.
        guard let start = files.first(where: { $0.path == project.start })?.bytes, String(data: start, encoding: .utf8) != nil
        else { throw CocoaError(.fileReadCorruptFile) }
        return files
    }

    /// Those in a project's folder that are not the app's own.
    /// Reports belong to the project and not to the model, so they are left out unless they are asked for.
    static func modelFiles(in folder: URL, withReports: Bool = false) throws -> [ProjectFile] {
        // The list comes back with links resolved, so the folder's own path must be too.
        let root = folder.resolvingSymlinksInPath().path(percentEncoded: false)
        let found = FileManager.default.enumerator(at: folder, includingPropertiesForKeys: [.isRegularFileKey])
        return try (found?.compactMap { $0 as? URL } ?? []).compactMap { url in
            guard try url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else { return nil }
            let path = String(url.resolvingSymlinksInPath().path(percentEncoded: false).dropFirst(root.count).drop { $0 == "/" })
            guard ![ProjectParts.former, ProjectParts.manifest, "thumbnail.png", "turntable.plist", "tile.plist"].contains(path), !path.hasPrefix("\(ContextItem.folder)/"), !path.hasPrefix("."), withReports || !WrittenReport.holds(path, in: folder) else { return nil }
            return ProjectFile(path: path, bytes: try Data(contentsOf: url))
        }
    }

    /// Start a project from a folder of files.
    func add(_ project: Project, from folder: URL) throws {
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        try FileManager.default.copyItem(at: folder, to: self.folder(project.id))
        try write(project, [:])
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
            try write(project, [:])
        } catch {
            // Half a project is none.
            try? FileManager.default.removeItem(at: folder)
            throw error
        }
    }

    /// Write what changed. The paths come from `modelPath`, so they stay in the project's folder.
    ///
    /// When this throws, the project is not lost: the store holds it, gives it to whoever reads it, and tries again by itself.
    func save(_ project: Project, writing files: [String: Data], removing gone: [String]) throws {
        var all: [String: Data?] = files.mapValues { $0 }
        for path in gone { all.updateValue(nil, forKey: path) }
        try keep(.project(project, all), as: .project(project.id))
    }

    /// `nextPart` gives the order, so that stopping in between leaves a file too many and never one too few. A file without
    /// bytes is removed.
    private func write(_ project: Project, _ all: [String: Data?]) throws {
        let files = all.compactMapValues { $0 }, gone = all.filter { $0.value == nil }.map(\.key)
        let folder = folder(project.id)
        let parts = ProjectParts(project, in: folder)
        var part = nextPart(after: nil)
        while let now = part {
            switch now {
            case .model: for (path, bytes) in files { try ProjectParts.write(bytes, to: folder.appending(path: path)) }
            case .leftovers: for path in gone + parts.leftovers { try ProjectParts.remove(folder.appending(path: path)) }
            default: try parts.write(now)
            }
            part = nextPart(after: now)
        }
    }

    /// Write the scene as USD beside the values, for other programs and for who reads the project's folder. Nothing reads it
    /// back. What an earlier save wrote there and this one does not is gone.
    func saveLayer(_ files: [ProjectFile], of id: UUID) throws {
        let folder = folder(id)
        let place = folder.appending(path: ".tau/scene", directoryHint: .isDirectory)
        for file in files { if let bytes = file.bytes { try ProjectParts.write(bytes, to: folder.appending(path: file.path)) } }
        guard FileManager.default.fileExists(atPath: place.path(percentEncoded: false)) else { return }
        guard !files.isEmpty else { return try FileManager.default.removeItem(at: place) }
        let names = Set(files.map { URL(filePath: $0.path).lastPathComponent })
        for name in try FileManager.default.contentsOfDirectory(atPath: place.path(percentEncoded: false)) where !names.contains(name) {
            try FileManager.default.removeItem(at: place.appending(path: name))
        }
    }

    func saveThumbnail(_ png: Data, of id: UUID) throws {
        try png.write(to: thumbnail(of: id), options: .atomic)
    }

    func saveTurntable(_ pictures: [Data], of id: UUID) throws {
        try Turntable.pack(pictures).write(to: turntable(of: id), options: .atomic)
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
        // Or a later try would bring it back.
        for name in [Saved.project(id), .agents(id), .pictures(id)] { try? take(.gone, of: name) }
    }

    // MARK: - What the disk does not take

    /// One thing that is saved whole.
    enum Saved: Hashable { case project(UUID), agents(UUID), pictures(UUID) }

    /// What is to be written of it.
    enum Writing {
        /// Its files that changed, and those that go, without bytes.
        case project(Project, [String: Data?])
        case agents(TeamRecord)
        /// That the person sent.
        case pictures([UUID: Data])

        /// With what an earlier one still had to write. The newer wins.
        func after(_ earlier: Writing) -> Writing {
            switch (earlier, self) {
            case (.project(_, let old), .project(let project, let new)): .project(project, old.merging(new) { $1 })
            case (.pictures(let old), .pictures(let new)): .pictures(old.merging(new) { $1 })
            default: self
            }
        }
    }

    private struct Unwritten {
        var state = keepInitial()
        var writing: Writing
        var timer: Task<Void, Never>?
        /// Those who go on when it is written.
        var waiting: [CheckedContinuation<Void, Never>] = []
    }

    /// Save something. When this throws, it is held here until the disk takes it (`keep_step`, D578).
    func keep(_ writing: Writing, as name: Saved) throws {
        if let earlier = unwritten[name] { unwritten[name]?.writing = writing.after(earlier.writing) } else { unwritten[name] = Unwritten(writing: writing) }
        try take(.asked, of: name)
    }

    private func take(_ first: KeepEvent, of name: Saved) throws {
        var event = first, refusal: (any Error)?
        while let held = unwritten[name] {
            let step = keepStep(state: held.state, event: event)
            unwritten[name]?.state = step.next
            switch step.effect {
            case .letGo:
                held.timer?.cancel()
                unwritten[name] = nil
                for continuation in held.waiting { continuation.resume() }
            case .write:
                do {
                    try write(held.writing, as: name)
                    event = .written
                } catch {
                    log.error("Not written yet: \(error, privacy: .public)")
                    (event, refusal) = (.refused, error)
                }
            case .wait(let seconds):
                held.timer?.cancel()
                unwritten[name]?.timer = Task { [weak self] in
                    do { try await Task.sleep(for: .seconds(seconds)) } catch { return }
                    try? await self?.take(.again, of: name)
                }
                if let refusal { throw refusal }
                return
            }
        }
    }

    private func write(_ writing: Writing, as name: Saved) throws {
        switch (writing, name) {
        case (.project(let project, let files), _): try write(project, files)
        case (.agents(let record), .agents(let id)): try write(record, of: id)
        case (.pictures(let pictures), .pictures(let id)): try write(sent: pictures, of: id)
        default: break
        }
    }

    /// Try everything again now, because the app may not be there when the time comes.
    func tryAgain() { for name in unwritten.keys { try? take(.again, of: name) } }

    /// Whether the disk has not taken the newest of it yet.
    func isUnwritten(_ name: Saved) -> Bool { unwritten[name] != nil }

    /// Returns when it is on the disk, or deleted.
    func written(_ name: Saved) async {
        guard unwritten[name] != nil else { return }
        await withCheckedContinuation { unwritten[name]?.waiting.append($0) }
    }

    func unwrittenProject(_ id: UUID) -> (project: Project, files: [String: Data?])? {
        guard case .project(let project, let files) = unwritten[.project(id)]?.writing else { return nil }
        return (project, files)
    }

    func unwrittenAgents(_ id: UUID) -> TeamRecord? {
        guard case .agents(let record) = unwritten[.agents(id)]?.writing else { return nil }
        return record
    }

    nonisolated func folder(_ id: UUID) -> URL { root.appending(path: id.uuidString, directoryHint: .isDirectory) }
}

/// One picture that an agent took of a scene. The scene keeps its versions, so this is enough to take it again.
nonisolated struct Capture: Codable, Sendable {
    var number = 0
    var view: String
    var sight: Vantage
    /// What the agent asked for, in its own words. Missing for a picture that comes with a change.
    var asked: JSONValue?
    /// Who asked, and for which message.
    var by: String?
    var request: UUID?
    /// SHA-256 of the picture.
    var content: String
    var date = Date()
}

nonisolated extension JSONEncoder {
    /// On one line, which none of its texts can break.
    static var line: JSONEncoder { JSONEncoder() }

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
