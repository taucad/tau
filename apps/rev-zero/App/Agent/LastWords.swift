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

    /// Work that stood still goes on, which asks nothing new (D459). `isAtWork` is whether this session itself was in the
    /// middle of a turn. What it said in the turn before is no answer to that.
    mutating func goOn(isAtWork: Bool) {
        untold = untoldResumed(state: untold, isAtWork: isAtWork)
        if !isAtWork { words = "" }
    }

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
        case .readModel, .measureModel, .checkClaims, .lookAtModel, .tryModel, .checkModel, .askModel, .runChecks, .lookUpLibrary: .looks
        case .createProject, .openProject, .renameProject, .pinProject, .writeModel, .writeExactModel, .writeFeatures, .writeAssembly, .editModel, .setParameters, .placeBeside, .changeThing, .history, .undo, .show, .setAppearance, .setChoices, .setInstructions, .writeReport, .shareReport: .acts
        }
    }
}

private extension TeamTool {
    nonisolated var does: TurnDoes {
        switch self {
        case .wait, .setTasks, .askPerson: .rests
        case .listAgents, .readAgent, .readMemory: .looks
        case .startAgent, .messageAgent, .stopAgent, .resolveThread, .renameAgent, .chooseVariant, .answerQuestion, .passQuestion, .writeMemory: .acts
        }
    }
}

extension WorkLog {
    /// What was done, as the app itself can say it. Never empty.
    @MainActor func inWords(hasChanged: Bool, in team: Team?) -> String {
        workInWords(
            passed: (passed ?? []).map(\.fact), sessions: team?.facts ?? [], steps: steps.map { StepFact(title: $0.title, hasFailed: $0.failed == true) },
            hasChanged: hasChanged, called: team?.word
        )
    }
}
