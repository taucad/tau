import Foundation
import RevZeroCore

/// One picture that an agent saw: see `ProjectStore.picture(_:of:)`.
nonisolated struct WorkPicture: Codable, Hashable, Identifiable, Sendable {
    var name: UUID
    /// A few words to stand under it. Missing when the step says it all.
    var title: String?
    /// The same in a sentence, for who cannot see it.
    var words: String?
    var sight: Vantage?

    var id: UUID { name }
}

/// A picture that a tool has just taken, for the person who follows it.
struct TakenPicture {
    /// A JPEG. The upper square of it is what a row of pictures has room for.
    var data: Data
    var title: String?
    var words: String?
}

/// One thing an agent did while it worked on a request. The app writes it down by itself, so nothing depends on what a
/// model says about its own work.
nonisolated struct WorkStep: Codable, Hashable, Identifiable, Sendable {
    var id = UUID()
    /// What it did. While `end` is missing, what it does.
    var words: String
    /// What exactly: the new text, the values, or what it looked for.
    var detail: String?
    var start: Date
    var end: Date?
    var failed: Bool?
    /// Why it did not work, or gave no answer. Missing in what is older than this.
    var reason: String?
    /// What it saw: see `ProjectStore.picture(_:of:)`.
    var picture: UUID?
    /// Where the picture was taken from. Missing in what is older than the scene.
    var sight: Vantage?
    /// What it was shown on the way, the oldest first. `picture` is then the first of them.
    var seen: [WorkPicture]?
    /// The call of the tool, until it has ended.
    var call: String?
    /// The session it is about, which a tap opens.
    var session: UInt32?
    /// `detail` is a piece of a model, and not a sentence.
    var isCode: Bool?
    /// `detail` says what came of it, so it is read without a tap.
    var isResult: Bool?

    /// Every picture of it.
    var looks: [WorkPicture] { seen ?? picture.map { [WorkPicture(name: $0, sight: sight)] } ?? [] }

    /// `words` as the app says it now. What was written down earlier had other words, and kept a title in `detail`.
    var title: String {
        switch words {
        case "Read the shared notes": "Read the project memory"
        case "Kept a note", "Saved to project memory": detail.map { "Remembered “\($0.prefix { !$0.isNewline })”" } ?? words
        case _ where failed == true && words.hasPrefix("Wrote to"): "A message did not arrive"
        default: words
        }
    }

    /// What is one tap away.
    var more: String? {
        guard ["Kept a note", "Saved to project memory"].contains(words) else { return detail }
        let text = detail?.drop { !$0.isNewline }.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return text.isEmpty ? nil : text
    }
}

/// Words that went from one agent to another, or what one did to another, as one of the two has it. It is written down on
/// both sides, by the app, so each conversation can say whom it heard from and whom it wrote to.
nonisolated struct Passed: Codable, Hashable, Identifiable, Sendable {
    /// `lost` are words that did not arrive.
    enum Kind: String, Codable, Sendable { case task, words, report, question, stop, resolve, lost }

    var id = UUID()
    var kind: Kind
    /// Whether it went out from here, and did not come in.
    var isSent: Bool
    /// The other one. `0` is the project's own conversation.
    var other: UInt32
    /// What the other one was called then. It may be gone by now.
    var title: String
    /// Empty when it is what stands above: a report is the last thing its session said.
    var text = ""
    /// Missing in what is older than this.
    var at: Date? = .now
}

/// How a step ended. One that failed says why: there is no other way to write down a failure.
nonisolated enum StepEnd: Sendable {
    case done
    /// A question that the assistant asked itself had no answer. The model is as it was, so this is nothing to warn of.
    case noAnswer(String)
    case failed(String)
}

