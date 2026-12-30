import Foundation
import RevZeroCore
#if os(iOS)
import UIKit
#endif

/// How the assistant writes reports and shows them to others, on the same paths as the person's own taps.
extension AppModel {
    nonisolated static let mostReportPictures = 12
    /// Of one side, in pixels. On paper that is about 300 to the inch.
    private static let reportPicture = 1_100

    func writeReport(_ input: JSONValue, in document: ModelDocument, on page: ModelPage, _ now: ModelPage.Reading, work: TurnWork) async -> ToolResult {
        guard let title = input["title"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty, title.count <= 200, !title.contains(where: \.isNewline),
              var words = input["words"]?.string, !words.isEmpty, words.utf8.count <= 100_000
        else { return .failure("Give a title in one line and the words, in at most 100,000 characters.") }
        let named = input["report"]?.string.flatMap { $0.isEmpty ? nil : $0 }
        let asked = input["pictures"]?.array ?? []
        guard asked.count <= Self.mostReportPictures else { return .failure("At most \(Self.mostReportPictures) pictures. Choose those that show most.") }

        let formats = input["files"]?.array?.compactMap(\.string) ?? []
        // The files are made from what the person sees.
        guard formats.isEmpty || page.view == document.view else {
            return .failure("You work in an idea that is not on the screen, and the model's files are made from what is. Nothing was written. Write the report without `files`.")
        }
        var pictures: [ReportDraft.File] = []
        if !asked.isEmpty {
            guard !now.isEmpty, let still = await page.still(of: now), still.building.isEmpty, let scene = still.scene, let renderer else { return .failure("There is no model to take pictures of yet. Make it first or wait until it is built, or write the report without pictures.") }
            guard still.missing.isEmpty else { return .failure("There are no pictures, because something does not build: \(still.missing.joined(separator: " ")) Correct it first.") }
            // The system takes the GPU away from an app that has left the screen.
            #if os(iOS)
            guard !Host.isInBackground else { return .failure("There are no pictures while the person is in another app. Nothing was written. Try again later, or write it without pictures.") }
            #endif
            let shown = ReportText(words).pictures.map(\.file)
            for picture in asked {
                guard let name = picture["name"]?.string, name.wholeMatch(of: /[A-Za-z0-9][A-Za-z0-9-]{0,60}/) != nil else { return .failure("Each picture needs a name of letters, digits and -. Nothing was written.") }
                guard let direction = picture["from"]?.string.flatMap(ViewDirection.init(rawValue:)) else { return .failure("Say from where \(name) is taken. Nothing was written.") }
                let part: InspectedPart?
                switch await inspected(picture["part"]?.string, of: now, on: page) {
                case .success(let found): part = found
                case .failure(let refusal): return .failure("\(refusal.words) Nothing was written.")
                }
                guard !work.isStopped else { return .failure(AgentTool.stopped) }
                guard let box = renderer.box(of: scene, in: part.map { .part($0) }),
                      let seen = await renderer.closeUp(
                          of: scene, like: Vantage(version: now.version, direction: direction, low: box.low, high: box.high), focus: part.map { .part($0) }, size: Self.reportPicture
                      )
                else { return .failure("\(name) could not be drawn. Nothing was written.") }
                let file = "\(name).jpg"
                pictures.append(.init(name: file, data: seen))
                if !shown.contains(file) {
                    let caption = (picture["caption"]?.string ?? "").replacing(/[\[\]\n]/, with: " ")
                    words += "\n\n![\(caption)](\(file))"
                }
            }
        }

        var files: [ReportDraft.File] = []
        for kind in formats {
            guard let format = ExportFormat.named[kind] else { return .failure("There is no format \(kind). Nothing was written.") }
            do {
                files.append(.init(name: "\(Self.plain(document.project.name)).\(kind)", data: try await document.export(format)))
            } catch { return .failure("The model could not be written as \(kind): \(message(for: error)) Nothing was written.") }
        }
        guard !work.isStopped else { return .failure(AgentTool.stopped) }
        do {
            let (report, pages) = try await write(ReportDraft(name: named, title: title, words: words, pictures: pictures, files: files), in: document)
            let parts = ["\(pages) \(pages == 1 ? "page" : "pages")", "\(pictures.count) pictures"] + files.map(\.name)
            return ToolResult(text: "The report “\(report.title)” is written, with \(parts.joined(separator: ", ")). Its name is \(report.name), and [\(report.title)](#report/\(report.name)) opens it. It is private. The person can share its PDF, or a link to it, from there.")
        } catch { return .failure("\(message(for: error)) Nothing was written.") }
    }

    func shareReport(_ input: JSONValue, in document: ModelDocument) async -> ToolResult {
        let all = await store.reports(of: document.id)
        guard let name = input["report"]?.string, let isShared = input["shared"]?.bool, let report = all.first(where: { $0.name == name }) else {
            return .failure(all.isEmpty ? "There is no report yet. Write one first." : "Say which report and whether it is shared. There are: \(all.map { "\($0.name) (“\($0.title)”)" }.joined(separator: ", ")).")
        }
        let project = document.project
        switch linkWay(of: project) {
        case .ready: break
        case .signIn: return .failure("There is no link before the person signs in. Tell them that they can do it on the report's page, and that the PDF can be shared without it.")
        case .syncing: return .failure("There is no link while syncing is off. Tell them that they can turn it on on the report's page, and that the PDF can be shared without it.")
        case .elsewhere: return .failure("This project is not kept in Tau Cloud, so there is no link. The person can share the PDF from the report's page.")
        }
        do {
            guard isShared else {
                _ = try await takeBack(report, of: project)
                reportsChanged()
                return ToolResult(text: "The link is gone for good. Only who can open the project sees the report.")
            }
            let shown = try await share(report, of: project)
            reportsChanged()
            guard let link = shown.link else { return .failure("Tau gave no link. Try again.") }
            return ToolResult(text: "Anyone with this link can see the report and its files, without signing in: \(link.absoluteString)")
        } catch { return .failure(message(for: error)) }
    }

    /// As the name of a file that every device and address can write.
    private static func plain(_ name: String) -> String {
        plainName(title: ReportDraft.latin(name)) ?? "model"
    }
}

nonisolated extension ExportFormat {
    /// By what the names of their files end in.
    static let named: [String: ExportFormat] = ["3mf": .threeMf, "stl": .stl, "obj": .obj, "step": .step, "usdz": .usdz]
}
