#if DEBUG
import Foundation
import PDFKit
import RevZeroCore

/// A report that the assistant writes with its own tool, and the link to it. Its pages are kept as pictures for CI.
enum DemoReports {
    private static let words = """
    A pen cup and a tray that stand side by side on a desk. **They are ready to print as they are.** Together they take 200 × 70 mm, and the cup is the taller one with 80 mm.

    ![Both parts, from the corner](whole.jpg)

    ## What to make

    | Part | Material | Size (mm) | Pieces | Notes |
    |:--|:--|--:|:-:|:--|
    | Pen cup | PLA, blue | 64 × 64 × 80 | 1 | Print upright, no supports. The six round holes in its side are 14 mm wide and close by themselves. |
    | Tray | PLA, grey | 120 × 70 × 22 | 1 | Flat side down |
    | Divider | PLA, red | 2.4 × 66 × 18 | 1 | Lying flat |

    ## How to print it

    1. Use a 0.4 mm nozzle and 0.2 mm layers.
    2. Print every part solid, because the walls are only 2.4 mm thick:
       - six lines side by side
       - the seam at the back
    3. Let it cool on the plate.

    ![Cut through the middle: the wall has the same thickness everywhere](inside.jpg)

    > Not checked: how far the cup can be tipped before it falls.

    ## What the floor carries

    A full cup weighs \\(m g = 0.4 \\times 9.81 \\approx 3.9\\ \\text{N}\\), so the floor bends by

    \\[ \\delta = \\frac{F L^3}{48 E I} \\approx 0.02\\ \\text{mm} \\]

    ## Settings to copy

    ```
    layer_height = 0.2
    wall_loops = 6
    ```
    """

    static func show(_ view: String, in app: AppModel) async throws {
        guard let document = app.document else { throw AppError.noExample }
        await document.settled()
        var work = TurnWork(base: document.revision)
        func run(_ tool: AgentTool, _ input: JSONValue) async -> ToolResult { await app.run(ToolCall(id: "demo", name: tool.rawValue, input: input), work: &work, in: app.agent) }
        func picture(_ name: String, _ from: ViewDirection, _ caption: String) -> JSONValue { ["name": .string(name), "from": .string(from.rawValue), "caption": .string(caption)] }
        let written = await run(.writeReport, [
            "title": "Making the desk tidy", "words": .string(words), "files": ["3mf", "stl"],
            "pictures": [
                picture("whole", .corner, "Both parts"), picture("inside", .insideFromFront, "Cut through the middle"),
                picture("top", .top, "From above, with the divider in the tray"), picture("front", .front, "From the front"),
            ],
        ])
        guard !written.failed, let report = await app.store.reports(of: document.id).first else { return say("not written: \(written.text)") }
        say(written.text)
        try keepPages(of: report, with: "Print upright")
        if view == "reports" {
            _ = try await app.write(ReportDraft(title: "What fits in the tray", words: "The divider makes two halves of 56 × 65 mm. Both are 20 mm deep."), in: document)
            app.showReports(of: document.id)
        } else {
            await app.note(document.id) { $0.cloudAccount = "one" }
            document.keeper.use(DemoVersions.Taker())
            let place = DemoArtifacts()
            app.artifactPlace = place
            if view == "report-shared" {
                let name = JSONValue.string(report.name)
                let first = await run(.shareReport, ["report": name, "shared": true])
                let gone = await run(.shareReport, ["report": name, "shared": false])
                let second = await run(.shareReport, ["report": name, "shared": true])
                func link(_ result: ToolResult) -> Substring? { result.text.split(separator: " ").last.flatMap { $0.hasPrefix("https") ? $0 : nil } }
                let newest = try await app.store.versions(of: document.id).newest()
                let shown = await place.shown.first
                say("shared \(link(first) != nil), taken back \(!gone.failed && link(gone) == nil), again by another link \(link(second) != nil && link(first) != link(second)), at the newest version \(shown?.commit == newest)")
            }
            if view.hasPrefix("artifacts") { try await list(report, in: document, at: place, app) } else { app.showReports(of: document.id, at: report.name) }
        }
        try await Task.sleep(for: .seconds(3))
    }

