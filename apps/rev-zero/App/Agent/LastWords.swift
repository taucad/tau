import Foundation
import RevZeroCore

/// Sees to it that a turn ends with words for the person. A model may start sessions, rest and say nothing, and the
/// person would look at an empty conversation. The core counts what they have not been told (`Untold`): the model is asked
/// for it once, and after that the app says it, from what it wrote down of the work.
nonisolated struct LastWords: Sendable {
    private var untold = untoldRequest()
    /// The last words that say what was done. The answer that ends the turn may have none.
    private(set) var words = ""
    /// Whether the model of the project was changed.
    var hasChanged = false

    /// Another session woke the coordinator, and nobody waits for an answer.
    static var woken: LastWords {
        var new = LastWords()
        new.untold = untoldWake()
        return new
    }

    /// More that wants an answer.
    mutating func beAsked() { (untold, words) = (untoldRequest(), "") }

    /// Something came in from other sessions.
    mutating func hearNews() { untold = untoldNews(state: untold) }

    mutating func hear(_ reply: Reply) {
        let new = reply.text.trimmingCharacters(in: .whitespacesAndNewlines)
        let does = reply.calls.map(\.does)
        let strongest: TurnDoes = does.contains(.acts) ? .acts : does.contains(.looks) ? .looks : .rests
        if tells(hasWords: !new.isEmpty, does: strongest) { words = new }
        untold = untoldAnswer(state: untold, hasWords: !new.isEmpty, does: strongest)
    }

    /// The turn is about to end. `isLast` when no other session is at work that would bring more.
    func end(isLast: Bool) -> Closing { closing(state: untold, isLast: isLast) }

    /// The model is asked, with `request`.
    mutating func ask() { untold = untoldAsked(state: untold) }

    static let request: JSONValue = ["type": "text", "text": "(From the app, not from the person:) The person has not read a word from you about this. Tell them now, in one or two sentences, what you did and what comes next. Use no tool for it. Reports still reach you afterwards."]

    /// What is said when the turn ends and the last answer was empty. `nil` when nothing is left to tell.
    @MainActor func said(isLast: Bool, of work: WorkLog?, in team: Team?) -> (words: String, isByApp: Bool)? {
        guard end(isLast: isLast) == .ends else { return ((work ?? WorkLog()).inWords(hasChanged: hasChanged, in: team), true) }
        return words.isEmpty ? nil : (words, false)
    }
}

private extension ToolCall {
    /// A tool that is not known did nothing, but the model may think that it did.
    nonisolated var does: TurnDoes { TeamTool(calledAs: name)?.does ?? AgentTool(rawValue: name)?.does ?? .looks }
}

private extension AgentTool {
    nonisolated var does: TurnDoes {
        switch self {
        case .readModel, .measureModel, .lookAtModel, .lookUpLibrary: .looks
        case .createProject, .openProject, .renameProject, .pinProject, .writeModel, .writeExactModel, .writeFeatures, .writeAssembly, .editModel, .setParameters, .placeBeside, .changeThing, .history, .undo, .show, .setAppearance, .setChoices, .setInstructions, .writeReport, .shareReport: .acts
        }
    }
}

private extension TeamTool {
    nonisolated var does: TurnDoes {
        switch self {
        case .wait, .setTasks, .askPerson: .rests
        case .listAgents, .readAgent, .readMemory: .looks
        case .startAgent, .messageAgent, .stopAgent, .resolveThread, .renameAgent, .answerQuestion, .passQuestion, .writeMemory: .acts
        }
    }
}

extension WorkLog {
    /// What was done, as the app itself can say it. Never empty.
    @MainActor func inWords(hasChanged: Bool, in team: Team?) -> String {
        func others(_ holds: (Passed) -> Bool) -> [Passed] { team?.once((passed ?? []).filter(holds)) ?? [] }
        /// Each name is a link that opens its session. Many are counted.
        func names(_ items: [Passed]) -> String {
            guard items.count <= 4 else { return team?.word.count(items.count) ?? "" }
            return items.map { item in
                let session = team?.session(numbered: item.other)
                let title = session?.title ?? item.title
                return session.map { "[\(title)](#\($0.id))" } ?? "“\(title)”"
            }.formatted(.list(type: .and).locale(Locale(identifier: "en_GB")))
        }
        let started = others { $0.isSent && $0.kind == .task }
        let written = others { $0.isSent && $0.kind == .words && $0.other != 0 }.filter { item in !started.contains { $0.other == item.other } }
        let back = others { !$0.isSent && $0.kind == .report }
        // Of those that it started just now, only that they have finished is news.
        let finished = back.filter { item in started.contains { $0.other == item.other } }
        let reports = back.filter { item in !started.contains { $0.other == item.other } }
        var sentences: [String] = []
        if !reports.isEmpty { sentences.append("\(names(reports)) \(reports.count == 1 ? "has" : "have") reported back.") }
        if !started.isEmpty { sentences.append("I started \(names(started)).") }
        if !finished.isEmpty {
            let who = finished.count < started.count ? names(finished) : started.count == 1 ? "It" : started.count == 2 ? "Both" : "All of them"
            sentences.append("\(who) \(finished.count == 1 ? "has" : "have") finished.")
        }
        if !written.isEmpty { sentences.append("I wrote to \(names(written)).") }
        if hasChanged { sentences.append("I changed the model.") }
        guard sentences.isEmpty else { return sentences.joined(separator: " ") }
        var done: [String] = []
        for step in steps where step.failed != true && !done.contains(step.title) { done.append(step.title) }
        guard let first = done.first else { return steps.isEmpty ? "I did nothing for this. Ask me again in other words." : "That did not work, and nothing was changed." }
        let rest = done.dropFirst().suffix(2).map { $0.prefix(1).lowercased() + $0.dropFirst() }
        return ([first] + rest).joined(separator: ", ") + "."
    }
}