/// Everything that was done for one request.
nonisolated struct WorkLog: Codable, Hashable, Sendable {
    var start = Date.now
    var end: Date?
    var steps: [WorkStep] = []
    var passed: [Passed]?


    /// A tool begins. One that was begun before and is only waited for again stays the same step.
    mutating func begin(_ words: String, _ detail: String? = nil, isCode: Bool = false, session: UInt32? = nil, call: String) {
        guard !steps.contains(where: { $0.call == call }) else { return }
        steps.append(WorkStep(words: words, detail: detail, start: .now, call: call, session: session, isCode: isCode ? true : nil))
        steps.removeFirst(Int(oldestThatGo(list: .steps, count: UInt32(steps.count))))
    }

    mutating func finish(call: String, as words: String, _ how: StepEnd = .done, picture: UUID? = nil, sight: Vantage? = nil, detail: String? = nil, session: UInt32? = nil) {
        guard let place = steps.lastIndex(where: { $0.call == call }) else { return }
        (steps[place].words, steps[place].end, steps[place].call) = (words, .now, nil)
        // What was seen on the way has the one that the agent was shown.
        if steps[place].seen == nil { (steps[place].picture, steps[place].sight) = (picture, picture == nil ? nil : sight) }
        switch how {
        case .done: break
        case .noAnswer(let why): steps[place].reason = stepReason(text: why)
        case .failed(let why): (steps[place].failed, steps[place].reason) = (true, stepReason(text: why))
        }
        if let detail { (steps[place].detail, steps[place].isResult) = (detail, true) }
        if let session { steps[place].session = session }
    }

    func isAt(_ call: String) -> Bool { steps.contains { $0.call == call } }

    /// Whether the tool has shown pictures itself, so that the one in its result is among them.
    func hasSeen(in call: String) -> Bool { steps.contains { $0.call == call && $0.seen != nil } }

    /// A tool that goes on has taken a picture.
    mutating func see(_ picture: WorkPicture, in call: String) {
        guard let place = steps.lastIndex(where: { $0.call == call }) else { return }
        steps[place].seen = (steps[place].seen ?? []) + [picture]
        if steps[place].picture == nil { steps[place].picture = picture.name }
    }

    /// The app looked at the model by itself.
    mutating func checked(since start: Date, _ check: ModelCheck) {
        let told = checkTold(
            verdict: check.verdict, wasQuick: Date.now.timeIntervalSince(start) < 0.5, hasFindings: !check.text.isEmpty, hasOpen: !check.open.isEmpty,
            hasEased: !check.eased.isEmpty
        )
        let words: String
        switch told {
        case .nothing: return
        case .testsOpen: words = "Went through the checks, and not all pass"
        case .testsEased: words = "Went through the checks, and one asks less than before"
        case .sound: words = "Checked the model"
        case .fault: words = "Checked the model and found a fault"
        case .doubt: words = "Checked the model and had a doubt"
        case .unchecked: words = "Could not check all of the model"
        }
        // Only what is broken is a fault. The rest is a doubt, or was not looked at.
        steps.append(WorkStep(words: words, start: start, end: .now, failed: told == .fault ? true : nil, reason: told == .sound ? nil : stepReason(text: check.problem)))
    }

    /// Words that arrive on the second try were not lost.
    mutating func pass(_ new: Passed) {
        let isArrival = new.isSent && (new.kind == .words || new.kind == .task)
        passed = (passed ?? []).filter { !(isArrival && $0.kind == .lost && $0.text == new.text) } + [new]
    }

    /// When what it does now began: the step that is open, or the end of the last one while it thinks. A clock that counts
    /// from here says how long this has taken, and not how long the whole request has.
    var since: Date { steps.last { $0.end == nil }?.start ?? steps.compactMap(\.end).max() ?? start }

    /// Everything that was seen.
    var looks: [WorkPicture] { steps.flatMap(\.looks) }

    /// What was seen in steps that follow one another stands in one row, under the last of them. Empty for every other step.
    func looks(under place: Int) -> [WorkPicture] {
        guard steps[place].picture != nil, place + 1 == steps.count || steps[place + 1].picture == nil else { return [] }
        return steps[...place].reversed().prefix { $0.picture != nil }.reversed().flatMap(\.looks)
    }

    /// This and what was done after it, as one.
    func joined(with next: WorkLog) -> WorkLog {
        var log = self
        log.end = next.end
        log.steps = steps + next.steps
        log.steps.removeFirst(Int(oldestThatGo(list: .steps, count: UInt32(log.steps.count))))
        for item in next.passed ?? [] { log.pass(item) }
        return log
    }

    /// The work is over. `nil` when there is nothing to show of it.
    var closed: WorkLog? {
        guard !steps.isEmpty || passed != nil else { return nil }
        var log = self
        log.end = .now
        for place in log.steps.indices where log.steps[place].end == nil {
            (log.steps[place].end, log.steps[place].failed, log.steps[place].call) = (.now, true, nil)
            log.steps[place].reason = "It was stopped before it was done."
        }
        return log
    }
}

