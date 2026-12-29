import Foundation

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
        title = report.title ?? Naming.words(folder.lastPathComponent)
        written = (try? words.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
        pictures = report.pictures.map { Picture(file: folder.appending(path: $0.file), caption: $0.caption) }
            .filter { FileManager.default.fileExists(atPath: $0.file.path(percentEncoded: false)) }
        let shown = Set(pictures.map(\.file.lastPathComponent) + [Self.words, Self.pdf])
        let all = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil, options: .skipsHiddenFiles)) ?? []
        files = all.filter { !shown.contains($0.lastPathComponent) }.sorted { $0.lastPathComponent < $1.lastPathComponent }
        self.pdf = pdf
    }

    /// Only a folder with both is one of ours. A repository may have a folder of reports for something else.
    static func isReport(_ folder: URL) -> Bool {
        [words, pdf].allSatisfy { FileManager.default.fileExists(atPath: folder.appending(path: $0).path(percentEncoded: false)) }
    }

    /// Whether a file of a project belongs to a report, so that it is none of the model's.
    static func holds(_ path: String, in project: URL) -> Bool {
        let names = path.split(separator: "/")
        return names.count > 2 && names[0] == folder && isReport(project.appending(path: "\(names[0])/\(names[1])"))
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

    /// What Tau takes for one link.
    static let mostFiles = 200, mostBytes = 50_000_000

    /// Why it cannot be kept.
    var trouble: ReportError? {
        let named = Set(pictures.map(\.name)), names = (pictures + files).map(\.name)
        if let missing = text.pictures.first(where: { !named.contains($0.file) }) { return .missing(missing.file) }
        if let bad = names.first(where: { $0.wholeMatch(of: /[A-Za-z0-9][A-Za-z0-9 ._-]{0,99}/) == nil || [WrittenReport.words, WrittenReport.pdf].contains($0) }) { return .badName(bad) }
        if Set(names.map { $0.lowercased() }).count != names.count { return .twice }
        guard names.count + 2 <= Self.mostFiles, (pictures + files).reduce(0, { $0 + $1.data.count }) <= Self.mostBytes else { return .tooLarge }
        return nil
    }

    /// As it is written to its file.
    var markdown: String { "# \(title)\n\n\(words.trimmingCharacters(in: .whitespacesAndNewlines))\n" }
    var text: ReportText { ReportText(markdown) }

    /// What a folder for it could be called, in letters that every device and address can write.
    var plainName: String {
        let plain = title.applyingTransform(.toLatin, reverse: false)?.applyingTransform(.stripDiacritics, reverse: false) ?? title
        let name = plain.lowercased().split { !$0.isASCII || !($0.isLetter || $0.isNumber) }.joined(separator: "-").prefix(60)
        return name.isEmpty ? "report" : String(name)
    }
}

nonisolated enum ReportError: LocalizedError, Equatable {
    case missing(String), badName(String), twice, tooLarge, gone, noDrawing

    var errorDescription: String? {
        switch self {
        case .missing(let name): "The report shows \(name), and there is no such picture."
        case .badName(let name): "“\(name)” cannot be the name of a file in a report."
        case .twice: "Two files of the report have the same name."
        case .tooLarge: "A report has at most 198 files and 50 MB."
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
        if let trouble = draft.trouble { throw trouble }
        let reports = folder(id).appending(path: WrittenReport.folder, directoryHint: .isDirectory)
        func isTaken(_ name: String) -> Bool { files.fileExists(atPath: reports.appending(path: name).path(percentEncoded: false)) }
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
            let plain = draft.plainName
            name = isTaken(plain) ? (2...).lazy.map { "\(plain)-\($0)" }.first { !isTaken($0) } ?? plain : plain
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
