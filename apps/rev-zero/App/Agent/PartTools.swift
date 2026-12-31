import Foundation
import RevZeroCore

/// The parts of the library as the assistant reaches them. Every answer is the core's (`core/src/warehouse/door.rs`), and what is
/// said in it is for the assistant, with the names that a person never reads.
extension AppModel {
    /// Search the parts, tell all about one, or list what there is to buy and to make for the open model.
    func findPart(_ input: JSONValue, in document: ModelDocument, on page: ModelPage, _ now: ModelPage.Reading) async -> ToolResult {
        guard input["needed"]?.bool == true else {
            guard case .object(var asked) = input else { return .failure("Give a query, or name one part.") }
            asked["needed"] = nil
            return switch await page.findPart(JSONValue.object(asked).text, in: now) {
            case .found(let json): ToolResult(text: json)
            case .refused(let told): .failure(told)
            }
        }
        await document.settled()
        guard page.view == document.view, let build = document.finished(now.version) else {
            return .failure("The list goes by the model on the person's screen, and that is not finished or is not the one that you work on. Ask again later.")
        }
        let needed = await page.neededParts(build.parts, for: ways(in: now.project))
        let leftOut = needed.leftOut.isEmpty ? "" : "\nNOT IN THE LIST, because something is wrong with them: \(needed.leftOut.joined(separator: ", "))."
        return ToolResult(text: needed.json + leftOut)
    }

    /// The choices and values of `place_beside` as a new thing that shows the part. The copies that the project lacks go with it.
    func part(from input: JSONValue, called name: String, on page: ModelPage, _ now: ModelPage.Reading) async -> Result<ScenePlacing.Thing, NotWritten> {
        var asked: [String: JSONValue] = [:]
        for field in ["part", "set", "follows"] { asked[field] = input[field] }
        return switch await page.part(toPlace: JSONValue.object(asked).text, in: now) {
        case .ready(let path, let files, let values): .success(.new(name: name, path: path, files: files, traits: values.map { .value(value: $0) }))
        case .refused(let told): .failure(.init(words: "\(told)\nNothing was changed."))
        }
    }
}

extension ModelPage {
    func findPart(_ input: String, in reading: Reading) async -> PartsTold { await stage.findPart(input, in: reading.version) }

    func part(toPlace input: String, in reading: Reading) async -> PartsReady { await stage.part(toPlace: input, in: reading.version) }

    /// The change with the parts that it is the first to name, or why there are none. `nil` when the reading is of a version that is gone.
    func withParts(_ change: SceneChange, after reading: Reading) async -> PartsPlanned? { await stage.withParts(change, in: reading.version) }

    /// What is wrong with the copies of parts that a version has, by the names that the assistant has for them.
    func partFaults(in reading: Reading) async -> [String] { await stage.partFaults(in: reading.version) }

    func neededParts(_ parts: [ListedPart], for ways: Ways) async -> NeededParts { await stage.neededParts(parts, for: ways) }
}

extension SceneKeeper {
    func findPart(_ input: String, in version: String) -> PartsTold { host.findPart(version: version, input: input) }

    func part(toPlace input: String, in version: String) -> PartsReady { host.partToPlace(version: version, input: input) }

    func withParts(_ change: SceneChange, in version: String) -> PartsPlanned? { host.changeWithParts(version: version, change: change) }

    func partFaults(in version: String) -> [String] { host.partFaults(version: version).map(\.told) }

    /// Of what is on the screen. `parts` is what its build lists.
    func neededParts(_ parts: [ListedPart], for ways: Ways) -> NeededParts { host.neededParts(name: Self.surface, parts: parts, ways: ways) }
}
