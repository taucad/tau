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

/// Where reports are shown to others.
nonisolated protocol ArtifactPlace: Sendable {
    func artifacts(of project: String) async throws -> [CloudArtifact]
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
    var id: String { "\(project) \(name ?? "")" }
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
        reportsChanged()
        document.keeper.edited()
        await document.saveNow()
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

    /// Let anyone with the link see a report as it is now. A link that is there already goes on and shows this from now on.
    func share(_ report: WrittenReport, of project: Project) async throws -> CloudArtifact {
        guard let document = session(of: project.id)?.document else { throw ShareError.closed }
        await document.saveNow()
        // Nobody could open what Tau does not have yet.
        guard let version = await document.keeper.cloudVersion() else { throw ShareError.notSent(document.keeper.trouble?.words) }
        let place = TauPlace.id(of: project), id = CloudArtifact.id(of: report.path, in: place)
        let before = try await artifactPlace.artifacts(of: place).first { $0.id == id }
        if before == nil || before?.commit != version || before?.title != report.title {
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
        case .closed: "Open the project first, so that its newest version can be sent."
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
