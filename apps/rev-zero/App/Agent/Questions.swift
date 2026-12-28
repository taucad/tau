import Foundation
import RevZeroCore

/// A question as an agent puts it, before anybody has it.
nonisolated struct Asking: Equatable, Sendable {
    var text: String
    /// What the answer changes.
    var why: String?
    var kind: QuestionKind
    /// None, or 2 to 4 that differ, with the advised one first.
    var choices: [ChatEntry.Choice]

    /// What is wrong with a call of the tool, for the model.
    struct Flaw: Error { var words: String }

    init(_ input: JSONValue) throws(Flaw) {
        func words(_ value: JSONValue?) -> String? {
            let text = value?.string?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            return text.isEmpty ? nil : text
        }
        guard let text = words(input["question"]) else { throw Flaw(words: "There is no question.") }
        let given = input["choices"]?.array ?? []
        var choices: [ChatEntry.Choice] = given.compactMap { choice in
            guard let title = words(choice["title"]), title.count <= 60 else { return nil }
            return ChatEntry.Choice(title: title, detail: words(choice["detail"]), isAdvised: choice["advised"]?.bool == true ? true : nil)
        }
        guard choices.count == given.count, choices.isEmpty || 2...4 ~= choices.count, Set(choices.map(\.title)).count == choices.count else {
            throw Flaw(words: "Give 2 to 4 choices, each with a title of its own of at most 60 characters, or none.")
        }
        guard choices.count(where: { $0.isAdvised == true }) < 2 else { throw Flaw(words: "Advise one choice at most.") }
        if let place = choices.firstIndex(where: { $0.isAdvised == true }) { choices.insert(choices.remove(at: place), at: 0) }
        // Without a kind the person gets it, who may decide everything.
        (self.text, self.choices, why) = (text, choices, words(input["why"]))
        kind = QuestionKind.allNamed.first { $0.name == input["kind"]?.string } ?? .preference
    }

    /// As it stands in the conversation of the one that asks. `starter` is told of it, and gets it first when it may answer.
    func entry(from asker: UInt32, toldTo starter: UInt32? = nil, by model: String?, staysHere: Bool? = nil, work: WorkLog? = nil) -> ChatEntry {
        ChatEntry(
            role: .assistant, text: text, staysHere: staysHere, author: model, work: work, choices: choices.isEmpty ? nil : choices,
            question: Question(state: questionAsked(asker: asker, kind: kind, starter: starter), why: why)
        )
    }
}

/// What became of a question. It is kept with the words of it, in the conversation of the one that asked and nowhere else.
nonisolated struct Question: Codable, Hashable, Sendable {
    /// Who has it and how it was settled. Only the core's `question_step` changes it.
    private(set) var state: QuestionState
    var why: String?
    /// The title of a choice, or other words.
    var answer: String?
    /// When it was given, or changed. Missing for questions of before this was kept.
    var answeredAt: Date?
    /// Where the person wrote the answer, when an agent passed it on.
    var origin: Forwarded?
    /// What the agent that has it, or that settled it, was called then.
    var agent: String?
    /// What the person has written to other agents since it was asked.
    private(set) var said: [Said]?

    struct Said: Codable, Hashable, Sendable {
        var to: UInt32
        var words: String
    }

    init(state: QuestionState, why: String?) { (self.state, self.why) = (state, why) }

    var isOpen: Bool { state.phase == .open }
    var isWithdrawn: Bool { state.phase == .withdrawn }
    /// An agent answered it with what the person wrote.
    var isInTheirWords: Bool { if case .forPerson = state.phase { true } else { false } }
    /// Whether the person is the one to answer it now.
    var isWithPerson: Bool { isOpen && state.holder == .person }

    mutating func take(_ event: QuestionEvent) -> QuestionEffect {
        let step = questionStep(state: state, event: event)
        state = step.next
        return step.effect
    }

    /// The one that asked has another number since it was opened again.
    mutating func renumber(to asker: UInt32) { state.asker = asker }

    mutating func hear(_ words: String, to agent: UInt32) {
        guard !words.isEmpty else { return }
        let heard = (said ?? []) + [Said(to: agent, words: String(words.prefix(2_000)))]
        said = Array(heard.suffix(20))
    }

    /// Whether the person wrote these words to that agent since the question was asked. So an agent that answers for them has
    /// to show where they said it.
    func quotes(_ quote: String?, to agent: UInt32) -> Bool {
        said?.contains { $0.to == agent && Self.holds($0.words, quote) } == true
    }

    /// Whether a quote stands in some words, apart from its capitals and points.
    static func holds(_ words: String, _ quote: String?) -> Bool {
        func plain(_ text: String) -> String { " " + text.lowercased().split { !$0.isLetter && !$0.isNumber }.joined(separator: " ") + " " }
        guard let quote, case let quote = plain(quote), quote.count > 3 else { return false }
        return plain(words).contains(quote)
    }
}

/// The place of a question of another session, which the main conversation shows as well.
nonisolated struct QuestionLink: Codable, Hashable, Sendable {
    var session: UInt32
    /// What the session was called then.
    var title: String
    var entry: UUID
}

nonisolated extension QuestionKind {
    static var allNamed: [QuestionKind] { [.preference, .permission, .fact, .approach] }

    /// For the models.
    var name: String {
        switch self {
        case .preference: "preference"
        case .permission: "permission"
        case .fact: "fact"
        case .approach: "approach"
        }
    }
}

nonisolated extension ChatEntry {
    /// The choice that was taken, if it was one of them.
    var chosen: Choice? { choices?.first { $0.title == question?.answer } }

    /// A question as other models read it, with what became of it.
    var questionInWords: String {
        guard let question else { return text }
        let offered = choices.map { "\n(Offered: \($0.map(\.title).joined(separator: "; ")).)" } ?? ""
        let end = switch question.state.phase {
        case .open: question.isWithPerson ? "The person has not answered yet." : "“\(question.agent ?? "Somebody else")” has it and has not answered yet."
        case .byPerson: "The person answered: \(question.answer ?? "")"
        case .forPerson: "Answered with the person's words: \(question.answer ?? "")"
        case .byAgent: "“\(question.agent ?? "Somebody else")” answered: \(question.answer ?? "")"
        case .withdrawn: "It went on without an answer."
        }
        return "\(text)\(offered)\n(\(end))"
    }
}

extension Team {
    /// The question a session waits with, if it does.
    func openQuestion(of member: TeamMember) -> ChatEntry? { member.chat.last { $0.question?.isOpen == true } }

    /// The question another conversation points to, and the session that asked it.
    func question(at link: QuestionLink) -> (session: TeamMember, entry: ChatEntry)? {
        guard let session = session(numbered: link.session), let entry = session.chat.last(where: { $0.id == link.entry }) else { return nil }
        return (session, entry)
    }

    /// To whom the person can give a question to decide. `nil` stands for the main conversation.
    func deciders(for member: TeamMember) -> [TeamMember] {
        sessions(of: member.starter).filter { $0.role == .thread && $0 !== member && state(of: $0) != .resolved && $0.halt == nil }
    }
}