/// One task on the list an agent keeps of its own work.
nonisolated struct SessionTask: Codable, Hashable, Sendable {
    enum State: String, Codable, CaseIterable, Sendable { case open, doing, done }

    var title: String
    var state: State

    static var limit: Int { Int(mostTasks()) }
}

extension AgentTool {
    /// Once it has run.
    var done: String {
        switch self {
        case .createProject: "Started a project"
        case .openProject: "Opened the project"
        case .renameProject: "Renamed the project"
        case .pinProject: "Arranged your projects"
        case .writeModel, .writeExactModel, .writeFeatures: "Built the model"
        case .writeAssembly: "Put the parts together"
        case .placeBeside: "Put it in its place"
        case .changeThing: "Changed something in the scene"
        case .assignParts: "Said who makes the parts"
        case .editModel: "Changed the model"
        case .findPart: "Looked through the parts"
        case .lookUpLibrary: "Looked up how to make it"
        case .setParameters: "Adjusted sizes"
        case .readModel: "Read the model"
        case .measureModel: "Measured the model"
        case .checkClaims: "Checked what it says about the model"
        case .lookAtModel: "Looked at the model"
        case .tryModel: "Tried the model"
        case .checkModel: "Checked whether it holds up"
        case .askModel: "Worked something out from the model"
        case .runChecks: "Ran the checks"
        case .history: "Went through the history"
        case .undo: "Took back a change"
        case .show: "Moved to another view"
        case .setAppearance: "Changed the appearance"
        case .setChoices: "Changed how it works"
        case .setInstructions: "Wrote that down"
        case .writeReport: "Wrote a report"
        case .shareReport: "Changed who can see a report"
        case .lookUpPart: "Looked up a part"
        case .connectPins: "Wired it"
        case .bench: "Went to the bench"
        }
    }

    /// `detail` is a piece of a model.
    var showsCode: Bool {
        switch self {
        case .writeModel, .writeExactModel, .editModel, .setParameters: true
        case .writeAssembly, .writeFeatures, .placeBeside, .changeThing, .assignParts, .history, .undo, .findPart, .lookUpLibrary, .readModel, .measureModel, .checkClaims, .lookAtModel, .tryModel, .checkModel, .askModel, .runChecks, .createProject, .openProject, .renameProject, .pinProject, .show, .setAppearance, .setChoices, .setInstructions, .writeReport, .shareReport, .lookUpPart, .connectPins, .bench: false
        }
    }

