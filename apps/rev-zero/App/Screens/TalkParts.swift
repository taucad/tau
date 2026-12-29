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
        /// The sessions that were started, each with its name. Over an answer its `sources` stand on the same arc.
        case started([Passed], sources: [Passed], ArcRow.Side)
        /// Where the person wrote a message that an agent passed on to here.
        case forwarded(Forwarded)
        /// What passed between sessions, in one line.
        case messages([Passed])
        /// The same on an arc under the message that sent them.
        case sent([Passed])
        case work(WorkLog)
        /// The list of tasks of a session. `isMoving` while it is at work on them.
        case tasks([SessionTask], isMoving: Bool)
        case note(String)
        /// What goes on. The screen says it in its own way.
        case now
        case waiting(FollowUp)
    }

    /// Where it stands in its message. Not a number, which would change when something comes before it.
    enum Place { case note, pictures, workBefore, above, words, origin, below, started, workAfter, messages, tasks, now }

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
        case .sessions, .started, .forwarded, .sent: .sessions
        case .messages, .work, .note: .line
        case .now, .question, .tasks: .card
        }
    }

    /// Which line of the app's own it is, for the core's `line_form`. Nothing for what somebody said, showed or asked, and for
    /// the names of sessions. A new kind of part has to be put on one side or the other here.
    var line: TalkLine? {
        switch content {
        case .messages, .sent: .messages
        case .work: .work
        case .now: .now
        case .note: .note
        case .words, .question, .answer, .pictures, .pictureCount, .sessions, .started, .forwarded, .tasks, .waiting: nil
        }
    }

    /// The room between two of them.
    static func space(_ above: TalkPart, _ below: TalkPart) -> CGFloat {
        CGFloat(RevZeroCore.space(above: above.piece, below: below.piece, isOneMessage: above.id.message == below.id.message))
    }
}

private extension Traffic {
    /// Everything that stands over an answer: what it rests on, then the sessions that were started, nearest to the words
    /// that tell of them.
    var above: TalkPart.Content? {
        guard started.isEmpty else { return .started(started, sources: from, .above) }
        return from.isEmpty ? nil : .sessions(from, .above)
    }
}

extension [ChatEntry] {
    /// A problem that came again at the next try is said once.
    var withoutRepeats: [ChatEntry] {
        enumerated().filter { place, entry in
            guard entry.role == .problem, indices.contains(place + 1) else { return true }
            return self[place + 1].role != .problem || self[place + 1].text != entry.text
        }
        .map(\.element)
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
            if !traffic.from.isEmpty { parts.append(TalkPart(id: .init(message: entry.id, place: .below), content: .sessions(traffic.from, .below))) }
            if !traffic.started.isEmpty { parts.append(TalkPart(id: .init(message: entry.id, place: .started), content: .started(traffic.started, sources: [], .below))) }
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
            if !traffic.from.isEmpty { add(.below, .sessions(traffic.from, .below), atPersons: true) }
            if !traffic.started.isEmpty { add(.started, .started(traffic.started, sources: [], .below), atPersons: true) }
            if let work { add(.workAfter, .work(work)) }
            parts += list
        } else {
            if let work { add(.workBefore, .work(work)) }
            parts += list
            if let above = traffic.above { add(.above, above) }
            add(.words, entry.question != nil || entry.asks != nil ? .question(entry, place) : .words(entry))
        }
        if !traffic.beside.isEmpty { add(.messages, .messages(traffic.beside)) }
        return parts
    }

    /// What goes on now, under what was said before. `isWorking` is false when there is nothing to say of it.
    mutating func add(_ traffic: Traffic, answer: String, isWorking: Bool, tasks: [SessionTask] = [], isMoving: Bool = false) {
        let live = TalkPart.live
        if !answer.isEmpty {
            if let above = traffic.above { append(TalkPart(id: .init(message: live, place: .above), content: above)) }
            append(TalkPart(id: .init(message: live, place: .words), content: .answer(answer)))
        } else if isWorking, !traffic.started.isEmpty {
            // They keep this place once the answer comes.
            traffic.above.map { append(TalkPart(id: .init(message: live, place: .above), content: $0)) }
        } else {
            // Nothing is said yet, so they hang on what was asked, or else on the work itself.
            let isAsked = last?.isPersons == true
            let (message, side) = isAsked ? (last?.id.message ?? live, ArcRow.Side.below) : (live, .above)
            if !traffic.from.isEmpty, isAsked || isWorking { append(TalkPart(id: .init(message: message, place: isAsked ? .below : .above), content: .sessions(traffic.from, side), isPersons: isAsked)) }
            if !traffic.started.isEmpty, isAsked || isWorking { append(TalkPart(id: .init(message: message, place: .started), content: .started(traffic.started, sources: [], side), isPersons: isAsked)) }
        }
        if !traffic.beside.isEmpty { append(TalkPart(id: .init(message: live, place: .messages), content: .messages(traffic.beside))) }
        if !tasks.isEmpty { append(TalkPart(id: .init(message: live, place: .tasks), content: .tasks(tasks, isMoving: isMoving))) }
        if isWorking { append(TalkPart(id: .init(message: live, place: .now), content: .now)) }
    }

    /// Without the lines that have no place in this conversation. `isLed` when sessions share its work.
    func shown(isLed: Bool) -> [TalkPart] {
        filter { part in part.line.map { lineForm(line: $0, isLed: isLed) != .nothing } ?? true }
    }

    /// What a message sent to sessions hangs on an arc under it, as what it rests on stands on one over it. A line stays where
    /// something came in, or where there is no message of its own right above it.
    var withArcs: [TalkPart] {
        indices.map { place in
            let part = self[place]
            guard place > 0, case .messages(let passed) = part.content, passed.allSatisfy(\.isSent) else { return part }
            let above = self[place - 1]
            // Before an answer has words, what was sent belongs to what the person asked.
            let isIts = above.id.message == part.id.message || part.id.message == TalkPart.live && above.isPersons
            guard isIts, above.piece != .sessions, above.piece != .line else { return part }
            return TalkPart(id: .init(message: above.id.message, place: part.id.place), content: .sent(passed), isPersons: above.isPersons)
        }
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
