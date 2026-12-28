import Foundation
import RevZeroCore

/// One thing that stands in a conversation. A conversation is one list of these, whoever has it, so that the core's
/// `space` can say how far each stands from the one above.
nonisolated struct TalkPart: Identifiable {
    enum Content {
        case words(ChatEntry)
        /// A question, in the conversation with this number.
        case question(ChatEntry, UInt32)
        /// An answer that is still being given.
        case answer(String)
        /// How many pictures went with a message.
        case pictures(Int)
        /// The sessions a message came from or went to.
        case sessions([Passed], ArcRow.Side)
        /// What passed between sessions, in one line.
        case messages([Passed])
        case work(WorkLog)
        case note(String)
        /// What goes on. The screen says it in its own way.
        case now
        case waiting(FollowUp)
    }

    /// Where it stands in its message. Not a number, which would change when something comes before it.
    enum Place { case note, pictures, workBefore, above, words, below, workAfter, messages, now }

    struct ID: Hashable {
        let message: UUID
        let place: Place
    }

    /// The message that is being answered has no number yet.
    static let live = UUID()
    /// Nor have the lines that the app itself puts at the start and at the end.
    static let start = UUID()
    static let end = UUID()

    let id: ID
    let content: Content
    /// It stands at the person's side.
    var isPersons = false

    var piece: TalkPiece {
        switch content {
        case .words, .answer, .pictures, .waiting: isPersons ? .person : .answer
        case .sessions: .sessions
        case .messages, .work, .note: .line
        case .now, .question: .card
        }
    }

    /// The room between two of them.
    static func space(_ above: TalkPart, _ below: TalkPart) -> CGFloat {
        CGFloat(RevZeroCore.space(above: above.piece, below: below.piece, isOneMessage: above.id.message == below.id.message))
    }
}

extension [TalkPart] {
    /// Everything about one message. Nothing comes between its words and the sessions they went to.
    static func message(_ entry: ChatEntry, in team: Team?, place: UInt32, unnamed: [Passed]?) -> [TalkPart] {
        // What another session said is not said to the person.
        if let passed = team?.passed(entry, isTask: false) {
            let traffic = team?.traffic(entry.work?.passed, of: place) ?? Traffic()
            var parts = [TalkPart(id: .init(message: entry.id, place: .messages), content: .messages([passed] + traffic.beside))]
            // What was done for it, when nothing was said at the end.
            if let work = entry.work, !work.steps.isEmpty { parts.append(TalkPart(id: .init(message: entry.id, place: .workAfter), content: .work(work))) }
            if case let all = traffic.from + traffic.to, !all.isEmpty { parts.append(TalkPart(id: .init(message: entry.id, place: .below), content: .sessions(all, .below))) }
            return parts
        }
        let traffic = team?.traffic((entry.work?.passed ?? []) + (unnamed ?? []), of: place) ?? Traffic()
        let isPersons = entry.role == .person
        var parts: [TalkPart] = []
        func add(_ place: TalkPart.Place, _ content: TalkPart.Content, atPersons: Bool = false) {
            parts.append(TalkPart(id: .init(message: entry.id, place: place), content: content, isPersons: atPersons))
        }
        let work = entry.work.flatMap { $0.steps.isEmpty ? nil : $0 }
        if isPersons {
            if let count = entry.pictures { add(.pictures, .pictures(count), atPersons: true) }
            // The card of the question shows an answer that was tapped.
            if entry.answers == nil { add(.words, .words(entry), atPersons: true) }
            if case let all = traffic.from + traffic.to, !all.isEmpty { add(.below, .sessions(all, .below), atPersons: true) }
            if let work { add(.workAfter, .work(work)) }
        } else {
            if let work { add(.workBefore, .work(work)) }
            if !traffic.from.isEmpty { add(.above, .sessions(traffic.from, .above)) }
            add(.words, entry.question != nil || entry.asks != nil ? .question(entry, place) : .words(entry))
            if !traffic.to.isEmpty { add(.below, .sessions(traffic.to, .below)) }
        }
        if !traffic.beside.isEmpty { add(.messages, .messages(traffic.beside)) }
        return parts
    }

    /// What goes on now, under what was said before. `isWorking` is false when there is nothing to say of it.
    mutating func add(_ traffic: Traffic, answer: String, isWorking: Bool) {
        let live = TalkPart.live
        if !answer.isEmpty {
            if !traffic.from.isEmpty { append(TalkPart(id: .init(message: live, place: .above), content: .sessions(traffic.from, .above))) }
            append(TalkPart(id: .init(message: live, place: .words), content: .answer(answer)))
            if !traffic.to.isEmpty { append(TalkPart(id: .init(message: live, place: .below), content: .sessions(traffic.to, .below))) }
        } else if case let all = traffic.from + traffic.to, !all.isEmpty {
            // Nothing is said yet, so they hang on what was asked, or else on the work itself.
            if let last, last.isPersons {
                append(TalkPart(id: .init(message: last.id.message, place: .below), content: .sessions(all, .below), isPersons: true))
            } else if isWorking {
                append(TalkPart(id: .init(message: live, place: .above), content: .sessions(all, .above)))
            }
        }
        if !traffic.beside.isEmpty { append(TalkPart(id: .init(message: live, place: .messages), content: .messages(traffic.beside))) }
        if isWorking { append(TalkPart(id: .init(message: live, place: .now), content: .now)) }
    }

    /// What passed between sessions one after the other is one line.
    var joined: [TalkPart] {
        reduce(into: []) { parts, part in
            if case .messages(let new) = part.content, let last = parts.last, case .messages(let before) = last.content {
                parts[parts.count - 1] = TalkPart(id: last.id, content: .messages(before + new))
            } else {
                parts.append(part)
            }
        }
    }
}