    /// What it was given, as far as it says something to the person.
    func detail(of input: JSONValue?) -> String? {
        guard let input else { return nil }
        let text: String? = switch self {
        case .writeModel, .writeExactModel: input["source"]?.string
        case .writeAssembly: input["files"]?.array?.compactMap { $0["path"]?.string }.joined(separator: "\n")
        case .editModel:
            input["edits"]?.array?.map { edit in
                [edit["file"]?.string, edit["replace"]?.string].compactMap(\.self).joined(separator: "\n")
            }.joined(separator: "\n\n")
        case .setParameters:
            input["values"]?.array?.compactMap { value in
                value["name"]?.string.map { "\($0) = \(value["value"]?.string ?? value["value"]?.number.map { "\($0)" } ?? "")" }
            }.joined(separator: "\n")
        case .placeBeside, .changeThing: input["name"]?.string
        case .assignParts:
            ["makers", "purchases", "parts"].flatMap { input[$0]?.array ?? [] }.map { said in
                let what = said["name"]?.string ?? said["names"]?.array?.compactMap(\.string).joined(separator: ", ")
                return [what, said["to"]?.string].compactMap(\.self).joined(separator: ": ")
            }.joined(separator: "\n")
        case .history: input["idea"]?.string ?? input["name"]?.string
        case .findPart, .lookUpLibrary, .lookUpPart: input["query"]?.string
        case .connectPins: [input["from"]?.string, input["to"]?.string].compactMap(\.self).joined(separator: " – ")
        case .bench: input["value"]?.string
        case .readModel: input["file"]?.string
        case .measureModel: input["part"]?.string
        case .checkClaims: input["claims"]?.array?.compactMap { $0["name"]?.string }.joined(separator: "\n")
        case .askModel: input["about"]?.string
        case .lookAtModel, .tryModel: input["expecting"]?.string
        case .checkModel: input["name"]?.string
        case .runChecks: input["checks"]?.array?.compactMap(\.string).joined(separator: ", ")
        case .writeReport: input["title"]?.string
        // What they did says it all.
        case .createProject, .openProject, .renameProject, .pinProject, .writeFeatures, .undo, .show, .setAppearance, .setChoices, .setInstructions, .shareReport: nil
        }
        guard let text = text?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return nil }
        return text.count > 400 ? text.prefix(400) + " …" : text
    }
}

extension ProjectStore {
    private static let pictures = "\(agents)/pictures"
    /// What the person sent, apart from what agents saw, so that neither takes the other's room.
    static let sent = "\(agents)/sent"

    /// Keep what an agent saw, so that its work can be looked at later. `nil` when it cannot be kept.
    func keep(picture: Data, of id: UUID) -> UUID? {
        let name = UUID()
        return write([(name, picture)], to: Self.pictures, of: id, as: .seenOnDisk) ? name : nil
    }

    /// Keep what the person sent, so that the conversation can show it.
    /// What the disk does not take now, the store holds and writes later.
    func keep(sent pictures: [Attachment], of id: UUID) {
        try? keep(.pictures(Dictionary(pictures.map { ($0.id, $0.data) }) { $1 }), as: .pictures(id))
    }

    func write(sent pictures: [UUID: Data], of id: UUID) throws {
        // The project may be deleted by now.
        guard FileManager.default.fileExists(atPath: folder(id).path(percentEncoded: false)) else { return }
        guard write(pictures.map { ($0.key, $0.value) }, to: Self.sent, of: id, as: .sentOnDisk) else { throw CocoaError(.fileWriteUnknown) }
    }

    private func write(_ pictures: [(name: UUID, data: Data)], to path: String, of id: UUID, as list: GrowingList) -> Bool {
        let folder = folder(id)
        guard FileManager.default.fileExists(atPath: folder.path(percentEncoded: false)) else { return false }
        let place = folder.appending(path: path)
        do {
            try FileManager.default.createDirectory(at: place, withIntermediateDirectories: true)
            for picture in pictures { try picture.data.write(to: place.appending(path: "\(picture.name.uuidString).jpg"), options: .atomic) }
        } catch { return false }
        let all = (try? FileManager.default.contentsOfDirectory(at: place, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
        let gone = Int(oldestThatGo(list: list, count: UInt32(all.count)))
        if gone > 0 {
            func age(_ url: URL) -> Date { (try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast }
            for old in all.sorted(by: { age($0) < age($1) }).prefix(gone) { try? FileManager.default.removeItem(at: old) }
        }
        return true
    }

    /// Where a picture is that the person sent. An old one may be gone.
    nonisolated func sentPicture(_ name: UUID, of id: UUID) -> URL { folder(id).appending(path: "\(Self.sent)/\(name.uuidString).jpg") }

    /// Where a picture is that an agent saw. An old one may be gone.
    nonisolated func seenPicture(_ name: UUID, of id: UUID) -> URL { folder(id).appending(path: "\(Self.pictures)/\(name.uuidString).jpg") }

    func picture(_ name: UUID, of id: UUID) -> Data? { try? Data(contentsOf: seenPicture(name, of: id)) }

    /// Those that are not gone.
    func there(_ pictures: [URL]) -> [URL] { pictures.filter { FileManager.default.fileExists(atPath: $0.path(percentEncoded: false)) } }
}
