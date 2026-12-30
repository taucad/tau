import Foundation
import ImageIO
import RevZeroCore
import UniformTypeIdentifiers
import os

/// Where the pictures of projects are kept for the person's other devices: one of each project, beside its versions.
nonisolated protocol PreviewPlace: Sendable {
    /// `nil` when there is none yet.
    func preview(of project: String) async throws -> Data?
    /// `replaces` puts it in the place of one that is there. Otherwise that one stays.
    func keep(_ webp: Data, of project: String, replaces: Bool) async throws
}

nonisolated extension TauCloud: PreviewPlace {
    func preview(of project: String) async throws -> Data? {
        let answer = try await request("v1/projects/\(project)/preview", method: "GET", accepts: "image/webp")
        return answer?.isEmpty == false ? answer : nil
    }

    func keep(_ webp: Data, of project: String, replaces: Bool) async throws {
        do {
            _ = try await request("v1/projects/\(project)/preview", method: "PUT", webp, headers: replaces ? [:] : ["If-None-Match": "*"], type: "image/webp")
        } catch PlaceError.refused where !replaces {
            // Another device was here first, and its picture is as good.
        }
    }
}

/// The still pictures of projects on their way to and from Tau Cloud, so that a project of another device has its picture in
/// the list and on the page before it is downloaded.
///
/// When one is sent and when one is asked for is decided in `core/src/protocol/previews.rs`. Pictures of projects that are not
/// here have a folder of their own: a project's folder is made only when the project comes.
actor Previews {
    /// A project of this device that is in the cloud too.
    nonisolated struct Own: Sendable {
        /// What it is called there.
        let name: String
        let picture: URL
    }

    private nonisolated struct Kept: Codable {
        var drawn: UInt64 = 0, sent: UInt64 = 0, isThere = false, refused: UInt64?

        init(_ kept: PreviewKept) { (drawn, sent, isThere, refused) = (kept.drawn, kept.sent, kept.isThere, kept.refused) }
        var rule: PreviewKept { PreviewKept(drawn: drawn, sent: sent, isThere: isThere, refused: refused) }
    }

    private nonisolated struct Asked: Codable {
        var changed: UInt64, at: UInt64, wasThere: Bool
    }

    private nonisolated struct Notes: Codable {
        /// By the names in the cloud.
        var kept: [String: Kept] = [:]
        var asked: [String: Asked] = [:]
        /// Whose pictures of other devices' projects are here.
        var owner: String?
    }

    private nonisolated static let folder = URL.applicationSupportDirectory.appending(path: TauService.current.key("Previews"), directoryHint: .isDirectory)
    private nonisolated static let file = folder.appending(path: "notes.json")
    /// So many are asked for at a time.
    private nonisolated static let together = 6

    private lazy var notes = (try? JSONDecoder().decode(Notes.self, from: Data(contentsOf: Self.file))) ?? Notes()
    private let log = Logger(subsystem: "com.taucad.revzero", category: "previews")

    /// The picture of a project that another device made.
    nonisolated func picture(of id: UUID) -> URL { Self.folder.appending(path: "\(id.uuidString).png") }

    /// A new picture of a project of this device is on the disk.
    func drew(_ name: String) {
        notes.kept[name] = Kept(previewDrawn(kept: kept(name)))
        save()
    }

    /// A project came here. Its picture goes with it, until the project has been opened and drawn.
    func take(_ project: CloudProject) -> Data? {
        let picture = picture(of: project.here)
        guard let png = try? Data(contentsOf: picture) else { return nil }
        // It is the cloud's own, so it is not sent there again.
        notes.kept[project.id] = Kept(previewAfterSending(kept: kept(project.id), drawn: 0, end: .taken, now: Self.now))
        notes.asked[project.id] = nil
        save()
        try? FileManager.default.removeItem(at: picture)
        return png
    }

    /// Nobody is signed in, or somebody else, so what others may not see goes.
    func forget() {
        guard notes.owner != nil else { return }
        for picture in pictures() { try? FileManager.default.removeItem(at: picture) }
        (notes.owner, notes.asked) = (nil, [:])
        save()
    }

    /// Send the pictures that the cloud lacks, and get those of projects that are not here. `came` hears of each at once.
    /// Without a connection it stops, and goes on the next time.
    func exchange(_ own: [Own], _ others: [CloudProject], with place: any PreviewPlace, of owner: String, came: @MainActor (UUID) -> Void) async {
        if notes.owner != owner {
            forget()
            notes.owner = owner
        }
        // Those that came here or were deleted.
        let wanted = Set(others.map { picture(of: $0.here).lastPathComponent })
        for picture in pictures() where !wanted.contains(picture.lastPathComponent) { try? FileManager.default.removeItem(at: picture) }
        let names = Set(others.map(\.id))
        notes.asked = notes.asked.filter { names.contains($0.key) }
        do {
            // First what the person looks at.
            try await get(others, from: place, came: came)
            for project in own { try await send(project, to: place) }
        } catch {
            log.notice("Stopped: \(error, privacy: .public)")
        }
    }

    private func get(_ others: [CloudProject], from place: any PreviewPlace, came: @MainActor (UUID) -> Void) async throws {
        var due = others.filter { project in
            let last = notes.asked[project.id].map { PreviewAsked(changed: $0.changed, at: $0.at, wasThere: $0.wasThere && has(project)) }
            return previewIsDue(last: last, changed: Self.seconds(project.changed), now: Self.now)
        }[...]
        while !due.isEmpty {
            try Task.checkCancellation()
            let some = due.prefix(Self.together)
            due = due.dropFirst(Self.together)
            defer { save() }
            try await withThrowingTaskGroup(of: (CloudProject, Data?).self) { group in
                for project in some { group.addTask { (project, try await Self.answer(place, project.id)) } }
                for try await (project, webp) in group {
                    let png = webp.flatMap(Self.png)
                    if let png, png != (try? Data(contentsOf: picture(of: project.here))) {
                        try FileManager.default.createDirectory(at: Self.folder, withIntermediateDirectories: true)
                        try png.write(to: picture(of: project.here), options: .atomic)
                        await came(project.here)
                    }
                    notes.asked[project.id] = Asked(changed: Self.seconds(project.changed), at: Self.now, wasThere: png != nil)
                }
            }
        }
    }

    /// `nil` as well when the cloud does not give it, so that one project never keeps the others waiting.
    private nonisolated static func answer(_ place: any PreviewPlace, _ name: String) async throws -> Data? {
        do { return try await place.preview(of: name) } catch is PlaceError { return nil }
    }

    private func send(_ project: Own, to place: any PreviewPlace) async throws {
        try Task.checkCancellation()
        let before = kept(project.name)
        let sending = previewSending(kept: before, now: Self.now)
        guard sending != .nothing, let png = try? Data(contentsOf: project.picture) else { return }
        var end = PreviewSent.taken
        if let webp = previewPicture(png: png) {
            do { try await place.keep(webp, of: project.name, replaces: sending == .inPlace) } catch let error as PlaceError {
                log.notice("Not taken: \(error, privacy: .public)")
                end = .refused
            }
        } else {
            end = .refused
        }
        // Another one may have been drawn meanwhile.
        notes.kept[project.name] = Kept(previewAfterSending(kept: kept(project.name), drawn: before.drawn, end: end, now: Self.now))
        save()
    }

    private func kept(_ name: String) -> PreviewKept { notes.kept[name]?.rule ?? PreviewKept(drawn: 0, sent: 0, isThere: false, refused: nil) }

    private func has(_ project: CloudProject) -> Bool { FileManager.default.fileExists(atPath: picture(of: project.here).path(percentEncoded: false)) }

    private func pictures() -> [URL] {
        ((try? FileManager.default.contentsOfDirectory(at: Self.folder, includingPropertiesForKeys: nil)) ?? []).filter { $0.pathExtension == "png" }
    }

    private func save() {
        do {
            try FileManager.default.createDirectory(at: Self.folder, withIntermediateDirectories: true)
            try JSONEncoder().encode(notes).write(to: Self.file, options: .atomic)
        } catch { log.error("Notes not saved: \(error, privacy: .public)") }
    }

    /// As the pictures of this device's own projects are. `nil` for what is no picture.
    private nonisolated static func png(_ webp: Data) -> Data? {
        let data = NSMutableData()
        guard let source = CGImageSourceCreateWithData(webp as CFData, nil), let image = CGImageSourceCreateImageAtIndex(source, 0, nil),
              let file = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil)
        else { return nil }
        CGImageDestinationAddImage(file, image, nil)
        return CGImageDestinationFinalize(file) ? data as Data : nil
    }

    private nonisolated static var now: UInt64 { seconds(.now) }
    private nonisolated static func seconds(_ date: Date) -> UInt64 { UInt64(max(0, date.timeIntervalSince1970)) }
}
