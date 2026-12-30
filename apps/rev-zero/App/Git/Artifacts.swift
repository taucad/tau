import CryptoKit
import Foundation
import RevZeroCore

/// A report as Tau shows it to others: one version of it, and a link while anyone may open it.
nonisolated struct CloudArtifact: Decodable, Equatable, Sendable {
    var id: String
    var title: String
    var path: String
    var commit: String
    /// Goes up each time a newer version takes the place of the one before.
    var number: Int
    var publishedAt: String
    /// Only while it is shared.
    var link: URL?

    var published: Date { (try? Date(publishedAt, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true))) ?? .distantPast }

    /// The same on every device, so that two of them never show one report twice.
    static func id(of path: String, in project: String) -> String {
        SHA256.hash(data: Data("rev0 report \(project) \(path)".utf8)).prefix(16).map { String(format: "%02x", $0) }.joined()
    }
}

/// An artifact with the project it belongs to, which need not be on this device.
nonisolated struct PlacedArtifact: Decodable, Equatable, Sendable {
    struct Place: Decodable, Hashable, Sendable { var id: String, name: String }

    var artifact: CloudArtifact
    var project: Place

    init(_ artifact: CloudArtifact, of project: Place) { (self.artifact, self.project) = (artifact, project) }

    /// Tau writes both in one.
    init(from decoder: any Decoder) throws {
        enum Key: CodingKey { case project }
        artifact = try CloudArtifact(from: decoder)
        project = try decoder.container(keyedBy: Key.self).decode(Place.self, forKey: .project)
    }
}

/// What Tau has of all projects of the account.
nonisolated struct CloudArtifacts: Decodable, Equatable, Sendable {
    var artifacts: [PlacedArtifact]
    /// Projects that Tau could not look into now.
    var unread: [PlacedArtifact.Place]
}

/// Where reports are shown to others.
nonisolated protocol ArtifactPlace: Sendable {
    func artifacts(of project: String) async throws -> [CloudArtifact]
    func allArtifacts() async throws -> CloudArtifacts
    /// `replaces` is the number of the one there is. Only the first is without. A new one is private.
    func publish(_ id: String, of project: String, title: String, path: String, commit: String, replaces: Int?) async throws -> CloudArtifact
    /// Taken back, a link is gone for good. The next one is another.
    func share(_ id: String, of project: String, _ isShared: Bool) async throws -> CloudArtifact
    func remove(_ id: String, of project: String) async throws
}

