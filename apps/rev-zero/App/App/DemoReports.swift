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
            app.showReports(of: document.id, at: report.name)
        }
        try await Task.sleep(for: .seconds(3))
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

    func artifacts(of project: String) -> [CloudArtifact] { shown }

    func publish(_ id: String, of project: String, title: String, path: String, commit: String, replaces: Int?) throws -> CloudArtifact {
        let before = shown.first { $0.id == id }
        guard before?.number == replaces else { throw PlaceError.refused("Somebody else has published this artifact since.") }
        let next = CloudArtifact(id: id, title: title, path: path, commit: commit, number: (replaces ?? 0) + 1, publishedAt: Date.now.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true)), link: before?.link)
        shown.removeAll { $0.id == id }
        shown.append(next)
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