    /// The page of all artifacts, with one of a project that only another device has.
    private static func list(_ report: WrittenReport, in document: ModelDocument, at place: DemoArtifacts, _ app: AppModel) async throws {
        // The page has the reports of every project, so none may be left of a view before this.
        for earlier in app.projects where earlier.id != document.id {
            if await !app.store.reports(of: earlier.id).isEmpty { await app.delete(earlier) }
        }
        let other = "proj_\(String(repeating: "h", count: 21))", id = String(repeating: "e", count: 32)
        await place.name(other, "Cabinet hinge")
        _ = try await place.publish(id, of: other, title: "What the hinge holds", path: "reports/what-the-hinge-holds", commit: String(repeating: "c", count: 40), replaces: nil)
        _ = try await place.share(id, of: other, true)
        _ = try await app.share(report, of: document.project)
        // The link still shows what it said before this.
        _ = try await app.write(ReportDraft(name: report.name, title: report.title, words: words.replacing("80 mm", with: "82 mm"), pictures: report.pictures.map { .init(name: $0.file.lastPathComponent, data: try Data(contentsOf: $0.file)) }), in: document)
        _ = try await app.write(ReportDraft(title: "What fits in the tray", words: "The divider makes two halves of 56 × 65 mm. Both are 20 mm deep."), in: document)
        await app.showArtifacts()
        await app.lookAtArtifacts()
        let all = app.shelf.lines(.all)
        say("artifacts: \(all.map { "\($0.title), \($0.stand)" }.joined(separator: "; "))")
        if Demo.view == "artifacts-other", let line = all.first(where: { $0.report == nil }) { app.show(line) }
    }

    /// The files that go with a report, and what the record of a study says: how it came out, and whether it names its version,
    /// its assumptions and the study. The core reads it back when it writes it.
    static func record(of report: WrittenReport, study: String = "studies/shelf.json") throws -> String {
        let names = report.files.map(\.lastPathComponent)
        guard let file = report.files.first(where: { $0.lastPathComponent == StudyAnswer.file }) else { return "\(names)" }
        let record = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: file))
        let test = record["result"]?["tests"]?[study]
        return "\(names), \(test?["state"]?.string ?? "nothing"), version \((record["version"]?.string ?? "").count == 40), assumed \(test?["assumed"]?.array?.count ?? 0), loads \(record["study"]?["loads"] != nil)"
    }

    static func keepPages(of report: WrittenReport, with words: String) throws {
        guard let pdf = PDFDocument(data: try Data(contentsOf: report.pdf)) else { return say("no PDF") }
        for number in 0..<pdf.pageCount {
            guard let page = pdf.page(at: number) else { continue }
            let size = page.bounds(for: .mediaBox).size
            let image = page.thumbnail(of: CGSize(width: size.width * 2, height: size.height * 2), for: .mediaBox)
            try image.pngData()?.write(to: .documentsDirectory.appending(path: "report-page-\(number + 1).png"))
        }
        let text = pdf.string ?? ""
        say("the PDF has its words \(text.contains(words)), and none of their signs \(!text.contains("**") && !text.contains("!["))")
    }

    private static func say(_ words: String) { print("report: \(words)") } // lint: allow read by CI
}

/// Tau as far as reports need it, with links that nobody can open.
private actor DemoArtifacts: ArtifactPlace {
    private(set) var shown: [CloudArtifact] = []
    private var projects: [String: String] = [:]
    private var names: [String: String] = [:]

    func name(_ project: String, _ name: String) { names[project] = name }

    func allArtifacts() -> CloudArtifacts {
        CloudArtifacts(artifacts: shown.map { PlacedArtifact($0, of: .init(id: projects[$0.id] ?? "", name: names[projects[$0.id] ?? ""] ?? "")) }, unread: [])
    }

    func artifacts(of project: String) -> [CloudArtifact] { shown }

    func publish(_ id: String, of project: String, title: String, path: String, commit: String, replaces: Int?) throws -> CloudArtifact {
        let before = shown.first { $0.id == id }
        guard before?.number == replaces else { throw PlaceError.refused("Somebody else has published this artifact since.") }
        let next = CloudArtifact(id: id, title: title, path: path, commit: commit, number: (replaces ?? 0) + 1, publishedAt: Date.now.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true)), link: before?.link)
        shown.removeAll { $0.id == id }
        shown.append(next)
        projects[id] = project
        return next
    }

    func share(_ id: String, of project: String, _ isShared: Bool) throws -> CloudArtifact {
        guard let place = shown.firstIndex(where: { $0.id == id }) else { throw PlaceError.unknown }
        if !isShared { shown[place].link = nil } else if shown[place].link == nil {
            shown[place].link = URL(string: "\(Configuration.web.appending(path: "a/\(project)/\(id)").absoluteString)#\(UUID().uuidString.lowercased())")
        }
        return shown[place]
    }

    func remove(_ id: String, of project: String) { shown.removeAll { $0.id == id } }
}
#endif
