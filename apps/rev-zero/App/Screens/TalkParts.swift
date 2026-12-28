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
        /// The pictures that went with a message, by name.
        case pictures([UUID])
        /// How many did, in a message from before they were kept.
        case pictureCount(Int)
        /// The sessions a message came from or went to.
        case sessions([Passed], ArcRow.Side)
        /// Where the person wrote a message that an agent passed on to here.
        case forwarded(Forwarded)
        /// What passed between sessions, in one line.
        case messages([Passed])
        case work(WorkLog)
        /// The list of tasks of a session. `isMoving` while it is at work on them.
        case tasks([SessionTask], isMoving: Bool)
        case note(String)
        /// What goes on. The screen says it in its own way.
        case now
        case waiting(FollowUp)
    }

    /// Where it stands in its message. Not a number, which would change when something comes before it.
    enum Place { case note, pictures, workBefore, above, words, origin, below, workAfter, messages, tasks, now }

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
        case .words, .answer, .pictures, .pictureCount, .waiting: isPersons ? .person : .answer
        case .sessions, .forwarded: .sessions
        case .messages, .work, .note: .line
        case .now, .question, .tasks: .card
        }
    }

    /// The room between two of them.
    static func space(_ above: TalkPart, _ below: TalkPart) -> CGFloat {
        CGFloat(RevZeroCore.space(above: above.piece, below: below.piece, isOneMessage: above.id.message == below.id.message))
    }
}

extension [TalkPart] {
    /// Everything about one message. Nothing comes between its words and the sessions they went to.
    /// `heard` came in before it, and nothing was said about it. `tasks` are those of the session, when they last changed in this turn.
    static func message(_ entry: ChatEntry, in team: Team?, place: UInt32, unnamed: [Passed]?, heard: [Passed]?, tasks: [SessionTask] = []) -> [TalkPart] {
        let list = tasks.isEmpty ? [] : [TalkPart(id: .init(message: entry.id, place: .tasks), content: .tasks(tasks, isMoving: false))]
        // What another session said is not said to the person.
        if let passed = team?.passed(entry, isTask: false) {
            let traffic = team?.traffic(entry.work?.passed, of: place) ?? Traffic()
            var parts = [TalkPart(id: .init(message: entry.id, place: .messages), content: .messages([passed] + traffic.beside))]
            // What was done for it, when nothing was said at the end.
            if let work = entry.work, !work.steps.isEmpty { parts.append(TalkPart(id: .init(message: entry.id, place: .workAfter), content: .work(work))) }
            if case let all = traffic.from + traffic.to, !all.isEmpty { parts.append(TalkPart(id: .init(message: entry.id, place: .below), content: .sessions(all, .below))) }
            return parts + list
        }
        let isPersons = entry.role == .person
        let passed = (entry.work?.passed ?? []) + (unnamed ?? [])
        let traffic = (isPersons || entry.asks != nil ? team?.traffic(passed, of: place) : team?.traffic(passed, of: place, saying: entry.text, after: heard ?? [])) ?? Traffic()
        var parts: [TalkPart] = []
        func add(_ place: TalkPart.Place, _ content: TalkPart.Content, atPersons: Bool = false) {
            parts.append(TalkPart(id: .init(message: entry.id, place: place), content: content, isPersons: atPersons))
        }
        let work = entry.work.flatMap { $0.steps.isEmpty ? nil : $0 }
        if isPersons {
            if let shown = entry.shown { add(.pictures, .pictures(shown), atPersons: true) } else if let count = entry.pictures { add(.pictures, .pictureCount(count), atPersons: true) }
            // The card of the question shows an answer that was tapped.
            if entry.answers == nil { add(.words, .words(entry), atPersons: true) }
            if let origin = entry.forwarded { add(.origin, .forwarded(origin), atPersons: true) }
            if case let all = traffic.from + traffic.to, !all.isEmpty { add(.below, .sessions(all, .below), atPersons: true) }
            if let work { add(.workAfter, .work(work)) }
            parts += list
        } else {
            if let work { add(.workBefore, .work(work)) }
            parts += list
            if !traffic.from.isEmpty { add(.above, .sessions(traffic.from, .above)) }
            add(.words, entry.question != nil || entry.asks != nil ? .question(entry, place) : .words(entry))
            if !traffic.to.isEmpty { add(.below, .sessions(traffic.to, .below)) }
        }
        if !traffic.beside.isEmpty { add(.messages, .messages(traffic.beside)) }
        return parts
    }

    /// What goes on now, under what was said before. `isWorking` is false when there is nothing to say of it.
    mutating func add(_ traffic: Traffic, answer: String, isWorking: Bool, tasks: [SessionTask] = [], isMoving: Bool = false) {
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
        if !tasks.isEmpty { append(TalkPart(id: .init(message: live, place: .tasks), content: .tasks(tasks, isMoving: isMoving))) }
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