nonisolated extension TauCloud: ArtifactPlace {
    func artifacts(of project: String) async throws -> [CloudArtifact] {
        struct Answer: Decodable { var artifacts: [CloudArtifact] }
        return try JSONDecoder().decode(Answer.self, from: await request("v1/projects/\(project)/artifacts", method: "GET") ?? Data(#"{"artifacts":[]}"#.utf8)).artifacts
    }

    func allArtifacts() async throws -> CloudArtifacts {
        try JSONDecoder().decode(CloudArtifacts.self, from: await request("v1/artifacts", method: "GET") ?? Data())
    }

    func publish(_ id: String, of project: String, title: String, path: String, commit: String, replaces: Int?) async throws -> CloudArtifact {
        struct Question: Encodable { var title: String, path: String, commit: String, replaces: Int? }
        let question = try JSONEncoder().encode(Question(title: title, path: path, commit: commit, replaces: replaces))
        return try read(await request("v1/projects/\(project)/artifacts/\(id)", method: "PUT", question))
    }

    func share(_ id: String, of project: String, _ isShared: Bool) async throws -> CloudArtifact {
        try read(await request("v1/projects/\(project)/artifacts/\(id)/link", method: isShared ? "PUT" : "DELETE"))
    }

    func remove(_ id: String, of project: String) async throws { _ = try await request("v1/projects/\(project)/artifacts/\(id)", method: "DELETE") }

    private func read(_ answer: Data?) throws -> CloudArtifact { try JSONDecoder().decode(CloudArtifact.self, from: answer ?? Data()) }
}

/// Which reports are open on top of everything.
struct ReportsInSight: Identifiable, Equatable {
    var project: UUID
    /// One of them, or the list.
    var name: String?
    /// One that this device knows from Tau only, in place of a report.
    var shown: PlacedArtifact?
    var id: String { "\(project) \(shown?.artifact.id ?? name ?? "")" }
}

/// All artifacts of the person: the reports in the projects on this device, and what Tau shows of any project.
struct ArtifactShelf {
    struct Line: Identifiable {
        let id: String
        let title: String
        let date: Date
        /// The name of its project.
        let place: PlacedArtifact.Place
        let stand: ArtifactStand
        var report: WrittenReport?
        /// Where that is on this device or another one. `nil` for a project that was made in Tau.
        var project: Project?
        var shown: PlacedArtifact?
    }

    fileprivate struct Kept {
        var report: WrittenReport
        var project: Project
        var entry: KeptArtifact
    }

    fileprivate var kept: [Kept] = []
    fileprivate var shown: [(artifact: PlacedArtifact, project: Project?)] = []
    /// Why Tau did not say who can see them, or of how many projects it could not.
    fileprivate(set) var trouble: String?
    fileprivate(set) var isLooking = true

    func lines(_ kind: ArtifactKind) -> [Line] {
        let entries = shown.map { ShownArtifact(id: $0.artifact.artifact.id, published: $0.artifact.artifact.published.timeIntervalSince1970, hasLink: $0.artifact.artifact.link != nil) }
        return artifactShelf(kept: kept.map(\.entry), shown: entries, kind: kind).compactMap { place in
            let theirs = place.shown.map { shown[Int($0)] }
            if let mine = place.kept.map({ kept[Int($0)] }) {
                return Line(id: mine.entry.id, title: mine.report.title, date: mine.report.written, place: .init(id: TauPlace.id(of: mine.project), name: mine.project.name), stand: place.stand, report: mine.report, project: mine.project, shown: theirs?.artifact)
            }
            guard let theirs else { return nil }
            let artifact = theirs.artifact.artifact
            return Line(id: artifact.id, title: artifact.title, date: artifact.published, place: .init(id: theirs.artifact.project.id, name: theirs.project?.name ?? theirs.artifact.project.name), stand: place.stand, project: theirs.project, shown: theirs.artifact)
        }
    }
}

extension AppModel {
    /// Whether a report can have a link, and otherwise what is missing for one.
    func linkWay(of project: Project) -> ReportLink {
        reportLink(isFromElsewhere: project.source != nil, isKept: project.cloudAccount != nil, isSignedIn: account.isSignedIn, isSyncing: flags.contains(.syncing))
    }

    /// Write a report into an open project, with its PDF. Its next version has it.
    func write(_ draft: ReportDraft, in document: ModelDocument) async throws -> (report: WrittenReport, pages: Int) {
        if let trouble = draft.trouble { throw ReportError.trouble(trouble) }
        let (pdf, pages) = try await ReportPages.pdf(of: draft, project: document.project.name)
        let report = try await store.keep(draft, pdf: pdf, in: document.id)
        document.keeper.edited()
        await document.saveNow()
        // Last, because whether a link shows the newest one is looked up in the versions.
        reportsChanged()
        return (report, pages)
    }

    /// Take a report out of the project, and first from everybody who has a link to it.
    func remove(_ report: WrittenReport, from project: Project) async throws {
        if linkWay(of: project) == .ready, let shown = try await artifact(of: report, in: project) {
            try await artifactPlace.remove(shown.id, of: TauPlace.id(of: project))
        }
        try await store.remove(report, from: project.id)
        reportsChanged()
        guard let document = session(of: project.id)?.document else { return }
        document.keeper.edited()
        await document.saveNow()
    }

    /// What others can see of a report. `nil` when it was never shown to anybody.
    func artifact(of report: WrittenReport, in project: Project) async throws -> CloudArtifact? {
        let place = TauPlace.id(of: project), id = CloudArtifact.id(of: report.path, in: place)
        return try await artifactPlace.artifacts(of: place).first { $0.id == id }
    }

    /// Whether the link shows a report as it is now. `nil` when this device does not have the version that it shows.
    func isNewest(_ shown: CloudArtifact, of report: WrittenReport, in project: Project) async -> Bool? {
        guard shown.title == report.title else { return false }
        // A version is taken a few seconds after a change, and this may be asked at once.
        await session(of: project.id)?.document?.keeper.record()
        return await store.hasSame(report.path, in: project.id, as: shown.commit)
    }

    /// Read all artifacts. First what is on this device, and then with what Tau says about it.
    func lookAtArtifacts() async {
        var next = ArtifactShelf()
        for project in projects where elsewhere[project.id] == nil {
            let place = TauPlace.id(of: project), word = linkWay(of: project) == .ready ? ArtifactWord.notKnown : .noCloud
            for report in await store.reports(of: project.id) {
                next.kept.append(.init(report: report, project: project, entry: KeptArtifact(id: CloudArtifact.id(of: report.path, in: place), written: report.written.timeIntervalSince1970, word: word)))
            }
        }
        guard !Task.isCancelled else { return }
        // What Tau said before stays in sight while it is asked again.
        if shelf.kept.isEmpty, shelf.shown.isEmpty { shelf = next }
        shelf.isLooking = true
        defer { shelf.isLooking = false }
        // Without an account there is nothing to ask for, unless a project is kept in one.
        if account.isSignedIn || next.kept.contains(where: { $0.entry.word == .notKnown }) {
            do {
                let all = try await artifactPlace.allArtifacts()
                let unread = Set(all.unread.map(\.id))
                let known = Dictionary(all.artifacts.map { ($0.artifact.id, $0.artifact) }) { first, _ in first }
                for index in next.kept.indices where next.kept[index].entry.word == .notKnown {
                    let (report, project) = (next.kept[index].report, next.kept[index].project)
                    guard !unread.contains(TauPlace.id(of: project)) else { continue }
                    let artifact = known[next.kept[index].entry.id]
                    next.kept[index].entry.word = if let artifact, artifact.link != nil { .link(isNewest: await isNewest(artifact, of: report, in: project)) } else { .noLink }
                }
                let places = Dictionary(projects.map { (TauPlace.id(of: $0), $0) }) { first, _ in first }
                next.shown = all.artifacts.map { ($0, places[$0.project.id]) }
                if let one = all.unread.first {
                    next.trouble = all.unread.count == 1 ? "Tau Cloud could not look into “\(one.name)” now, so a link in it may be missing here." : "Tau Cloud could not look into \(all.unread.count) projects now, so links in them may be missing here."
                }
            } catch {
                guard !Task.isCancelled else { return }
                next.trouble = "Who can see them is not known now. \(message(for: error))"
            }
        }
        guard !Task.isCancelled else { return }
        shelf = next
    }

    /// Change an artifact that Tau has, without its report: let anyone with the link see it again, or take the link back.
    func share(_ shown: PlacedArtifact, _ isShared: Bool) async throws -> PlacedArtifact {
        defer { reportsChanged() }
        return PlacedArtifact(try await artifactPlace.share(shown.artifact.id, of: shown.project.id, isShared), of: shown.project)
    }

    /// Take an artifact off Tau, and its link with it. The files stay in the project.
    func remove(_ shown: PlacedArtifact) async throws {
        try await artifactPlace.remove(shown.artifact.id, of: shown.project.id)
        reportsChanged()
    }

    /// Let anyone with the link see a report as it is now. A link that is there already goes on and shows this from now on.
    func share(_ report: WrittenReport, of project: Project) async throws -> CloudArtifact {
        let place = TauPlace.id(of: project), id = CloudArtifact.id(of: report.path, in: place)
        let before = try await artifactPlace.artifacts(of: place).first { $0.id == id }
        let document = session(of: project.id)?.document
        await document?.saveNow()
        let isThere = if let before { await isNewest(before, of: report, in: project) == true } else { false }
        if !isThere {
            // Nobody could open what Tau does not have yet.
            let version: String
            if let document {
                guard let sent = await document.keeper.cloudVersion() else { throw ShareError.notSent(document.keeper.trouble?.words) }
                version = sent
            } else {
                guard let sent = try await store.cloudVersion(of: project.id) else { throw ShareError.closed }
                version = sent
            }
            _ = try await artifactPlace.publish(id, of: place, title: report.title, path: report.path, commit: version, replaces: before?.number)
        }
        return try await artifactPlace.share(id, of: place, true)
    }

    /// Nobody can open the link any more. This works for a project that is not open, and without a plan.
    func takeBack(_ report: WrittenReport, of project: Project) async throws -> CloudArtifact? {
        guard let shown = try await artifact(of: report, in: project) else { return nil }
        return shown.link == nil ? shown : try await artifactPlace.share(shown.id, of: TauPlace.id(of: project), false)
    }
}

nonisolated enum ShareError: LocalizedError {
    case closed, notSent(String?)

    var errorDescription: String? {
        switch self {
        case .closed: "Open the project once, so that its newest version is sent to Tau Cloud. Then this works from here."
        case .notSent(let trouble): trouble ?? "Tau Cloud does not have everything you changed yet. Try again in a moment."
        }
    }
}

// MARK: - On the disk

/// Findings that were written down in a project: the folder `reports/<name>` with the words, the pictures among them, files
/// to hand over, and the PDF that the app made of it.
///
/// It is part of every version of the project, so it goes where the project goes and can be shown to others by a link.
nonisolated struct WrittenReport: Identifiable, Hashable, Sendable {
    struct Picture: Identifiable, Hashable, Sendable {
        var file: URL
        var caption: String
        var id: URL { file }
    }

    static let folder = "reports"
    static let words = "report.md"
    static let pdf = "report.pdf"

    /// What its folder is called.
    var name: String
    var title: String
    var written: Date
    var pictures: [Picture]
    /// What is handed over with it, such as the model for a shop.
    var files: [URL]
    var pdf: URL

    var id: String { name }
    /// From the top of the project.
    var path: String { "\(Self.folder)/\(name)" }

    /// `nil` for a folder that is something else.
    init?(at folder: URL) {
        let words = folder.appending(path: Self.words), pdf = folder.appending(path: Self.pdf)
        guard Self.isReport(folder), let text = try? String(contentsOf: words, encoding: .utf8) else { return nil }
        let report = ReportText(text)
        name = folder.lastPathComponent
        title = report.title ?? reportTitle(folder: folder.lastPathComponent)
        written = (try? words.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
        pictures = report.pictures.map { Picture(file: folder.appending(path: $0.file), caption: $0.caption) }
            .filter { FileManager.default.fileExists(atPath: $0.file.path(percentEncoded: false)) }
        let all = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil, options: .skipsHiddenFiles)) ?? []
        files = reportFiles(all: all.map(\.lastPathComponent), pictures: pictures.map(\.file.lastPathComponent)).map { folder.appending(path: $0) }
        self.pdf = pdf
    }

    /// Only a folder with both is one of ours. A repository may have a folder of reports for something else.
    static func isReport(_ folder: URL) -> Bool {
        [words, pdf].allSatisfy { FileManager.default.fileExists(atPath: folder.appending(path: $0).path(percentEncoded: false)) }
    }

    /// Whether a file of a project belongs to a report, so that it is none of the model's.
    static func holds(_ path: String, in project: URL) -> Bool {
        reportOfFile(path: path).map { isReport(project.appending(path: "\(folder)/\($0)")) } ?? false
    }
}

/// A report before it is in the project. The title is not among the words.
nonisolated struct ReportDraft: Sendable {
    struct File: Sendable {
        var name: String
        var data: Data
    }

    /// One that is there already and is written again. Without it, it is a new one.
    var name: String?
    var title: String
    var words: String
    var pictures: [File] = []
    var files: [File] = []

    /// Why it cannot be kept.
    var trouble: ReportTrouble? {
        reportTrouble(shown: text.pictures.map(\.file), pictures: pictures.map(\.name), files: files.map(\.name), bytes: UInt64((pictures + files).reduce(0) { $0 + $1.data.count }))
    }

    /// As it is written to its file.
    var markdown: String { "# \(title)\n\n\(words.trimmingCharacters(in: .whitespacesAndNewlines))\n" }
    var text: ReportText { ReportText(markdown) }

    /// The system knows how to write any language in Latin letters. The core makes a name of them.
    static func latin(_ title: String) -> String {
        title.applyingTransform(.toLatin, reverse: false)?.applyingTransform(.stripDiacritics, reverse: false) ?? title
    }
}

nonisolated enum ReportError: LocalizedError, Equatable {
    case trouble(ReportTrouble), gone, noDrawing

    var errorDescription: String? {
        switch self {
        case .trouble(.missing(let name)): "The report shows \(name), and there is no such picture."
        case .trouble(.badName(let name)): "“\(name)” cannot be the name of a file in a report."
        case .trouble(.twice): "Two files of the report have the same name."
        case .trouble(.tooLarge): "A report has at most 198 files and 50 MB."
        case .gone: "This report is not in the project any more."
        case .noDrawing: "The PDF could not be made."
        }
    }
}

extension ProjectStore {
    /// Whether a folder of a project is in its newest version as it is in another. `nil` when that one is not on this device,
    /// and while something is in the files that no version has.
    func hasSame(_ folder: String, in id: UUID, as version: String) -> Bool? {
        guard has(id), let versions = try? versions(of: id), (try? hasChanges(versions)) == false else { return nil }
        return try? versions.hasSame(folder: folder, version: version)
    }

    /// The newest version of a project that is not open, if Tau Cloud has all of it.
    func cloudVersion(of id: UUID) throws -> String? { has(id) ? try cloudVersion(versions(of: id)) : nil }

    /// The newest first.
    func reports(of id: UUID) -> [WrittenReport] {
        let folders = (try? FileManager.default.contentsOfDirectory(at: folder(id).appending(path: WrittenReport.folder), includingPropertiesForKeys: nil)) ?? []
        return folders.compactMap(WrittenReport.init(at:)).sorted { ($0.written, $1.name) > ($1.written, $0.name) }
    }

    /// The folder is made whole beside the project and then takes its place in one step, so a version never has half of it.
    func keep(_ draft: ReportDraft, pdf: Data, in id: UUID) throws -> WrittenReport {
        let files = FileManager.default
        guard files.fileExists(atPath: folder(id).path(percentEncoded: false)) else { throw CocoaError(.fileNoSuchFile) }
        if let trouble = draft.trouble { throw ReportError.trouble(trouble) }
        let reports = folder(id).appending(path: WrittenReport.folder, directoryHint: .isDirectory)
        let made = files.temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .isDirectory)
        defer { try? files.removeItem(at: made) }
        try files.createDirectory(at: made, withIntermediateDirectories: true)
        for file in draft.pictures + draft.files { try file.data.write(to: made.appending(path: file.name)) }
        try Data(draft.markdown.utf8).write(to: made.appending(path: WrittenReport.words))
        try pdf.write(to: made.appending(path: WrittenReport.pdf))

        let name: String
        if let known = draft.name {
            guard known == URL(filePath: known).lastPathComponent, WrittenReport.isReport(reports.appending(path: known)) else { throw ReportError.gone }
            name = known
            _ = try files.replaceItemAt(reports.appending(path: known), withItemAt: made)
        } else {
            let taken = (try? files.contentsOfDirectory(atPath: reports.path(percentEncoded: false))) ?? []
            name = reportFolder(title: ReportDraft.latin(draft.title), taken: taken)
            try files.createDirectory(at: reports, withIntermediateDirectories: true)
            try files.moveItem(at: made, to: reports.appending(path: name))
        }
        guard let report = WrittenReport(at: reports.appending(path: name)) else { throw CocoaError(.fileReadCorruptFile) }
        return report
    }

    func remove(_ report: WrittenReport, from id: UUID) throws {
        let place = folder(id).appending(path: report.path)
        guard WrittenReport.isReport(place) else { return }
        try FileManager.default.removeItem(at: place)
    }
}
